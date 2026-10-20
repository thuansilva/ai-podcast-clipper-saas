/**
 * @vitest-environment node
 *
 * Pipelines do Inngest com jobs assíncronos do backend (spec
 * 2026-10-17-backend-jobs-assincronos-webhook-spec.md): o step só dispara o
 * job (202), espera `backend-job/completed` sem ocupar função e lê o
 * resultado do `BackendJob`.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fetch as undiciFetch } from "undici";
import {
  asyncBackendFetch,
  createBackendJobDbMock,
  createPipelineStepMock,
} from "../../helpers/backend-job-sim";

vi.mock("undici", () => ({ Agent: vi.fn(), fetch: vi.fn() }));
vi.mock("~/env", () => ({
  env: {
    PROCESS_VIDEO_ENDPOINT: "https://modal.run/process_video",
    YOUTUBE_DOWNLOAD_ENDPOINT: "https://modal.run/download_youtube",
    AUTH_TOKEN: "mock-token",
  },
}));

const backendJobs = createBackendJobDbMock();
const mockFileFindUniqueOrThrow = vi.fn();
const mockFileFindUnique = vi.fn();
const mockFileUpdate = vi.fn();
const mockClipCreateMany = vi.fn();
const mockUserFindUnique = vi.fn();
const mockBatchUpdateMany = vi.fn();
const mockBatchFindUniqueOrThrow = vi.fn();
const mockBatchUpdate = vi.fn();

vi.mock("~/server/db", () => ({
  db: {
    // getter: o factory do vi.mock é içado acima da criação do mock.
    get backendJob() {
      return backendJobs.backendJob;
    },
    uploadedFile: {
      findUniqueOrThrow: (...a: unknown[]) => mockFileFindUniqueOrThrow(...a),
      findUnique: (...a: unknown[]) => mockFileFindUnique(...a),
      update: (...a: unknown[]) => mockFileUpdate(...a),
    },
    clip: { createMany: (...a: unknown[]) => mockClipCreateMany(...a) },
    user: { findUnique: (...a: unknown[]) => mockUserFindUnique(...a) },
    projectProcessingBatch: {
      updateMany: (...a: unknown[]) => mockBatchUpdateMany(...a),
      findUniqueOrThrow: (...a: unknown[]) => mockBatchFindUniqueOrThrow(...a),
      update: (...a: unknown[]) => mockBatchUpdate(...a),
    },
  },
}));

const mockHold = vi.fn();
const mockConsume = vi.fn();
const mockRefund = vi.fn();
vi.mock("~/infrastructure/factories/use-case-factories", () => ({
  makeHoldCreditsUseCase: () => ({ execute: mockHold }),
  makeConsumeCreditsUseCase: () => ({ execute: mockConsume }),
  makeRefundCreditsUseCase: () => ({ execute: mockRefund }),
}));

import {
  processVideoHandler,
  appendClipsToProjectHandler,
  processVideo,
  appendClipsToProject,
  PER_USER_BACKEND_JOB_CONCURRENCY,
} from "~/inngest/functions";
import { USER_BUSY_MESSAGE, USER_SLOT_MAX_ATTEMPTS } from "~/inngest/backend-jobs";

const DOWNLOAD_RESULT = {
  success: true,
  s3_key: "youtube/abc/original.mp4",
  title: "Episódio 42",
  duration: 600,
};
const GPU_RESULT = {
  success: true,
  clips: [{ title: "Clip 1", s3_key: "clips/c1.mp4", start: 10, end: 40, duration: 30 }],
};

type Legacy = (url: string) => Response;
function backend(legacy: Legacy) {
  vi.mocked(undiciFetch).mockImplementation(
    asyncBackendFetch(async (url) => legacy(String(url)), backendJobs.complete) as never,
  );
}
const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
const okBoth: Legacy = (url) =>
  url.includes("download_youtube") ? ok(DOWNLOAD_RESULT) : ok(GPU_RESULT);

const youtubeFile = {
  id: "file-1",
  userId: "user-1",
  s3Key: "youtube/placeholder.mp4",
  durationSeconds: 0,
  sourceType: "YOUTUBE",
  youtubeUrl: "https://www.youtube.com/watch?v=abcdefghijk",
  status: "queued",
  displayName: "video",
  sliceStartTime: null,
  sliceEndTime: null,
  creditsCost: 0,
  user: { id: "user-1", plan: "STARTER" },
};

beforeEach(() => {
  vi.clearAllMocks();
  mockFileFindUniqueOrThrow.mockResolvedValue(youtubeFile);
  mockFileFindUnique.mockResolvedValue({ userId: "user-1", creditsCost: 10, status: "processing" });
  mockUserFindUnique.mockResolvedValue({ reservedCredits: 10 });
  mockHold.mockResolvedValue({ success: true, heldCredits: 10 });
  mockConsume.mockResolvedValue({ success: true });
  mockFileUpdate.mockResolvedValue({});
  mockClipCreateMany.mockResolvedValue({ count: 1 });
  mockBatchUpdateMany.mockResolvedValue({ count: 1 });
  mockBatchFindUniqueOrThrow.mockResolvedValue({ id: "batch-1" });
  mockBatchUpdate.mockResolvedValue({});
});

describe("processVideoHandler com jobs assíncronos", () => {
  const event = { data: { uploadedFileId: "file-1", userId: "user-1", mode: "auto" as const } };

  it("sucesso: dispara download e GPU com job_id determinístico, espera os 2 eventos e persiste clipes", async () => {
    backend(okBoth);
    const step = createPipelineStepMock();

    const out = await processVideoHandler({ event, step, runId: "run-1" });

    expect(out).toEqual({ success: true, uploadedFileId: "file-1" });
    const bodies = vi.mocked(undiciFetch).mock.calls.map(([, init]) => JSON.parse(String((init as RequestInit).body)));
    expect(bodies.map((b) => b.job_id)).toEqual(["dl_file-1_run-1", "proc_file-1_run-1"]);
    // Nenhuma chamada com dispatcher sem timeout (função não fica esperando).
    for (const [, init] of vi.mocked(undiciFetch).mock.calls) {
      expect((init as { dispatcher?: unknown }).dispatcher).toBeUndefined();
    }
    expect(step.waitForEvent).toHaveBeenNthCalledWith(1, "wait-youtube-download", {
      event: "backend-job/completed",
      timeout: "15m",
      if: "async.data.jobId == 'dl_file-1_run-1'",
    });
    expect(step.waitForEvent).toHaveBeenNthCalledWith(2, "wait-gpu-job", {
      event: "backend-job/completed",
      timeout: "20m",
      if: "async.data.jobId == 'proc_file-1_run-1'",
    });
    // O resultado do download (lido do BackendJob) atualiza o projeto antes do hold
    // (o s3Key enviado ao GPU vem do banco real; coberto no teste de integração).
    expect(mockFileUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ s3Key: "youtube/abc/original.mp4", durationSeconds: 600 }) }),
    );
    expect(mockClipCreateMany).toHaveBeenCalledTimes(1);
    expect(mockConsume).toHaveBeenCalledWith(expect.objectContaining({ amount: 10, heldAmount: 10 }));
    expect(mockRefund).not.toHaveBeenCalled();
  });

  it("falha do GPU no callback -> reembolsa o hold com mensagem amigável (M2)", async () => {
    backend((url) =>
      url.includes("download_youtube") ? ok(DOWNLOAD_RESULT) : new Response("CUDA out of memory", { status: 500 }),
    );

    const out = await processVideoHandler({ event, step: createPipelineStepMock(), runId: "run-1" });

    expect(out.success).toBe(false);
    // M2: 5xx não mostra o detalhe técnico ("CUDA out of memory") ao usuário.
    expect(out).toMatchObject({ error: "Ocorreu um erro interno ao processar o vídeo. Tente novamente em alguns minutos." });
    expect(mockRefund).toHaveBeenCalledWith(expect.objectContaining({ userId: "user-1", amount: 10 }));
    expect(mockClipCreateMany).not.toHaveBeenCalled();
    expect(mockConsume).not.toHaveBeenCalled();
  });

  it("timeout do GPU (nenhum callback, waitForEvent null) -> reembolsa", async () => {
    vi.mocked(undiciFetch).mockImplementation((async (url: unknown, init: RequestInit) => {
      const { job_id } = JSON.parse(String(init.body));
      if (String(url).includes("download_youtube")) {
        await backendJobs.complete(job_id, { status: "succeeded", result: DOWNLOAD_RESULT });
      }
      return new Response(JSON.stringify({ job_id, status: "accepted" }), { status: 202 });
    }) as never);
    const step = createPipelineStepMock();
    step.waitForEvent.mockImplementation(async (id: string) => (id === "wait-gpu-job" ? null : { data: {} }));

    const out = await processVideoHandler({ event, step, runId: "run-1" });

    expect(out.success).toBe(false);
    expect((out as { error: string }).error).toMatch(/tempo limite/);
    expect(mockRefund).toHaveBeenCalledWith(expect.objectContaining({ amount: 10 }));
  });

  it("evento não chegou mas o banco já está succeeded (callback adiantado) -> segue normalmente", async () => {
    backend(okBoth);

    const out = await processVideoHandler({ event, step: createPipelineStepMock(null), runId: "run-1" });

    expect(out).toEqual({ success: true, uploadedFileId: "file-1" });
    expect(mockClipCreateMany).toHaveBeenCalledTimes(1);
  });

  it("download falha (404) -> não reserva créditos e marca o projeto como failed", async () => {
    backend((url) =>
      url.includes("download_youtube") ? new Response("Video unavailable", { status: 404 }) : ok(GPU_RESULT),
    );
    mockFileFindUnique.mockResolvedValue({ userId: "user-1", creditsCost: 0, status: "queued" });
    mockUserFindUnique.mockResolvedValue({ reservedCredits: 0 });

    const out = await processVideoHandler({ event, step: createPipelineStepMock(), runId: "run-1" });

    expect(out).toMatchObject({ success: false, error: "YouTube download failed with HTTP 404: Video unavailable" });
    expect(mockHold).not.toHaveBeenCalled();
    expect(vi.mocked(undiciFetch)).toHaveBeenCalledTimes(1);
    expect(mockFileUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "failed" }) }),
    );
  });

  it("upload direto não dispara download: mede o arquivo (probe) e depois processa", async () => {
    mockFileFindUniqueOrThrow.mockResolvedValue({ ...youtubeFile, sourceType: "UPLOAD", youtubeUrl: null, durationSeconds: 600 });
    backend((url) =>
      url.includes("probe_video")
        ? ok({ duration: 600, has_video: true, has_audio: true, width: 1920, height: 1080, format_name: "mp4" })
        : okBoth(url),
    );
    const step = createPipelineStepMock();

    await processVideoHandler({ event, step, runId: "run-1" });

    const urls = vi.mocked(undiciFetch).mock.calls.map(([url]) => String(url));
    expect(urls).toEqual(["https://modal.run/probe_video", "https://modal.run/process_video"]);
    expect(step.waitForEvent.mock.calls.map(([id]) => id)).toEqual(["wait-video-probe", "wait-gpu-job"]);
  });
});

describe("appendClipsToProjectHandler com jobs assíncronos", () => {
  const event = {
    data: {
      uploadedFileId: "file-1",
      batchId: "batch-1",
      userId: "user-1",
      mode: "auto" as const,
      aiSlice: { startTime: 0, endTime: 300 },
      excludedRanges: [],
    },
  };

  it("sucesso: job_ids appdl_/appproc_ por lote e por run", async () => {
    backend((url) =>
      url.includes("download_youtube")
        ? ok({ ...DOWNLOAD_RESULT, remapped_ranges: [{ original_start: 0, original_end: 300, offset_in_output: 0 }] })
        : ok(GPU_RESULT),
    );
    const step = createPipelineStepMock();

    const out = await appendClipsToProjectHandler({ event, step, runId: "run-9" });

    expect(out).toEqual({ success: true, uploadedFileId: "file-1", batchId: "batch-1" });
    const ids = vi.mocked(undiciFetch).mock.calls.map(([, init]) => JSON.parse(String((init as RequestInit).body)).job_id);
    expect(ids).toEqual(["appdl_batch-1_run-9", "appproc_batch-1_run-9"]);
    expect(step.waitForEvent).toHaveBeenCalledTimes(2);
    expect(mockBatchUpdate).toHaveBeenLastCalledWith({ where: { id: "batch-1" }, data: { status: "processed" } });
  });

  it("slice inválido falha ANTES de qualquer download", async () => {
    backend(okBoth);
    const out = await appendClipsToProjectHandler({
      event: { data: { ...event.data, aiSlice: { startTime: 10, endTime: 5 } } },
      step: createPipelineStepMock(),
      runId: "run-9",
    });
    expect(out.success).toBe(false);
    expect(vi.mocked(undiciFetch)).not.toHaveBeenCalled();
  });

  it("falha do GPU -> reembolsa só o lote e marca o lote como failed", async () => {
    backend((url) =>
      url.includes("download_youtube")
        ? ok({ ...DOWNLOAD_RESULT, remapped_ranges: [{ original_start: 0, original_end: 300, offset_in_output: 0 }] })
        : new Response("boom", { status: 500 }),
    );

    const out = await appendClipsToProjectHandler({ event, step: createPipelineStepMock(), runId: "run-9" });

    expect(out.success).toBe(false);
    expect(mockRefund).toHaveBeenCalledWith(expect.objectContaining({ amount: 10, skipFileStatusUpdate: true }));
    expect(mockBatchUpdate).toHaveBeenLastCalledWith({
      where: { id: "batch-1" },
      data: { status: "failed", errorMessage: "Ocorreu um erro interno ao processar o vídeo. Tente novamente em alguns minutos." },
    });
  });
});

describe("A1 (Adendo 1): um job do backend por usuário nos dois fluxos", () => {
  const event = { data: { uploadedFileId: "file-1", userId: "user-1", mode: "auto" as const } };

  it("grava o userId do dono do projeto em cada BackendJob", async () => {
    backend(okBoth);
    await processVideoHandler({ event, step: createPipelineStepMock(), runId: "run-1" });
    expect(backendJobs.jobs.get("dl_file-1_run-1")?.userId).toBe("user-1");
    expect(backendJobs.jobs.get("proc_file-1_run-1")?.userId).toBe("user-1");
  });

  it("outro job do mesmo usuário em andamento: dorme e reconfere; esgotou -> erro amigável, sem baixar nem reservar", async () => {
    backendJobs.jobs.set("appproc_batch-x_run-0", {
      id: "appproc_batch-x_run-0",
      jobType: "process_video",
      status: "dispatched",
      userId: "user-1",
      createdAt: new Date(),
    });
    backend(okBoth);
    mockFileFindUnique.mockResolvedValue({ userId: "user-1", creditsCost: 0, status: "queued" });
    mockUserFindUnique.mockResolvedValue({ reservedCredits: 0 });
    const step = createPipelineStepMock();

    const out = await processVideoHandler({ event, step, runId: "run-1" });

    expect(out).toMatchObject({ success: false, error: USER_BUSY_MESSAGE });
    expect(step.sleep).toHaveBeenCalledTimes(USER_SLOT_MAX_ATTEMPTS - 1);
    expect(vi.mocked(undiciFetch)).not.toHaveBeenCalled();
    expect(mockHold).not.toHaveBeenCalled();
  });

  it("process-video e append-clips-to-project compartilham a vaga por usuário (scope env, mesma key e limit)", () => {
    expect(PER_USER_BACKEND_JOB_CONCURRENCY).toEqual({ scope: "env", key: "event.data.userId", limit: 1 });
    const concurrencyOf = (fn: unknown) =>
      [((fn as { opts: { concurrency: unknown } }).opts.concurrency)].flat();
    expect(concurrencyOf(processVideo)).toContainEqual(PER_USER_BACKEND_JOB_CONCURRENCY);
    expect(concurrencyOf(appendClipsToProject)).toContainEqual(PER_USER_BACKEND_JOB_CONCURRENCY);
  });
});
