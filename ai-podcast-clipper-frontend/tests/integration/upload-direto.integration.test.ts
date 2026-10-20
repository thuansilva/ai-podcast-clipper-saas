/**
 * @vitest-environment node
 *
 * Upload direto de vídeo — ponta a ponta no app (Postgres real), seguindo a
 * spec docs/historico/superpowers/specs/2026-10-18-upload-direto-de-video-spec.md:
 *
 *   generateUploadUrl (use case real) → PUT na URL assinada →
 *   confirmVideoUpload (use case real: HEAD no storage, opções, evento) →
 *   processVideoHandler → probe_video (callback assinado na ROTA REAL) →
 *   cobrança pela duração MEDIDA → process_video → clipes e créditos.
 *
 * Duas variantes do storage:
 * - "contra MinIO real": PUT de verdade pela URL assinada e HEAD de verdade
 *   (skip gracioso se o MinIO do docker-compose não estiver no ar, mesmo
 *   padrão de `storage/s3-storage.minio.integration.test.ts`);
 * - storage em memória: o resto do fluxo (probe, cobrança, clipes) roda
 *   sempre, inclusive no CI sem MinIO.
 *
 * Base para um e2e futuro: dados determinísticos, rota e contrato HTTP reais
 * (job_id, 202, X-Backend-Signature). Num e2e, o PUT vem do navegador, o
 * backend falso vira o `local_server.py` e o `step` vira o Inngest dev server.
 */
import { describe, it, expect, vi, beforeEach, beforeAll } from "vitest";
import { db } from "~/server/db";
import { useRollbackTransactionPerTest } from "../helpers/with-rollback-transaction";
import { createPipelineStepMock } from "../helpers/backend-job-sim";
import { probeMinio } from "../helpers/probe-minio";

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
import { CreateBucketCommand, DeleteObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { env } from "~/env";
import { processVideoHandler, getVideoProbeEndpoint } from "~/inngest/functions";
import { POST as backendJobsWebhook } from "~/app/api/webhooks/backend-jobs/route";
import { signBackendJobPayload } from "~/infrastructure/backend-jobs/backend-job-signature";
import { GenerateUploadUrlUseCase } from "~/application/use-cases/videos/generate-upload-url.use-case";
import { ConfirmVideoUploadUseCase } from "~/application/use-cases/videos/confirm-video-upload.use-case";
import { PrismaUploadedFileRepository } from "~/infrastructure/database/repositories/prisma-uploaded-file.repository";
import { InngestQueueGateway } from "~/infrastructure/queue/inngest-queue.gateway";
import { S3StorageGateway } from "~/infrastructure/storage/s3-storage.gateway";
import { UploadNotCompletedError } from "~/domain/errors/upload-not-completed-error";
import type { IStorageGateway } from "~/domain/ports/storage-gateway";
import { InMemoryStorageGateway } from "../mocks/in-memory-storage-gateway";

const RUN_ID = "01HE2EUPLOAD00000000000000";
const PROCESS_VIDEO_EVENT = "process-video-events";

/** Backend falso: aceita (202) e entrega o callback assinado à rota real. */
function fakeBackend(outcomes: {
  probe: Record<string, unknown> | { failed: { status_code: number; detail: string } };
  process?: Record<string, unknown>;
}) {
  const callbackStatuses: number[] = [];
  vi.mocked(undiciFetch).mockImplementation((async (url: unknown, init: { body: string }) => {
    const body = JSON.parse(init.body) as { job_id: string };
    const isProbe = String(url) === getVideoProbeEndpoint();
    const outcome = isProbe ? outcomes.probe : outcomes.process!;
    const failed = "failed" in outcome ? (outcome.failed as { status_code: number; detail: string }) : null;
    const callbackBody = JSON.stringify({
      job_id: body.job_id,
      job_type: isProbe ? "probe_video" : "process_video",
      status: failed ? "failed" : "succeeded",
      result: failed ? null : outcome,
      error: failed,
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

async function seedUser(credits = 20) {
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  return db.user.create({
    data: {
      id: `user_upload_${suffix}`,
      email: `upload-${suffix}@example.com`,
      password: "hashedpassword123",
      credits,
      reservedCredits: 0,
    },
  });
}

function useCases(storage: IStorageGateway) {
  const files = new PrismaUploadedFileRepository();
  return {
    generate: new GenerateUploadUrlUseCase(storage, files),
    confirm: new ConfirmVideoUploadUseCase(files, storage, new InngestQueueGateway()),
  };
}

/** Evento `process-video-events` que a confirmação enviou (o Inngest está mockado). */
function sentProcessVideoEvent() {
  const call = mockInngestSend.mock.calls.find(
    ([e]) => (e as { name: string }).name === PROCESS_VIDEO_EVENT,
  );
  return call?.[0] as { id?: string; name: string; data: Record<string, unknown> } | undefined;
}

describe("Upload direto — ponta a ponta no app (Postgres real, storage em memória)", () => {
  useRollbackTransactionPerTest();

  beforeEach(() => {
    vi.mocked(undiciFetch).mockReset();
    mockInngestSend.mockReset();
    mockInngestSend.mockResolvedValue({ ids: ["evt"] });
  });

  it("gera URL → objeto chega → confirma → probe mede 125,4 s → cobra 3 créditos e persiste os clipes", async () => {
    const user = await seedUser();
    const storage = new InMemoryStorageGateway();
    const { generate, confirm } = useCases(storage);
    const size = 12_345_678;

    const upload = await generate.execute({
      userId: user.id,
      filename: "Episódio 1 (final).mp4",
      contentType: "video/mp4",
      fileSizeBytes: size,
    });
    expect(upload.s3Key).toMatch(new RegExp(`^uploads/${user.id}/[0-9a-f-]{36}/Epis_dio_1__final_\\.mp4$`));
    storage.putObject(upload.s3Key, size); // o PUT do navegador

    const confirmed = await confirm.execute({
      userId: user.id,
      uploadedFileId: upload.uploadedFileId,
      mode: "auto",
      preset: "HORMOZI",
    });
    expect(confirmed).toEqual({ success: true, triggered: true, uploadedFileId: upload.uploadedFileId });

    const event = sentProcessVideoEvent();
    expect(event).toMatchObject({
      id: `confirm-upload-${upload.uploadedFileId}`,
      data: { uploadedFileId: upload.uploadedFileId, userId: user.id, mode: "auto", preset: "HORMOZI" },
    });
    const stored = await db.uploadedFile.findUniqueOrThrow({ where: { id: upload.uploadedFileId } });
    expect(stored).toMatchObject({ uploaded: true, sourceType: "UPLOAD", fileSizeBytes: BigInt(size), durationSeconds: 0 });

    const clipKey = `clips/${user.id}/${randomUUID()}/clip_0.mp4`;
    const { callbackStatuses } = fakeBackend({
      probe: { duration: 125.4, has_video: true, has_audio: true, width: 1920, height: 1080, format_name: "mov,mp4" },
      process: {
        success: true,
        file_id: upload.s3Key,
        clips: [{ s3_key: clipKey, title: "Momento", start: 5, end: 40, duration: 35 }],
      },
    });

    const out = await processVideoHandler({
      event: { data: event!.data as never },
      step: createPipelineStepMock(),
      runId: RUN_ID,
    });

    expect(out).toEqual({ success: true, uploadedFileId: upload.uploadedFileId });
    expect(callbackStatuses).toEqual([200, 200]);
    const probeBody = JSON.parse(String((vi.mocked(undiciFetch).mock.calls[0]![1] as { body: string }).body));
    expect(probeBody).toEqual({ s3_key: upload.s3Key, job_id: `probe_${upload.uploadedFileId}_${RUN_ID}` });

    const jobs = await db.backendJob.findMany({
      where: { id: { in: [`probe_${upload.uploadedFileId}_${RUN_ID}`, `proc_${upload.uploadedFileId}_${RUN_ID}`] } },
      orderBy: { id: "asc" },
    });
    expect(jobs.map((j) => [j.jobType, j.status])).toEqual([
      ["probe_video", "succeeded"],
      ["process_video", "succeeded"],
    ]);

    const processed = await db.uploadedFile.findUniqueOrThrow({ where: { id: upload.uploadedFileId } });
    expect(processed).toMatchObject({ status: "processed", durationSeconds: 126, s3Key: upload.s3Key });
    expect(await db.clip.count({ where: { uploadedFileId: upload.uploadedFileId } })).toBe(1);
    const after = await db.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(after.reservedCredits).toBe(0);
    expect(after.credits).toBe(20 - 3); // 126 s = 3 créditos (minuto ou fração)
  });

  it("confirmação sem o objeto no storage: recusa, não envia evento e o projeto continua pendente", async () => {
    const user = await seedUser();
    const storage = new InMemoryStorageGateway();
    const { generate, confirm } = useCases(storage);
    const upload = await generate.execute({
      userId: user.id,
      filename: "ep.mp4",
      contentType: "video/mp4",
      fileSizeBytes: 1000,
    });

    await expect(
      confirm.execute({ userId: user.id, uploadedFileId: upload.uploadedFileId }),
    ).rejects.toThrow(UploadNotCompletedError);

    expect(sentProcessVideoEvent()).toBeUndefined();
    expect((await db.uploadedFile.findUniqueOrThrow({ where: { id: upload.uploadedFileId } })).uploaded).toBe(false);
  });

  it("arquivo que não é vídeo (probe 422): nada reservado, nenhum GPU, projeto failed com o texto do backend", async () => {
    const user = await seedUser();
    const storage = new InMemoryStorageGateway();
    const { generate, confirm } = useCases(storage);
    const upload = await generate.execute({
      userId: user.id,
      filename: "nao-e-video.mp4",
      contentType: "video/mp4",
      fileSizeBytes: 50,
    });
    storage.putObject(upload.s3Key, 50);
    await confirm.execute({ userId: user.id, uploadedFileId: upload.uploadedFileId });
    fakeBackend({ probe: { failed: { status_code: 422, detail: "O arquivo enviado não é um vídeo válido." } } });

    const out = await processVideoHandler({
      event: { data: sentProcessVideoEvent()!.data as never },
      step: createPipelineStepMock(),
      runId: RUN_ID,
    });

    expect(out).toMatchObject({ success: false, error: "O arquivo enviado não é um vídeo válido." });
    expect(vi.mocked(undiciFetch)).toHaveBeenCalledTimes(1); // só o probe
    const failed = await db.uploadedFile.findUniqueOrThrow({ where: { id: upload.uploadedFileId } });
    expect(failed).toMatchObject({ status: "failed", errorMessage: "O arquivo enviado não é um vídeo válido." });
    const after = await db.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(after).toMatchObject({ credits: 20, reservedCredits: 0 });
  });
});

// --- Contra MinIO real ---------------------------------------------------------

const MINIO_ENDPOINT = process.env.TEST_MINIO_ENDPOINT ?? "http://localhost:9000";
const MINIO_BUCKET = "ai-podcast-clipper-test";
const MINIO_CREDENTIALS = {
  accessKeyId: process.env.TEST_MINIO_ACCESS_KEY ?? "minioadmin",
  secretAccessKey: process.env.TEST_MINIO_SECRET_KEY ?? "minioadmin",
};
const isMinioReachable = await probeMinio(MINIO_ENDPOINT);

describe.skipIf(!isMinioReachable)("Upload direto contra MinIO real (PUT e HEAD de verdade)", () => {
  useRollbackTransactionPerTest();

  const adminClient = new S3Client({
    region: "us-east-1",
    endpoint: MINIO_ENDPOINT,
    forcePathStyle: true,
    credentials: MINIO_CREDENTIALS,
  });
  const storage = new S3StorageGateway({
    region: "us-east-1",
    bucket: MINIO_BUCKET,
    credentials: MINIO_CREDENTIALS,
    endpoint: MINIO_ENDPOINT,
    forcePathStyle: true,
  });

  beforeAll(async () => {
    try {
      await adminClient.send(new CreateBucketCommand({ Bucket: MINIO_BUCKET }));
    } catch (error: unknown) {
      const name = (error as { name?: string }).name;
      if (name !== "BucketAlreadyOwnedByYou" && name !== "BucketAlreadyExists") throw error;
    }
  });

  beforeEach(() => {
    mockInngestSend.mockReset();
    mockInngestSend.mockResolvedValue({ ids: ["evt"] });
  });

  it("PUT pela URL assinada → confirmação passa (HEAD confere o tamanho) e enfileira com id idempotente", async () => {
    const user = await seedUser();
    const { generate, confirm } = useCases(storage);
    const payload = Buffer.from("fixture determinística de vídeo (o probe é do backend)\n", "utf8");

    const upload = await generate.execute({
      userId: user.id,
      filename: "minio.mp4",
      contentType: "video/mp4",
      fileSizeBytes: payload.length,
    });
    try {
      const put = await fetch(upload.signedUrl, {
        method: "PUT",
        headers: { "Content-Type": "video/mp4" },
        body: payload,
      });
      expect(put.status).toBe(200);

      const result = await confirm.execute({ userId: user.id, uploadedFileId: upload.uploadedFileId });

      expect(result.triggered).toBe(true);
      expect(sentProcessVideoEvent()?.id).toBe(`confirm-upload-${upload.uploadedFileId}`);
    } finally {
      await adminClient.send(new DeleteObjectCommand({ Bucket: MINIO_BUCKET, Key: upload.s3Key }));
    }
  });

  it("sem PUT (envio não terminou) → UploadNotCompletedError com o HEAD real", async () => {
    const user = await seedUser();
    const { generate, confirm } = useCases(storage);
    const upload = await generate.execute({
      userId: user.id,
      filename: "nunca-enviado.mp4",
      contentType: "video/mp4",
      fileSizeBytes: 10,
    });

    await expect(
      confirm.execute({ userId: user.id, uploadedFileId: upload.uploadedFileId }),
    ).rejects.toThrow(UploadNotCompletedError);
    expect(sentProcessVideoEvent()).toBeUndefined();
  });
});
