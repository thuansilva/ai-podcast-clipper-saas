import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { processVideoHandler, type PipelineStep } from "~/inngest/functions";
import { env } from "~/env";
import { Prisma } from "@prisma/client";
import { calculateManualCutsCredits } from "~/domain/services/credit-pricing.service";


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
vi.mock("undici", () => {
  return {
    Agent: vi.fn(),
    fetch: vi.fn(),
  };
});

// Mock env
vi.mock("~/env", () => ({
  env: {
    PROCESS_VIDEO_ENDPOINT: "https://modal.run/process-video",
    AUTH_TOKEN: "mock-token",
    S3_BUCKET_NAME: "mock-bucket",
  },
}));

// Mock DB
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

// Mock Use Cases
const mockHoldCreditsExecute = vi.fn();
const mockConsumeCreditsExecute = vi.fn();
const mockRefundCreditsExecute = vi.fn();

vi.mock("~/infrastructure/factories/use-case-factories", () => ({
  makeHoldCreditsUseCase: () => ({
    execute: mockHoldCreditsExecute,
  }),
  makeConsumeCreditsUseCase: () => ({
    execute: mockConsumeCreditsExecute,
  }),
  makeRefundCreditsUseCase: () => ({
    execute: mockRefundCreditsExecute,
  }),
}));

describe("Inngest Manual Cuts Pipeline (Unit)", () => {
  const createMockStep = (): PipelineStep => ({
    waitForEvent: vi.fn(async () => ({ data: {} })) as unknown as PipelineStep["waitForEvent"],
    sleep: (async () => undefined) as unknown as PipelineStep["sleep"],
    run: vi.fn(
      async (_name: string, fn: () => unknown) => await fn(),
    ) as unknown as PipelineStep["run"],
  });

  beforeEach(() => {
    vi.clearAllMocks();

    mockUploadedFileFindUniqueOrThrow.mockResolvedValue({
      id: "file-123",
      userId: "user-456",
      s3Key: "uploads/file-123/video.mp4",
      durationSeconds: 600, // 10 minutos (custaria 10 créditos no modo auto)
      sourceType: "UPLOAD",
      status: "queued",
      displayName: "podcast.mp4",
      user: {
        id: "user-456",
        plan: "STARTER",
      },
    });

    mockHoldCreditsExecute.mockResolvedValue({
      success: true,
      heldCredits: 3,
    });

    mockConsumeCreditsExecute.mockResolvedValue({
      success: true,
    });

    mockUploadedFileUpdate.mockResolvedValue({});
    mockClipCreateMany.mockResolvedValue({ count: 2 });

    // Note: undici.fetch espera uma Response específica, mas retornamos Response nativa do Node.
    // Os tipos são incompatíveis apenas em detalhes internos de implementação (Headers.keys())
    // mas funcionam identicamente em runtime — seguro usar `as any` aqui.
    mockBackendFetch(
      (async (url: RequestInfo) => {
        if (url.toString() === env.PROCESS_VIDEO_ENDPOINT) {
          return new Response(
            JSON.stringify({
              success: true,
              file_id: "uploads/file-123/video.mp4",
              clips: [
                {
                  title: "Destaque 1",
                  s3_key: "uploads/file-123/clip1.mp4",
                  start: 10,
                  end: 40,
                  duration: 30,
                },
                {
                  title: "Destaque 2",
                  s3_key: "uploads/file-123/clip2.mp4",
                  start: 100,
                  end: 170,
                  duration: 70,
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response("Not Found", { status: 404 });
      }) as any
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("deve reservar créditos proporcionais aos cortes manuais e despachar payload formatado para o Modal", async () => {
    const mockStep = createMockStep();
    const manualCuts = [
      { title: "Momento 1", startTime: 10, endTime: 40 }, // 30s -> 1 crédito
      { title: "Momento 2", startTime: 100, endTime: 170 }, // 70s -> 2 créditos (total 3 créditos)
    ];

    const result = await processVideoHandler({
      event: {
        data: {
          uploadedFileId: "file-123",
          userId: "user-456",
          preset: "HORMOZI",
          mode: "manual",
          manualCuts,
        },
      },
      step: mockStep,
    });

    expect(result.success).toBe(true);

    // 1. Verifica reserva de créditos com valor proporcional aos cortes manuais (3 créditos em vez de 10)
    expect(mockHoldCreditsExecute).toHaveBeenCalledTimes(1);
    expect(mockHoldCreditsExecute).toHaveBeenCalledWith({
      userId: "user-456",
      durationSeconds: 100, // soma dos cortes (30s + 70s), não o vídeo inteiro
      fileId: "file-123",
      amount: 3,
    });

    // 2. Verifica payload despachado para o Modal GPU
    const fetchSpy = vi.mocked(undiciFetch);
    expect(backendCallsTo(vi.mocked(fetchSpy), "process_video")).toHaveLength(1);
    const [calledUrl, requestInit] = backendCallsTo(fetchSpy, "process_video")[0]!;
    expect(calledUrl).toBe(env.PROCESS_VIDEO_ENDPOINT);

    const parsedBody = JSON.parse(requestInit?.body as string);
    expect(parsedBody).toEqual({
      // job_id determinístico (jobs assíncronos, spec 2026-10-17); sem
      // runId no teste, o handler usa "local-run".
      job_id: "proc_file-123_local-run",
      s3_key: "uploads/file-123/video.mp4",
      preset: "HORMOZI",
      genre: "outros",
      aspect_ratio: "9:16",
      auto_zoom: true,
      mode: "manual",
      manual_cuts: [
        { title: "Momento 1", start: 10, end: 40 },
        { title: "Momento 2", start: 100, end: 170 },
      ],
    });

    // 3. Verifica consumo dos créditos proporcionais
    expect(mockConsumeCreditsExecute).toHaveBeenCalledTimes(1);
    expect(mockConsumeCreditsExecute).toHaveBeenCalledWith({
      userId: "user-456",
      amount: 3,
      heldAmount: 3,
      fileId: "file-123",
    });

    // 4. Verifica persistência dos clipes e finalização
    expect(mockClipCreateMany).toHaveBeenCalledTimes(1);
    expect(mockUploadedFileUpdate).toHaveBeenCalledWith({
      where: { id: "file-123" },
      data: { status: "processed" },
    });
  });

  it("deve persistir transcriptWords do Modal quando o clip traz palavras e Prisma.JsonNull quando não traz", async () => {
    const words: Array<{ word: string; start: number; end: number }> = [
      { word: "Olá", start: 10, end: 10.4 },
    ];
    mockBackendFetchOnce(
      (async () =>
        new Response(
          JSON.stringify({
            success: true,
            file_id: "uploads/file-123/video.mp4",
            clips: [
              {
                title: "Com palavras",
                s3_key: "uploads/file-123/clip1.mp4",
                start: 10,
                end: 40,
                duration: 30,
                words,
              },
              {
                title: "Sem palavras",
                s3_key: "uploads/file-123/clip2.mp4",
                start: 100,
                end: 170,
                duration: 70,
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        )) as any,
    );

    const result = await processVideoHandler({
      event: {
        data: {
          uploadedFileId: "file-123",
          userId: "user-456",
          preset: "HORMOZI",
          mode: "manual",
          manualCuts: [{ title: "Momento 1", startTime: 10, endTime: 40 }],
        },
      },
      step: createMockStep(),
    });

    expect(result.success).toBe(true);
    expect(mockClipCreateMany).toHaveBeenCalledTimes(1);
    const payload = mockClipCreateMany.mock.calls[0]![0] as {
      data: Array<Record<string, unknown>>;
    };
    expect(payload.data[0]!.transcriptWords).toEqual(words);
    expect(payload.data[1]!.transcriptWords).toBe(Prisma.JsonNull);
  });

  it("deve usar modo auto e não passar amount quando mode for auto ou omitido", async () => {
    const mockStep = createMockStep();

    mockHoldCreditsExecute.mockResolvedValue({
      success: true,
      heldCredits: 10, // 600s -> 10 créditos
    });

    const result = await processVideoHandler({
      event: {
        data: {
          uploadedFileId: "file-123",
          userId: "user-456",
        },
      },
      step: mockStep,
    });

    expect(result.success).toBe(true);

    // HoldCredits chamado sem amount (ou amount undefined), delegando para durationSeconds
    expect(mockHoldCreditsExecute).toHaveBeenCalledWith({
      userId: "user-456",
      durationSeconds: 600,
      fileId: "file-123",
      amount: undefined,
    });

    const fetchSpy = vi.mocked(undiciFetch);
    const [, requestInit] = backendCallsTo(fetchSpy, "process_video")[0]!;
    const parsedBody = JSON.parse(requestInit?.body as string);

    expect(parsedBody.mode).toBe("auto");
    expect(parsedBody.manual_cuts).toBeUndefined();
  });

  it("deve falhar explicitamente (nunca fazer fallback silencioso) quando mode for manual e a lista de cortes estiver vazia (RN-PIPE-MANUAL-02 / D5)", async () => {
    const mockStep = createMockStep();

    const result = await processVideoHandler({
      event: {
        data: {
          uploadedFileId: "file-123",
          userId: "user-456",
          mode: "manual",
          manualCuts: [],
        },
      },
      step: mockStep,
    });

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/corte manual/i);

    // D5: o crédito nunca deve ser reservado (nem no preço manual, nem caindo
    // silenciosamente para o cálculo automático) quando mode="manual" vem sem cortes.
    expect(mockHoldCreditsExecute).not.toHaveBeenCalled();

    // Nenhuma chamada ao Modal GPU deve ocorrer — a requisição é rejeitada antes disso.
    expect(backendCallsTo(vi.mocked(undiciFetch), "process_video")).toHaveLength(0);

    expect(mockUploadedFileUpdate).toHaveBeenCalledWith({
      where: { id: "file-123" },
      data: expect.objectContaining({ status: "failed" }),
    });
  });

  it("deve abortar e marcar como failed quando a duração exceder o limite do plano STARTER (> 2h)", async () => {
    const mockStep = createMockStep();

    mockUploadedFileFindUniqueOrThrow.mockResolvedValue({
      id: "file-long",
      userId: "user-456",
      s3Key: "uploads/file-long/video.mp4",
      durationSeconds: 7500, // > 7200s (2h)
      sourceType: "UPLOAD",
      status: "queued",
      displayName: "long_podcast.mp4",
      user: {
        id: "user-456",
        plan: "STARTER",
      },
    });

    const result = await processVideoHandler({
      event: {
        data: {
          uploadedFileId: "file-long",
          userId: "user-456",
          mode: "auto",
        },
      },
      step: mockStep,
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain("excede o limite de 2h");
    expect(mockHoldCreditsExecute).not.toHaveBeenCalled();
    expect(mockUploadedFileUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "file-long" },
        data: expect.objectContaining({
          status: "failed",
        }),
      })
    );
  });

  it("deve enviar parâmetros customizados de dynamic options para o Modal GPU incluindo preset NONE", async () => {
    const mockStep = createMockStep();

    mockUploadedFileFindUniqueOrThrow.mockResolvedValue({
      id: "file-custom-opts",
      userId: "user-456",
      s3Key: "uploads/file-custom-opts/video.mp4",
      durationSeconds: 120,
      sourceType: "UPLOAD",
      status: "queued",
      displayName: "custom_podcast.mp4",
      subtitlePreset: "NONE",
      genre: "humor",
      targetDuration: "less_than_30s",
      layout: "split",
      aspectRatio: "1:1",
      autoZoom: false,
      user: {
        id: "user-456",
        plan: "STARTER",
      },
    });

    mockHoldCreditsExecute.mockResolvedValue({
      success: true,
      heldCredits: 2,
    });

    const result = await processVideoHandler({
      event: {
        data: {
          uploadedFileId: "file-custom-opts",
          userId: "user-456",
        },
      },
      step: mockStep,
    });

    expect(result.success).toBe(true);

    const fetchSpy = vi.mocked(undiciFetch);
    const [, requestInit] = backendCallsTo(fetchSpy, "process_video")[0]!;
    const parsedBody = JSON.parse(requestInit?.body as string);

    expect(parsedBody).toEqual({
      job_id: "proc_file-custom-opts_local-run",
      s3_key: "uploads/file-custom-opts/video.mp4",
      preset: "NONE",
      genre: "humor",
      aspect_ratio: "1:1",
      auto_zoom: false,
      mode: "auto",
    });
  });

  it("cobrança e payload devem ser coerentes: créditos reservados pelo preço de cortes manuais exigem mode='manual' no Modal (Fase 1 — TDD red)", async () => {
    const mockStep = createMockStep();
    const manualCuts = [
      { title: "Momento 1", startTime: 10, endTime: 40 }, // 30s -> 1 crédito
      { title: "Momento 2", startTime: 100, endTime: 170 }, // 70s -> 2 créditos
    ];

    // clipModel é a opção de LAYOUT do vídeo ("auto" | "face_focus"), não o modo de processamento.
    mockUploadedFileFindUniqueOrThrow.mockResolvedValue({
      id: "file-123",
      userId: "user-456",
      s3Key: "uploads/file-123/video.mp4",
      durationSeconds: 600,
      sourceType: "UPLOAD",
      status: "queued",
      displayName: "podcast.mp4",
      clipModel: "auto",
      user: { id: "user-456", plan: "STARTER" },
    });

    const result = await processVideoHandler({
      event: {
        data: {
          uploadedFileId: "file-123",
          userId: "user-456",
          preset: "HORMOZI",
          mode: "manual",
          manualCuts,
        },
      },
      step: mockStep,
    });

    expect(result.success).toBe(true);

    // Cobrança: reserva no preço manual (3 créditos).
    expect(mockHoldCreditsExecute).toHaveBeenCalledWith({
      userId: "user-456",
      durationSeconds: 100, // soma dos cortes (30s + 70s), não o vídeo inteiro
      fileId: "file-123",
      amount: calculateManualCutsCredits(manualCuts),
    });

    // Processamento: o Modal precisa receber o modo que foi cobrado.
    const [, requestInit] = backendCallsTo(vi.mocked(undiciFetch), "process_video")[0]!;
    const parsedBody = JSON.parse(requestInit?.body as string);
    expect(parsedBody.mode).toBe("manual");
    expect(parsedBody.manual_cuts).toHaveLength(2);
  });
});
