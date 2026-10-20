/**
 * @vitest-environment node
 *
 * Upload direto (spec 2026-10-18-upload-direto-de-video-spec.md): antes de
 * cobrar, o pipeline mede o arquivo no backend (`probe_video`, job
 * assíncrono) e usa ESSA duração para validar plano/cortes e reservar
 * créditos. A duração gravada pelo navegador nunca entra na conta.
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

vi.mock("~/server/db", () => ({
  db: {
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

import { processVideoHandler } from "~/inngest/functions";

const UPLOAD_KEY = "uploads/user-1/0b1c9e5e-3f5a-4d7e-9a43-1f2e3d4c5b6a/ep1.mp4";
const PROBE_RESULT = {
  duration: 125.4,
  has_video: true,
  has_audio: true,
  width: 1920,
  height: 1080,
  format_name: "mov,mp4",
};
const GPU_RESULT = {
  success: true,
  clips: [{ title: "Clip 1", s3_key: "clips/c1.mp4", start: 10, end: 40, duration: 30 }],
};

const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
function backend(impl: (url: string) => Response) {
  vi.mocked(undiciFetch).mockImplementation(
    asyncBackendFetch(async (url) => impl(String(url)), backendJobs.complete) as never,
  );
}

const uploadFile = {
  id: "file-2",
  userId: "user-1",
  s3Key: UPLOAD_KEY,
  // Valor que o navegador poderia ter influenciado: nunca deve ser usado.
  durationSeconds: 1,
  sourceType: "UPLOAD",
  youtubeUrl: null,
  status: "queued",
  displayName: "ep1.mp4",
  sliceStartTime: 0,
  sliceEndTime: 0,
  creditsCost: 0,
  user: { id: "user-1", plan: "STARTER" },
};

function calls() {
  return vi.mocked(undiciFetch).mock.calls.map(([url, init]) => ({
    url: String(url),
    body: JSON.parse(String((init as RequestInit).body)),
  }));
}

beforeEach(() => {
  vi.clearAllMocks();
  mockFileFindUniqueOrThrow.mockResolvedValue(uploadFile);
  mockFileFindUnique.mockResolvedValue({ userId: "user-1", creditsCost: 0, status: "processing" });
  mockUserFindUnique.mockResolvedValue({ reservedCredits: 0 });
  mockHold.mockResolvedValue({ success: true, heldCredits: 3 });
  mockConsume.mockResolvedValue({ success: true });
  mockFileUpdate.mockResolvedValue({});
  mockClipCreateMany.mockResolvedValue({ count: 1 });
});

describe("processVideoHandler — upload direto com probe_video", () => {
  const event = { data: { uploadedFileId: "file-2", userId: "user-1", mode: "auto" as const } };

  it("mede o arquivo (job probe determinístico) e cobra pela duração medida, não pela do registro", async () => {
    backend((url) => (url.includes("probe_video") ? ok(PROBE_RESULT) : ok(GPU_RESULT)));
    const step = createPipelineStepMock();

    const out = await processVideoHandler({ event, step, runId: "run-1" });

    expect(out).toEqual({ success: true, uploadedFileId: "file-2" });
    expect(calls()).toEqual([
      { url: "https://modal.run/probe_video", body: { s3_key: UPLOAD_KEY, job_id: "probe_file-2_run-1" } },
      expect.objectContaining({ url: "https://modal.run/process_video" }),
    ]);
    expect(calls()[1]!.body.s3_key).toBe(UPLOAD_KEY);
    // 125,4 s arredonda para cima: nunca cobra menos do que o vídeo tem.
    expect(mockFileUpdate).toHaveBeenCalledWith({
      where: { id: "file-2" },
      data: { durationSeconds: 126 },
    });
    expect(mockHold).toHaveBeenCalledWith(expect.objectContaining({ durationSeconds: 126 }));
    expect(step.waitForEvent).toHaveBeenCalledWith(
      "wait-video-probe",
      expect.objectContaining({ timeout: "5m", if: "async.data.jobId == 'probe_file-2_run-1'" }),
    );
  });

  it("arquivo que não é vídeo (422 do probe): não chama a GPU, não reserva, mostra o texto do backend", async () => {
    backend((url) =>
      url.includes("probe_video")
        ? new Response("O arquivo enviado não é um vídeo válido.", { status: 422 })
        : ok(GPU_RESULT),
    );
    const step = createPipelineStepMock();

    const out = await processVideoHandler({ event, step, runId: "run-1" });

    expect(out).toMatchObject({ success: false, error: "O arquivo enviado não é um vídeo válido." });
    expect(calls().map((c) => c.url)).toEqual(["https://modal.run/probe_video"]);
    expect(mockHold).not.toHaveBeenCalled();
    expect(mockFileUpdate).toHaveBeenCalledWith({
      where: { id: "file-2" },
      data: { status: "failed", errorMessage: "O arquivo enviado não é um vídeo válido." },
    });
  });

  it("corte manual além do fim MEDIDO falha antes de reservar créditos", async () => {
    backend((url) => (url.includes("probe_video") ? ok(PROBE_RESULT) : ok(GPU_RESULT)));
    const step = createPipelineStepMock();

    const out = await processVideoHandler({
      event: {
        data: {
          uploadedFileId: "file-2",
          userId: "user-1",
          mode: "manual" as const,
          manualCuts: [{ startTime: 100, endTime: 150 }],
        },
      },
      step,
      runId: "run-1",
    });

    expect(out.success).toBe(false);
    expect(mockHold).not.toHaveBeenCalled();
    expect(calls().map((c) => c.url)).toEqual(["https://modal.run/probe_video"]);
  });

  it("YouTube não passa pelo probe", async () => {
    mockFileFindUniqueOrThrow.mockResolvedValue({
      ...uploadFile,
      sourceType: "YOUTUBE",
      youtubeUrl: "https://www.youtube.com/watch?v=abcdefghijk",
      s3Key: "youtube/placeholder.mp4",
    });
    backend((url) =>
      url.includes("download_youtube")
        ? ok({ success: true, s3_key: "youtube/abc/original.mp4", title: "t", duration: 600 })
        : ok(GPU_RESULT),
    );
    const step = createPipelineStepMock();

    await processVideoHandler({ event, step, runId: "run-1" });

    expect(calls().some((c) => c.url.includes("probe_video"))).toBe(false);
  });
});
