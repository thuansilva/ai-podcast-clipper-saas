/**
 * @vitest-environment node
 *
 * Ponta a ponta do fluxo assíncrono (Postgres real): `processVideoHandler`
 * dispara download e processamento → o "backend" falso responde 202 e,
 * como o backend real, chama a ROTA REAL `/api/webhooks/backend-jobs` com o
 * callback assinado → o pipeline lê o `BackendJob` e persiste clipes /
 * consome créditos.
 *
 * Base para um e2e futuro: dados determinísticos, a rota e o contrato HTTP
 * reais (job_id, 202, X-Backend-Signature), só o transporte trocado. Num
 * e2e, o backend falso vira o `local_server.py` e o `step` vira o Inngest
 * dev server.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { db } from "~/server/db";
import { useRollbackTransactionPerTest } from "../helpers/with-rollback-transaction";
import { createPipelineStepMock } from "../helpers/backend-job-sim";

vi.mock("undici", () => ({ Agent: vi.fn(), fetch: vi.fn() }));

const mockInngestSend = vi.fn();
vi.mock("~/inngest/client", () => ({
  inngest: {
    send: (...args: unknown[]) => mockInngestSend(...args),
    createFunction: () => ({}),
  },
}));

import { fetch as undiciFetch } from "undici";
import { randomUUID } from "node:crypto";
import { env } from "~/env";
import { processVideoHandler, getYouTubeDownloadEndpoint } from "~/inngest/functions";
import { POST as backendJobsWebhook } from "~/app/api/webhooks/backend-jobs/route";
import { signBackendJobPayload } from "~/infrastructure/backend-jobs/backend-job-signature";

const RUN_ID = "01HE2ERUN0000000000000000";

type FakeOutcome =
  | { status: "succeeded"; result: Record<string, unknown> }
  | { status: "failed"; status_code: number; detail: string };

/** Backend falso: aceita (202) e entrega o callback assinado à rota real. */
function fakeBackend(outcomes: { download: FakeOutcome; process?: FakeOutcome }) {
  const callbackStatuses: number[] = [];
  vi.mocked(undiciFetch).mockImplementation((async (url: unknown, init: { body: string }) => {
    const body = JSON.parse(init.body) as { job_id: string };
    const isDownload = String(url) === getYouTubeDownloadEndpoint();
    const outcome = isDownload ? outcomes.download : outcomes.process!;
    const callbackBody = JSON.stringify({
      job_id: body.job_id,
      job_type: isDownload ? "download_youtube" : "process_video",
      status: outcome.status,
      result: outcome.status === "succeeded" ? outcome.result : null,
      error: outcome.status === "failed" ? { status_code: outcome.status_code, detail: outcome.detail } : null,
    });
    const res = await backendJobsWebhook(
      new Request("http://localhost:3000/api/webhooks/backend-jobs", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-backend-signature": signBackendJobPayload(
            env.BACKEND_WEBHOOK_SECRET,
            callbackBody,
            Math.floor(Date.now() / 1000),
          ),
        },
        body: callbackBody,
      }),
    );
    callbackStatuses.push(res.status);
    return new Response(JSON.stringify({ job_id: body.job_id, status: "accepted" }), { status: 202 });
  }) as never);
  return { callbackStatuses };
}

describe("Jobs assíncronos do backend — ponta a ponta (Postgres real)", () => {
  useRollbackTransactionPerTest();

  beforeEach(() => {
    vi.mocked(undiciFetch).mockReset();
    mockInngestSend.mockReset();
    mockInngestSend.mockResolvedValue({ ids: ["evt"] });
  });

  async function seedYouTubeProject() {
    const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const user = await db.user.create({
      data: {
        id: `user_e2e_jobs_${suffix}`,
        email: `e2e-jobs-${suffix}@example.com`,
        password: "hashedpassword123",
        credits: 20,
        reservedCredits: 0,
      },
    });
    const file = await db.uploadedFile.create({
      data: {
        userId: user.id,
        s3Key: `youtube/${randomUUID()}/original.mp4`,
        displayName: "podcast",
        status: "queued",
        durationSeconds: 0,
        sourceType: "YOUTUBE",
        youtubeUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      },
    });
    return { user, file };
  }

  it("dispara → callback assinado → persiste clipes, consome créditos e conclui os 2 jobs", async () => {
    const { user, file } = await seedYouTubeProject();
    // Chaves no formato que o backend gera (B2: o webhook recusa outras).
    const sourceUuid = randomUUID();
    const downloadedKey = `youtube/${sourceUuid}/original.mp4`;
    const clipKey = `clips/${sourceUuid}/clip_0.mp4`;
    const { callbackStatuses } = fakeBackend({
      download: {
        status: "succeeded",
        result: { success: true, s3_key: downloadedKey, title: "Episódio E2E", duration: 180 },
      },
      process: {
        status: "succeeded",
        result: {
          success: true,
          file_id: downloadedKey,
          clips: [
            { s3_key: clipKey, title: "Momento", start: 5, end: 40, duration: 35 },
          ],
        },
      },
    });
    const step = createPipelineStepMock();

    const out = await processVideoHandler({
      event: { data: { uploadedFileId: file.id, userId: user.id, mode: "auto" } },
      step,
      runId: RUN_ID,
    });

    expect(out).toEqual({ success: true, uploadedFileId: file.id });
    expect(callbackStatuses).toEqual([200, 200]);

    // O GPU recebeu o s3_key que o download devolveu (lido do BackendJob → UploadedFile).
    const gpuBody = JSON.parse(String((vi.mocked(undiciFetch).mock.calls[1]![1] as { body: string }).body));
    expect(gpuBody.s3_key).toBe(downloadedKey);
    expect(gpuBody.job_id).toBe(`proc_${file.id}_${RUN_ID}`);

    const jobs = await db.backendJob.findMany({
      where: { id: { in: [`dl_${file.id}_${RUN_ID}`, `proc_${file.id}_${RUN_ID}`] } },
      orderBy: { id: "asc" },
    });
    expect(jobs.map((j) => j.status)).toEqual(["succeeded", "succeeded"]);

    const clips = await db.clip.findMany({ where: { uploadedFileId: file.id } });
    expect(clips).toHaveLength(1);
    expect(clips[0]).toMatchObject({ s3Key: clipKey, sourceStartTime: 5, sourceEndTime: 40 });

    const updatedFile = await db.uploadedFile.findUniqueOrThrow({ where: { id: file.id } });
    expect(updatedFile).toMatchObject({ status: "processed", s3Key: downloadedKey, durationSeconds: 180 });
    const updatedUser = await db.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(updatedUser.reservedCredits).toBe(0);
    expect(updatedUser.credits).toBe(20 - 3); // 180 s = 3 créditos

    // Os 2 eventos que acordariam o waitForEvent saíram com o jobId certo.
    expect(mockInngestSend.mock.calls.map(([e]) => (e as { data: { jobId: string } }).data.jobId)).toEqual([
      `dl_${file.id}_${RUN_ID}`,
      `proc_${file.id}_${RUN_ID}`,
    ]);
  });

  it("falha do GPU via callback → reembolsa o hold e marca o projeto como failed", async () => {
    const { user, file } = await seedYouTubeProject();
    fakeBackend({
      download: {
        status: "succeeded",
        result: { success: true, s3_key: `youtube/${randomUUID()}/original.mp4`, title: "t", duration: 120 },
      },
      process: { status: "failed", status_code: 500, detail: "CUDA out of memory" },
    });

    const out = await processVideoHandler({
      event: { data: { uploadedFileId: file.id, userId: user.id, mode: "auto" } },
      step: createPipelineStepMock(),
      runId: RUN_ID,
    });

    // M2: 5xx chega ao usuário sem detalhe técnico.
    expect(out).toMatchObject({ success: false, error: "Ocorreu um erro interno ao processar o vídeo. Tente novamente em alguns minutos." });
    expect(await db.clip.count({ where: { uploadedFileId: file.id } })).toBe(0);
    const updatedUser = await db.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(updatedUser.reservedCredits).toBe(0);
    expect(updatedUser.credits).toBe(20);
    const updatedFile = await db.uploadedFile.findUniqueOrThrow({ where: { id: file.id } });
    expect(updatedFile.status).toBe("failed");
  });
});
