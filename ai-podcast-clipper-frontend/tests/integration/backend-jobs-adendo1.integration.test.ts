/**
 * @vitest-environment node
 *
 * Integração (Postgres real) das correções do Adendo 1 da spec
 * 2026-10-17-backend-jobs-assincronos-webhook-spec.md:
 * - A1: um job do backend por usuário (gate no step de disparo);
 * - M1: timeout encerra o job (`timed_out`), chama `/cancel_job` e o
 *   callback tardio recebe 409 sem alterar nada;
 * - B1: corpo lido em stream com teto (413);
 * - B2: `result` fora do contrato do `job_type` → 400.
 *
 * Rota real, repositório real e handler real; só o transporte HTTP para o
 * backend (`undici.fetch`) e o envio de evento ao Inngest são trocados.
 * Dados determinísticos por teste, para servir de base a um e2e.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";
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
import { env } from "~/env";
import { processVideoHandler } from "~/inngest/functions";
import {
  awaitBackendJobResult,
  getCancelJobEndpoint,
  USER_BUSY_MESSAGE,
  USER_SLOT_MAX_ATTEMPTS,
} from "~/inngest/backend-jobs";
import { PrismaBackendJobRepository } from "~/infrastructure/database/repositories/prisma-backend-job.repository";
import { POST as backendJobsWebhook } from "~/app/api/webhooks/backend-jobs/route";
import {
  MAX_BACKEND_JOB_CALLBACK_BYTES,
  signBackendJobPayload,
} from "~/infrastructure/backend-jobs/backend-job-signature";

const repo = new PrismaBackendJobRepository();

function signedCallback(body: Record<string, unknown>) {
  const raw = JSON.stringify(body);
  return new Request("http://localhost:3000/api/webhooks/backend-jobs", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-backend-signature": signBackendJobPayload(env.BACKEND_WEBHOOK_SECRET, raw, Math.floor(Date.now() / 1000)),
    },
    body: raw,
  });
}

function uid(prefix: string) {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

async function seedUserAndYouTubeFile() {
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const user = await db.user.create({
    data: {
      id: `user_adendo1_${suffix}`,
      email: `adendo1-${suffix}@example.com`,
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

describe("Adendo 1 — jobs do backend (Postgres real)", () => {
  useRollbackTransactionPerTest();

  beforeEach(() => {
    vi.mocked(undiciFetch).mockReset();
    mockInngestSend.mockReset();
    mockInngestSend.mockResolvedValue({ ids: ["evt"] });
  });

  describe("A1: um job do backend por usuário", () => {
    it("repositório: só job dispatched recente de OUTRO id e do MESMO usuário ocupa a vaga", async () => {
      const userId = uid("user");
      const since = new Date(Date.now() - 30 * 60 * 1000);
      await repo.ensureDispatched("proc_self_run1", "process_video", userId);
      expect(await repo.hasOtherActiveJobForUser(userId, "proc_self_run1", since)).toBe(false);

      await repo.ensureDispatched(uid("dl_other"), "download_youtube", uid("someone_else"));
      expect(await repo.hasOtherActiveJobForUser(userId, "proc_self_run1", since)).toBe(false);

      const oldId = uid("dl_old");
      await db.backendJob.create({
        data: { id: oldId, jobType: "download_youtube", userId, createdAt: new Date(Date.now() - 31 * 60 * 1000) },
      });
      expect(await repo.hasOtherActiveJobForUser(userId, "proc_self_run1", since)).toBe(false);

      const finishedId = uid("dl_done");
      await repo.ensureDispatched(finishedId, "download_youtube", userId);
      await repo.complete(finishedId, { status: "succeeded", result: {} });
      expect(await repo.hasOtherActiveJobForUser(userId, "proc_self_run1", since)).toBe(false);

      await repo.ensureDispatched(uid("dl_busy"), "download_youtube", userId);
      expect(await repo.hasOtherActiveJobForUser(userId, "proc_self_run1", since)).toBe(true);
    });

    it("handler: outro vídeo do mesmo usuário em andamento → reconfere a cada 30s e, esgotado, falha amigável sem baixar nem cobrar", async () => {
      const { user, file } = await seedUserAndYouTubeFile();
      await repo.ensureDispatched(uid("proc_outro_projeto"), "process_video", user.id);
      const step = createPipelineStepMock();

      const out = await processVideoHandler({
        event: { data: { uploadedFileId: file.id, userId: user.id, mode: "auto" } },
        step,
        runId: "RUN_A1",
      });

      expect(out).toMatchObject({ success: false, error: USER_BUSY_MESSAGE });
      expect(step.sleep).toHaveBeenCalledTimes(USER_SLOT_MAX_ATTEMPTS - 1);
      expect(undiciFetch).not.toHaveBeenCalled();
      expect(await db.backendJob.findUnique({ where: { id: `dl_${file.id}_RUN_A1` } })).toBeNull();
      const updatedUser = await db.user.findUniqueOrThrow({ where: { id: user.id } });
      expect(updatedUser).toMatchObject({ credits: 20, reservedCredits: 0 });
      const updatedFile = await db.uploadedFile.findUniqueOrThrow({ where: { id: file.id } });
      expect(updatedFile).toMatchObject({ status: "failed", errorMessage: USER_BUSY_MESSAGE });
    });
  });

  describe("M1: timeout encerra o job", () => {
    it("timeout → timed_out no banco, POST /cancel_job {job_id}, e o callback tardio recebe 409 sem alterar nada", async () => {
      const jobId = uid("proc_timeout");
      await repo.ensureDispatched(jobId, "process_video", uid("user"));
      vi.mocked(undiciFetch).mockResolvedValue(new Response('{"status":"accepted"}', { status: 202 }) as never);

      await expect(
        awaitBackendJobResult({
          step: createPipelineStepMock(null),
          jobId,
          jobType: "process_video",
          alreadyCompleted: false,
          waitStepId: "wait-gpu-job",
          loadStepId: "load-gpu-job-result",
        }),
      ).rejects.toThrow(/tempo limite/);

      const row = await db.backendJob.findUniqueOrThrow({ where: { id: jobId } });
      expect(row.status).toBe("timed_out");
      expect(row.completedAt).not.toBeNull();
      const [url, init] = vi.mocked(undiciFetch).mock.calls[0]!;
      expect(url).toBe(getCancelJobEndpoint());
      expect(JSON.parse(String((init as { body: string }).body))).toEqual({ job_id: jobId });

      const late = await backendJobsWebhook(
        signedCallback({
          job_id: jobId,
          job_type: "process_video",
          status: "succeeded",
          result: { clips: [{ s3_key: `clips/${randomUUID()}/clip_0.mp4` }] },
          error: null,
        }),
      );
      expect(late.status).toBe(409);
      const after = await db.backendJob.findUniqueOrThrow({ where: { id: jobId } });
      expect(after.status).toBe("timed_out");
      expect(after.result).toBeNull();
      expect(mockInngestSend).not.toHaveBeenCalled();
    });

    it("cancel indisponível não impede o encerramento nem o reembolso (pipeline completo)", async () => {
      const { user, file } = await seedUserAndYouTubeFile();
      // Backend aceita tudo mas nunca chama o webhook; /cancel_job fora do ar.
      vi.mocked(undiciFetch).mockImplementation((async (url: unknown, init: { body: string }) => {
        if (String(url) === getCancelJobEndpoint()) throw new Error("ECONNREFUSED");
        const { job_id } = JSON.parse(init.body);
        if (String(url).includes("download_youtube")) {
          await repo.complete(job_id, {
            status: "succeeded",
            result: { s3_key: `youtube/${randomUUID()}/original.mp4`, title: "t", duration: 120 },
          });
        }
        return new Response(JSON.stringify({ job_id, status: "accepted" }), { status: 202 });
      }) as never);
      const step = createPipelineStepMock();
      step.waitForEvent.mockImplementation(async (id: string) => (id === "wait-gpu-job" ? null : { data: {} }));

      const out = await processVideoHandler({
        event: { data: { uploadedFileId: file.id, userId: user.id, mode: "auto" } },
        step,
        runId: "RUN_M1",
      });

      expect(out.success).toBe(false);
      expect((await db.backendJob.findUniqueOrThrow({ where: { id: `proc_${file.id}_RUN_M1` } })).status).toBe("timed_out");
      const updatedUser = await db.user.findUniqueOrThrow({ where: { id: user.id } });
      expect(updatedUser).toMatchObject({ credits: 20, reservedCredits: 0 });
    });
  });

  describe("RF-INGEST-14: YouTube bloqueou o download (anti-bot)", () => {
    // Texto que o backend envia (`YOUTUBE_BOT_BLOCKED_DETAIL`), copiado aqui de propósito.
    const BLOCKED =
      'Não conseguimos baixar este vídeo do YouTube no momento. Se você tiver o arquivo do vídeo, envie pela aba "Enviar arquivo". Nenhum crédito foi cobrado.';

    it("callback assinado com 403 → projeto failed com o texto do backend, sem prefixo técnico e sem cobrar", async () => {
      const { user, file } = await seedUserAndYouTubeFile();
      vi.mocked(undiciFetch).mockImplementation((async (url: unknown, init: { body: string }) => {
        const { job_id } = JSON.parse(init.body);
        if (String(url).includes("download_youtube")) {
          const res = await backendJobsWebhook(
            signedCallback({
              job_id,
              job_type: "download_youtube",
              status: "failed",
              result: null,
              error: { status_code: 403, detail: BLOCKED },
            }),
          );
          expect(res.status).toBe(200);
        }
        return new Response(JSON.stringify({ job_id, status: "accepted" }), { status: 202 });
      }) as never);

      const out = await processVideoHandler({
        event: { data: { uploadedFileId: file.id, userId: user.id, mode: "auto" } },
        step: createPipelineStepMock(),
        runId: "RUN_BOT",
      });

      expect(out.success).toBe(false);
      const job = await db.backendJob.findUniqueOrThrow({ where: { id: `dl_${file.id}_RUN_BOT` } });
      expect(job).toMatchObject({ status: "failed", errorStatus: 403, errorDetail: BLOCKED });
      const updatedFile = await db.uploadedFile.findUniqueOrThrow({ where: { id: file.id } });
      expect(updatedFile).toMatchObject({ status: "failed", errorMessage: BLOCKED });
      const updatedUser = await db.user.findUniqueOrThrow({ where: { id: user.id } });
      expect(updatedUser).toMatchObject({ credits: 20, reservedCredits: 0 });
      expect(await db.backendJob.findUnique({ where: { id: `proc_${file.id}_RUN_BOT` } })).toBeNull();
    });
  });

  describe("B1/B2: limites da rota", () => {
    it("413 lendo em stream acima de 4 MB, sem gravar nada", async () => {
      const jobId = uid("proc_big");
      await repo.ensureDispatched(jobId, "process_video", null);
      const chunk = new Uint8Array(1024 * 1024).fill(0x61);
      let sent = 0;
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          sent += chunk.byteLength;
          controller.enqueue(chunk);
          if (sent > MAX_BACKEND_JOB_CALLBACK_BYTES * 2) controller.close();
        },
      });
      const res = await backendJobsWebhook(
        new Request("http://localhost:3000/api/webhooks/backend-jobs", {
          method: "POST",
          body: stream,
          // @ts-expect-error duplex é exigido pelo undici para corpo em stream
          duplex: "half",
        }),
      );
      expect(res.status).toBe(413);
      expect((await db.backendJob.findUniqueOrThrow({ where: { id: jobId } })).status).toBe("dispatched");
    });

    it("400 para result de download com s3_key fora do padrão, sem gravar nada", async () => {
      const jobId = uid("dl_badkey");
      await repo.ensureDispatched(jobId, "download_youtube", null);
      const res = await backendJobsWebhook(
        signedCallback({
          job_id: jobId,
          job_type: "download_youtube",
          status: "succeeded",
          result: { s3_key: `clips/${randomUUID()}/clip_0.mp4`, title: "t", duration: 10 },
          error: null,
        }),
      );
      expect(res.status).toBe(400);
      const row = await db.backendJob.findUniqueOrThrow({ where: { id: jobId } });
      expect(row).toMatchObject({ status: "dispatched", result: null });
    });

    it("400 para result de processamento com clipe fora de clips/", async () => {
      const jobId = uid("proc_badclip");
      await repo.ensureDispatched(jobId, "process_video", null);
      const res = await backendJobsWebhook(
        signedCallback({
          job_id: jobId,
          job_type: "process_video",
          status: "succeeded",
          result: { clips: [{ s3_key: "uploads/outro_usuario/x.mp4" }] },
          error: null,
        }),
      );
      expect(res.status).toBe(400);
      expect((await db.backendJob.findUniqueOrThrow({ where: { id: jobId } })).status).toBe("dispatched");
    });
  });
});
