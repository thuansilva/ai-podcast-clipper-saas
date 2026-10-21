/**
 * @vitest-environment node
 *
 * Integração (Postgres real) - LGPD: a exclusão/anonimização de conta apaga
 * os `BackendJob` do usuário (o `result` guarda cópia da transcrição e
 * `BackendJob.userId` não tem FK). Também cobre o callback tardio do backend
 * para um job apagado: a rota real responde 404 sem quebrar e nada é recriado.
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
import { makeAnonymizeUserAndDeleteRowsUseCase } from "~/infrastructure/factories/use-case-factories";

const SECRET = process.env.BACKEND_WEBHOOK_SECRET!;
const UUID = "3f2b8c1e-9a4d-4e6b-8f1a-2c3d4e5f6a7b";
const CLIP_KEY = `clips/${UUID}/clip_0.mp4`;

function callback(body: Record<string, unknown>) {
  const raw = JSON.stringify(body);
  return new Request("http://localhost:3000/api/webhooks/backend-jobs", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-backend-signature": signBackendJobPayload(SECRET, raw, Math.floor(Date.now() / 1000)),
    },
    body: raw,
  });
}

function uid(label: string) {
  return `${label}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

describe("Exclusão de conta x BackendJob (Postgres real)", () => {
  useRollbackTransactionPerTest();

  beforeEach(() => {
    mockInngestSend.mockReset();
    mockInngestSend.mockResolvedValue({ ids: ["evt"] });
  });

  async function createUser(id: string) {
    await db.user.create({
      data: { id, email: `${id}@example.com`, name: "Pessoa", credits: 5, plan: "STARTER" },
    });
  }

  it("apaga os jobs do usuário (concluído e em andamento) e preserva os de outro usuário", async () => {
    const userId = uid("user_lgpd");
    const otherId = uid("user_other");
    await createUser(userId);
    await createUser(otherId);

    const doneId = uid("proc_done");
    const runningId = uid("proc_running");
    const otherJobId = uid("proc_other");
    await db.backendJob.create({
      data: {
        id: doneId,
        jobType: "process_video",
        userId,
        status: "succeeded",
        result: { clips: [{ words: [{ word: "transcricao pessoal" }] }] },
      },
    });
    await db.backendJob.create({ data: { id: runningId, jobType: "process_video", userId } });
    await db.backendJob.create({
      data: {
        id: otherJobId,
        jobType: "process_video",
        userId: otherId,
        status: "succeeded",
        result: { clips: [] },
      },
    });

    await makeAnonymizeUserAndDeleteRowsUseCase().execute({ userId });

    expect(await db.backendJob.findMany({ where: { userId } })).toHaveLength(0);
    expect(await db.backendJob.findUnique({ where: { id: doneId } })).toBeNull();
    expect(await db.backendJob.findUnique({ where: { id: runningId } })).toBeNull();
    expect(await db.backendJob.findUnique({ where: { id: otherJobId } })).not.toBeNull();

    const anonymized = await db.user.findUnique({ where: { id: userId } });
    expect(anonymized?.deletedAt).not.toBeNull();
  });

  it("callback tardio de um job apagado na exclusão: 404, não recria o job nem envia evento", async () => {
    const userId = uid("user_late");
    await createUser(userId);
    const jobId = uid("proc_late");
    await db.backendJob.create({ data: { id: jobId, jobType: "process_video", userId } });

    await makeAnonymizeUserAndDeleteRowsUseCase().execute({ userId });

    const res = await POST(
      callback({
        job_id: jobId,
        job_type: "process_video",
        status: "succeeded",
        result: { success: true, clips: [{ s3_key: CLIP_KEY, start: 1, end: 31 }] },
        error: null,
      }),
    );

    expect(res.status).toBe(404);
    expect(await db.backendJob.findUnique({ where: { id: jobId } })).toBeNull();
    expect(mockInngestSend).not.toHaveBeenCalled();
  });

  it("exclusão sem jobs e reexecução: idempotente", async () => {
    const userId = uid("user_nojobs");
    await createUser(userId);
    const useCase = makeAnonymizeUserAndDeleteRowsUseCase();
    await useCase.execute({ userId });
    await expect(useCase.execute({ userId })).resolves.toBeUndefined();
  });
});
