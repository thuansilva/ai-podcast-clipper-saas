import { describe, it, expect } from "vitest";
import {
  backendJobCallbackSchema,
  BACKEND_JOB_ID_PATTERN,
} from "~/domain/schemas/backend-job-callback.schema";

const UUID = "3f2b8c1e-9a4d-4e6b-8f1a-2c3d4e5f6a7b";

const succeeded = {
  job_id: "proc_file123_run456",
  job_type: "process_video",
  status: "succeeded",
  result: { success: true, clips: [] },
  error: null,
};

const downloadSucceeded = {
  job_id: "dl_file123_run456",
  job_type: "download_youtube",
  status: "succeeded",
  result: { success: true, s3_key: `youtube/${UUID}/original.mp4`, title: "t", duration: 120.5 },
  error: null,
};

const failed = {
  job_id: "dl_file123_run456",
  job_type: "download_youtube",
  status: "failed",
  result: null,
  error: { status_code: 404, detail: "Video unavailable" },
};

describe("backendJobCallbackSchema", () => {
  it("aceita succeeded com result e error null", () => {
    expect(backendJobCallbackSchema.safeParse(succeeded).success).toBe(true);
  });

  it("aceita failed com error e result null", () => {
    expect(backendJobCallbackSchema.safeParse(failed).success).toBe(true);
  });

  it.each([
    ["succeeded sem result", { ...succeeded, result: null }],
    ["succeeded com error", { ...succeeded, error: { status_code: 500, detail: "x" } }],
    ["failed sem error", { ...failed, error: null }],
    ["failed com result", { ...failed, result: { s3_key: "k" } }],
    ["job_type desconhecido", { ...succeeded, job_type: "delete_everything" }],
    ["status desconhecido", { ...succeeded, status: "running" }],
    ["job_id curto", { ...succeeded, job_id: "abc" }],
    ["job_id com caractere proibido", { ...succeeded, job_id: "proc_../../etc" }],
    ["status_code não inteiro", { ...failed, error: { status_code: 4.5, detail: "x" } }],
    ["result que não é objeto", { ...succeeded, result: "texto" }],
    // B2 (Adendo 1): `result` validado por job_type antes de gravar.
    ["download sem s3_key", { ...downloadSucceeded, result: { duration: 10 } }],
    ["download com s3_key fora do padrão (clips/ de outro usuário)", { ...downloadSucceeded, result: { s3_key: `clips/${UUID}/clip_0.mp4`, duration: 10 } }],
    ["download com path traversal", { ...downloadSucceeded, result: { s3_key: `youtube/${UUID}/../../etc/passwd`, duration: 10 } }],
    ["download com \\n no fim do s3_key", { ...downloadSucceeded, result: { s3_key: `youtube/${UUID}/original.mp4\n`, duration: 10 } }],
    ["download com duration negativa", { ...downloadSucceeded, result: { s3_key: `youtube/${UUID}/original.mp4`, duration: -1 } }],
    ["download com duration não numérica", { ...downloadSucceeded, result: { s3_key: `youtube/${UUID}/original.mp4`, duration: "10" } }],
    ["processamento sem clips", { ...succeeded, result: { success: true } }],
    ["processamento com clips que não é lista", { ...succeeded, result: { clips: {} } }],
    ["processamento com clipe fora de clips/", { ...succeeded, result: { clips: [{ s3_key: `youtube/${UUID}/original.mp4` }] } }],
    ["processamento com clipe sem s3_key", { ...succeeded, result: { clips: [{ title: "x" }] } }],
    ["processamento com path traversal no clipe", { ...succeeded, result: { clips: [{ s3_key: `clips/${UUID}/../x.mp4` }] } }],
  ])("rejeita %s", (_label, payload) => {
    expect(backendJobCallbackSchema.safeParse(payload).success).toBe(false);
  });

  it.each([
    ["download youtube/<uuid>/original.mp4", downloadSucceeded],
    ["download com remapped_ranges extra", { ...downloadSucceeded, result: { ...downloadSucceeded.result, remapped_ranges: [] } }],
    ["clipe de YouTube clips/<uuid>/<nome>.mp4", { ...succeeded, result: { clips: [{ s3_key: `clips/${UUID}/clip_0.mp4`, title: "a" }] } }],
    ["clipe de upload clips/<userId>/<uuid>/<nome>.mp4", { ...succeeded, result: { clips: [{ s3_key: `clips/user_2abcXYZ/${UUID}/clip_1.mp4` }] } }],
    // Formato do backend desde 2026-10-20: clip_<n>_<run_id>, único por execução.
    ["clipe com id da execução clips/<userId>/<uuid>/clip_0_<run>.mp4", { ...succeeded, result: { clips: [{ s3_key: `clips/user_2abcXYZ/${UUID}/clip_0_3f9a1c2b7d4e.mp4` }] } }],
  ])("aceita result válido: %s", (_label, payload) => {
    expect(backendJobCallbackSchema.safeParse(payload).success).toBe(true);
  });

  it("padrão do job_id é o da spec", () => {
    expect(BACKEND_JOB_ID_PATTERN.source).toBe("^[A-Za-z0-9_-]{8,128}$");
  });

  describe("probe_video (upload direto)", () => {
    const probeSucceeded = {
      job_id: "probe_file123_run456",
      job_type: "probe_video",
      status: "succeeded",
      result: { duration: 125.4, has_video: true, has_audio: true, width: 1920, height: 1080, format_name: "mov,mp4" },
      error: null,
    };

    it("aceita resultado válido do probe", () => {
      expect(backendJobCallbackSchema.safeParse(probeSucceeded).success).toBe(true);
    });

    it("aceita falha conhecida do probe (arquivo que não é vídeo)", () => {
      const failedProbe = {
        ...probeSucceeded,
        status: "failed",
        result: null,
        error: { status_code: 422, detail: "O arquivo enviado não é um vídeo válido." },
      };
      expect(backendJobCallbackSchema.safeParse(failedProbe).success).toBe(true);
    });

    it.each([
      ["duração zero", { duration: 0 }],
      ["duração negativa", { duration: -5 }],
      ["duração ausente", { duration: undefined }],
      ["sem stream de vídeo", { has_video: false }],
      ["has_video ausente", { has_video: undefined }],
      ["largura não inteira", { width: 10.5 }],
    ])("recusa result inválido: %s", (_label, override) => {
      const payload = { ...probeSucceeded, result: { ...probeSucceeded.result, ...override } };
      expect(backendJobCallbackSchema.safeParse(payload).success).toBe(false);
    });
  });
});
