/**
 * Auditoria de segurança (Fase 3) do contrato v2 de `POST /process_video`.
 *
 * Brecha coberta: `buildProcessVideoPayload` deriva `mode` da PRESENÇA de
 * cortes (D6), mas a reserva de créditos em `validate-and-reserve-credits`
 * só usava o preço manual quando `event.data.mode === "manual"`. Um usuário
 * autenticado chamando a Server Action diretamente (`processVideo` /
 * `importYouTubeVideo`) com `mode` omitido ou `"auto"` + até 50 cortes
 * fazia o crédito ser reservado pelo preço AUTOMÁTICO (duração do vídeo,
 * ex.: 1 crédito para um vídeo de 1 min) enquanto o backend processava TODOS
 * os cortes em modo manual (até 50 clipes, sem o `clips_limit=5` do auto).
 *
 * Regra aplicada (espelha RN-PIPE-MANUAL-03 do backend, que já rejeita
 * `mode="auto"` + `manual_cuts`): cortes manuais exigem `mode="manual"`; a
 * combinação ambígua é erro explícito ANTES de reservar crédito e ANTES de
 * chamar o GPU.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { processVideoHandler, type PipelineStep } from "~/inngest/functions";
import type { ManualCutDTO } from "~/application/dtos/video-dtos";

import { fetch as undiciFetch } from "undici";
import {
  answeringVideoProbe,
  asyncBackendFetch,
  backendCallsTo,
  createBackendJobDbMock,
} from "../../helpers/backend-job-sim";

// Jobs assíncronos (spec 2026-10-17): o backend responde 202 e o resultado
// chega pelo webhook. `mockBackendFetch` mantém os cenários síncronos de
// antes (resposta 200/4xx/5xx) e grava o resultado no `db.backendJob`
// mockado, como o webhook gravaria.
const backendJobs = createBackendJobDbMock();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
// Upload direto: o pipeline mede o arquivo (`probe_video`) antes de cobrar;
// o probe "mede" o vídeo do cenário (a duração do fixture do banco).
let scenarioDurationSeconds = 0;
const rememberScenario = <T,>(file: T): T => {
  const duration = (file as { durationSeconds?: number } | undefined)?.durationSeconds;
  if (typeof duration === "number") scenarioDurationSeconds = duration;
  return file;
};
const withProbe = (impl: (...args: any[]) => any) =>
  answeringVideoProbe(impl, () => scenarioDurationSeconds);
const mockBackendFetch = (impl: (...args: any[]) => any) =>
  vi.mocked(undiciFetch).mockImplementation(asyncBackendFetch(withProbe(impl), backendJobs.complete) as never);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
// Uploads passam por 2 chamadas (probe + GPU): "once" fica válido para as duas.
const mockBackendFetchOnce = (impl: (...args: any[]) => any) =>
  vi.mocked(undiciFetch).mockImplementation(asyncBackendFetch(withProbe(impl), backendJobs.complete) as never);
vi.mock("undici", () => ({ Agent: vi.fn(), fetch: vi.fn() }));

vi.mock("~/env", () => ({
  env: {
    PROCESS_VIDEO_ENDPOINT: "https://modal.run/process-video",
    AUTH_TOKEN: "mock-token",
    S3_BUCKET_NAME: "mock-bucket",
  },
}));

const mockUploadedFileFindUniqueOrThrow = vi.fn();
const mockUploadedFileUpdate = vi.fn();
const mockUploadedFileFindUnique = vi.fn();
const mockClipCreateMany = vi.fn();
const mockUserFindUnique = vi.fn();

vi.mock("~/server/db", () => ({
  db: {
    // getter: o factory do vi.mock é içado acima da criação do mock.
    get backendJob() {
      return backendJobs.backendJob;
    },
    uploadedFile: {
      findUniqueOrThrow: async (...args: unknown[]) =>
        rememberScenario(await mockUploadedFileFindUniqueOrThrow(...args)),
      update: (...args: unknown[]) => mockUploadedFileUpdate(...args),
      findUnique: (...args: unknown[]) => mockUploadedFileFindUnique(...args),
    },
    clip: {
      createMany: (...args: unknown[]) => mockClipCreateMany(...args),
    },
    user: {
      findUnique: (...args: unknown[]) => mockUserFindUnique(...args),
    },
  },
}));

const mockHoldCreditsExecute = vi.fn();
const mockConsumeCreditsExecute = vi.fn();
const mockRefundCreditsExecute = vi.fn();

vi.mock("~/infrastructure/factories/use-case-factories", () => ({
  makeHoldCreditsUseCase: () => ({ execute: mockHoldCreditsExecute }),
  makeConsumeCreditsUseCase: () => ({ execute: mockConsumeCreditsExecute }),
  makeRefundCreditsUseCase: () => ({ execute: mockRefundCreditsExecute }),
}));

const createStep = (): PipelineStep => ({
  waitForEvent: vi.fn(async () => ({ data: {} })) as unknown as PipelineStep["waitForEvent"],
  sleep: (async () => undefined) as unknown as PipelineStep["sleep"],
  run: vi.fn(
    async (_name: string, fn: () => unknown) => await fn(),
  ) as unknown as PipelineStep["run"],
});

// 50 cortes de 60s sobre um vídeo de 60s (sobreposição é permitida, D4):
// preço manual = 50 créditos; preço automático = 1 crédito.
const FIFTY_CUTS: ManualCutDTO[] = Array.from({ length: 50 }, (_, i) => ({
  title: `Corte ${i + 1}`,
  startTime: 0,
  endTime: 60,
}));

describe("processVideoHandler — coerência cobrança × modo efetivamente processado", () => {
  beforeEach(() => {
    vi.clearAllMocks();

    mockUploadedFileFindUniqueOrThrow.mockResolvedValue({
      id: "file-1",
      userId: "user-1",
      s3Key: "uploads/file-1/video.mp4",
      durationSeconds: 60,
      sourceType: "UPLOAD",
      status: "queued",
      displayName: "podcast.mp4",
      sliceStartTime: 0,
      sliceEndTime: 0,
      manualCutsJson: null,
      subtitlePreset: "HORMOZI",
      genre: null,
      aspectRatio: null,
      autoZoom: null,
      clipModel: null,
      user: { id: "user-1", plan: "STARTER" },
    });
    mockUploadedFileFindUnique.mockResolvedValue({
      userId: "user-1",
      creditsCost: 0,
      status: "queued",
    });
    mockUserFindUnique.mockResolvedValue({ reservedCredits: 0 });
    mockHoldCreditsExecute.mockResolvedValue({ success: true, heldCredits: 1 });
    mockConsumeCreditsExecute.mockResolvedValue({ success: true });
    mockUploadedFileUpdate.mockResolvedValue({});
    mockClipCreateMany.mockResolvedValue({ count: 0 });
    mockBackendFetch((async () =>
      new Response(JSON.stringify({ success: true, file_id: "x", clips: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })) as any);
  });

  it.each([
    ["omitido", undefined],
    ["'auto'", "auto" as const],
  ])(
    "rejeita cortes manuais com mode %s antes de reservar crédito e antes de chamar o GPU",
    async (_label, mode) => {
      const result = await processVideoHandler({
        event: {
          data: {
            uploadedFileId: "file-1",
            userId: "user-1",
            preset: "HORMOZI",
            mode,
            manualCuts: FIFTY_CUTS,
          },
        },
        step: createStep(),
      });

      expect(result.success).toBe(false);
      expect(mockHoldCreditsExecute).not.toHaveBeenCalled();
      expect(backendCallsTo(vi.mocked(undiciFetch), "process_video")).toHaveLength(0);
    },
  );

  it("guard verde: mode='manual' + cortes reserva pelo preço manual e envia mode='manual'", async () => {
    await processVideoHandler({
      event: {
        data: {
          uploadedFileId: "file-1",
          userId: "user-1",
          preset: "HORMOZI",
          mode: "manual",
          manualCuts: FIFTY_CUTS,
        },
      },
      step: createStep(),
    });

    expect(mockHoldCreditsExecute).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 50 }),
    );
    const body = JSON.parse(
      (backendCallsTo(vi.mocked(undiciFetch), "process_video")[0]![1] as { body: string }).body,
    );
    expect(body.mode).toBe("manual");
    expect(body.manual_cuts).toHaveLength(50);
  });

  it("guard verde: modo auto sem cortes continua reservando pelo preço de duração", async () => {
    await processVideoHandler({
      event: {
        data: {
          uploadedFileId: "file-1",
          userId: "user-1",
          preset: "HORMOZI",
          mode: "auto",
        },
      },
      step: createStep(),
    });

    expect(mockHoldCreditsExecute).toHaveBeenCalledWith(
      expect.objectContaining({ amount: undefined }),
    );
    const body = JSON.parse(
      (backendCallsTo(vi.mocked(undiciFetch), "process_video")[0]![1] as { body: string }).body,
    );
    expect(body.mode).toBe("auto");
  });

  describe("duração efetiva no modo manual (limite do plano × soma dos cortes)", () => {
    const fiveHourVideo = () =>
      mockUploadedFileFindUniqueOrThrow.mockResolvedValue({
        id: "file-1",
        userId: "user-1",
        s3Key: "uploads/file-1/video.mp4",
        durationSeconds: 5 * 3600,
        sourceType: "UPLOAD",
        status: "queued",
        displayName: "podcast.mp4",
        sliceStartTime: 0,
        sliceEndTime: 0,
        manualCutsJson: null,
        subtitlePreset: "HORMOZI",
        genre: null,
        aspectRatio: null,
        autoZoom: null,
        clipModel: null,
        user: { id: "user-1", plan: "STARTER" },
      });

    it("vídeo de 5h + 1 corte de 40s no plano normal: passa no limite e reserva 1 crédito", async () => {
      fiveHourVideo();
      const result = await processVideoHandler({
        event: {
          data: {
            uploadedFileId: "file-1",
            userId: "user-1",
            preset: "HORMOZI",
            mode: "manual",
            manualCuts: [{ startTime: 100, endTime: 140 }],
          },
        },
        step: createStep(),
      });

      expect(result.success).toBe(true);
      expect(mockHoldCreditsExecute).toHaveBeenCalledWith(
        expect.objectContaining({ amount: 1, durationSeconds: 40 }),
      );
    });

    it("corte além do fim do vídeo: erro antes do hold, sem crédito reservado nem GPU", async () => {
      mockUploadedFileFindUniqueOrThrow.mockResolvedValue({
        id: "file-1",
        userId: "user-1",
        s3Key: "k",
        durationSeconds: 120,
        sourceType: "UPLOAD",
        status: "queued",
        displayName: "p.mp4",
        sliceStartTime: 0,
        sliceEndTime: 0,
        user: { id: "user-1", plan: "STARTER" },
      });
      const result = await processVideoHandler({
        event: {
          data: {
            uploadedFileId: "file-1",
            userId: "user-1",
            mode: "manual",
            manualCuts: [{ startTime: 100, endTime: 130 }],
          },
        },
        step: createStep(),
      });

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/al[eé]m|dura[cç][aã]o do v[ií]deo/i);
      expect(mockHoldCreditsExecute).not.toHaveBeenCalled();
      expect(backendCallsTo(vi.mocked(undiciFetch), "process_video")).toHaveLength(0);
    });

    it("regressão: automático continua recusando vídeo de 5h acima do plano", async () => {
      fiveHourVideo();
      const result = await processVideoHandler({
        event: {
          data: { uploadedFileId: "file-1", userId: "user-1", mode: "auto" },
        },
        step: createStep(),
      });

      expect(result.success).toBe(false);
      expect(mockHoldCreditsExecute).not.toHaveBeenCalled();
    });
  });
});
