/**
 * @vitest-environment node
 *
 * Integração (Postgres real): rota `POST /api/webhooks/backend-jobs` +
 * `CompleteBackendJobUseCase` + `PrismaBackendJobRepository`. Só o cliente
 * do Inngest é mockado (o envio do evento). Usa a rota real, com corpo
 * assinado de verdade (HMAC com o `BACKEND_WEBHOOK_SECRET` de tests/setup.ts),
 * para servir de base a um e2e (mesmo request que o backend faria).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { db } from "~/server/db";
import { useRollbackTransactionPerTest } from "../helpers/with-rollback-transaction";

const mockInngestSend = vi.fn();
vi.mock("~/inngest/client", () => ({
  inngest: {
    send: (...args: unknown[]) => mockInngestSend(...args),
    createFunction: () => ({}),
  },
}));

import { POST } from "~/app/api/webhooks/backend-jobs/route";
import { signBackendJobPayload } from "~/infrastructure/backend-jobs/backend-job-signature";

const SECRET = process.env.BACKEND_WEBHOOK_SECRET!;
// Chaves no formato que o backend gera (B2: o webhook recusa outras).
const UUID = "3f2b8c1e-9a4d-4e6b-8f1a-2c3d4e5f6a7b";
const CLIP_KEY = `clips/${UUID}/clip_0.mp4`;

function callback(body: Record<string, unknown>, secret = SECRET) {
  const raw = JSON.stringify(body);
  return new Request("http://localhost:3000/api/webhooks/backend-jobs", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-backend-signature": signBackendJobPayload(secret, raw, Math.floor(Date.now() / 1000)),
    },
    body: raw,
  });
}

function uniqueJobId(prefix: string) {
  return `${prefix}_it${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

describe("Webhook de jobs do backend (Postgres real)", () => {
  useRollbackTransactionPerTest();

  beforeEach(() => {
    mockInngestSend.mockReset();
    mockInngestSend.mockResolvedValue({ ids: ["evt"] });
  });

  it("succeeded: grava resultado no BackendJob e envia o evento só com ids (id determinístico)", async () => {
    const jobId = uniqueJobId("proc");
    await db.backendJob.create({ data: { id: jobId, jobType: "process_video" } });
    const result = { success: true, clips: [{ s3_key: CLIP_KEY, start: 1, end: 31 }] };

    const res = await POST(
      callback({ job_id: jobId, job_type: "process_video", status: "succeeded", result, error: null }),
    );

    expect(res.status).toBe(200);
    const row = await db.backendJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(row.status).toBe("succeeded");
    expect(row.result).toEqual(result);
    expect(row.completedAt).not.toBeNull();
    expect(mockInngestSend).toHaveBeenCalledWith({
      id: `backend-job-completed-${jobId}`,
      name: "backend-job/completed",
      data: { jobId, jobType: "process_video", status: "succeeded" },
    });
  });

  it("failed: grava status_code/detail", async () => {
    const jobId = uniqueJobId("dl");
    await db.backendJob.create({ data: { id: jobId, jobType: "download_youtube" } });

    const res = await POST(
      callback({
        job_id: jobId,
        job_type: "download_youtube",
        status: "failed",
        result: null,
        error: { status_code: 404, detail: "Video unavailable" },
      }),
    );

    expect(res.status).toBe(200);
    const row = await db.backendJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(row).toMatchObject({ status: "failed", errorStatus: 404, errorDetail: "Video unavailable", result: null });
  });

  it("callback repetido é idempotente: não sobrescreve o resultado e reenvia o MESMO id de evento", async () => {
    const jobId = uniqueJobId("proc");
    await db.backendJob.create({ data: { id: jobId, jobType: "process_video" } });
    const first = { job_id: jobId, job_type: "process_video", status: "succeeded", result: { clips: [] }, error: null };

    expect((await POST(callback(first))).status).toBe(200);
    const late = {
      job_id: jobId,
      job_type: "process_video",
      status: "failed",
      result: null,
      error: { status_code: 500, detail: "duplicado tardio" },
    };
    expect((await POST(callback(late))).status).toBe(200);

    const row = await db.backendJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(row.status).toBe("succeeded");
    expect(mockInngestSend).toHaveBeenCalledTimes(2);
    const ids = mockInngestSend.mock.calls.map(([evt]) => (evt as { id: string }).id);
    expect(new Set(ids)).toEqual(new Set([`backend-job-completed-${jobId}`]));
    expect((mockInngestSend.mock.calls[1]![0] as { data: { status: string } }).data.status).toBe("succeeded");
  });

  it("job desconhecido -> 404, nada é criado", async () => {
    const jobId = uniqueJobId("proc");
    const res = await POST(
      callback({ job_id: jobId, job_type: "process_video", status: "succeeded", result: { clips: [] }, error: null }),
    );
    expect(res.status).toBe(404);
    expect(await db.backendJob.findUnique({ where: { id: jobId } })).toBeNull();
    expect(mockInngestSend).not.toHaveBeenCalled();
  });

  it("job_type divergente -> 409, job continua dispatched", async () => {
    const jobId = uniqueJobId("dl");
    await db.backendJob.create({ data: { id: jobId, jobType: "download_youtube" } });
    const res = await POST(
      callback({ job_id: jobId, job_type: "process_video", status: "succeeded", result: { clips: [] }, error: null }),
    );
    expect(res.status).toBe(409);
    expect((await db.backendJob.findUniqueOrThrow({ where: { id: jobId } })).status).toBe("dispatched");
  });

  it("assinatura inválida -> 401 e o job não muda", async () => {
    const jobId = uniqueJobId("proc");
    await db.backendJob.create({ data: { id: jobId, jobType: "process_video" } });
    const res = await POST(
      callback(
        { job_id: jobId, job_type: "process_video", status: "succeeded", result: {}, error: null },
        "segredo-errado-0123456789abcdef0123456789",
      ),
    );
    expect(res.status).toBe(401);
    expect((await db.backendJob.findUniqueOrThrow({ where: { id: jobId } })).status).toBe("dispatched");
  });

  it("falha ao enviar o evento -> 500 (backend reenvia), resultado já gravado; o reenvio entrega o evento", async () => {
    const jobId = uniqueJobId("proc");
    await db.backendJob.create({ data: { id: jobId, jobType: "process_video" } });
    const body = { job_id: jobId, job_type: "process_video", status: "succeeded", result: { clips: [] }, error: null };
    mockInngestSend.mockRejectedValueOnce(new Error("inngest indisponível"));

    expect((await POST(callback(body))).status).toBe(500);
    expect((await db.backendJob.findUniqueOrThrow({ where: { id: jobId } })).status).toBe("succeeded");

    expect((await POST(callback(body))).status).toBe(200);
    expect(mockInngestSend).toHaveBeenCalledTimes(2);
  });
});
