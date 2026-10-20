import { z } from "zod";

/** Mesmo regex de `job_id` do backend (`core/schemas.py`). */
export const BACKEND_JOB_ID_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;

export const BACKEND_JOB_TYPES = ["process_video", "download_youtube", "probe_video"] as const;

const jsonObject = z.record(z.string(), z.unknown());

// Mesmos formatos do backend (`core/schemas.py`, RNF-SEC-18/19) e de
// `core/s3_paths.py::compute_clip_output_s3_key`. Ancorados nos dois lados;
// sem `\n` no fim nem `..`.
const UUID = "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";
export const YOUTUBE_S3_KEY_PATTERN = new RegExp(`^youtube/${UUID}/original\\.mp4$`);
export const CLIP_S3_KEY_PATTERN = new RegExp(`^clips/(?:[A-Za-z0-9_-]+/)?${UUID}/[A-Za-z0-9_-]+\\.mp4$`);

/** `result` de `download_youtube` (formato de `DownloadYouTubeResponse`). */
const downloadResultSchema = z
  .object({
    s3_key: z.string().regex(YOUTUBE_S3_KEY_PATTERN),
    duration: z.number().finite().min(0),
  })
  .passthrough();

/** `result` de `process_video` (formato de `ProcessVideoResponse`). */
const processResultSchema = z
  .object({
    clips: z.array(z.object({ s3_key: z.string().regex(CLIP_S3_KEY_PATTERN) }).passthrough()),
  })
  .passthrough();

/**
 * `result` de `probe_video` (upload direto): medição do arquivo pelo backend
 * (ffprobe). É a duração que vai para a cobrança, então só aceita vídeo com
 * duração positiva e finita.
 */
const probeResultSchema = z
  .object({
    duration: z.number().finite().positive(),
    has_video: z.literal(true),
    has_audio: z.boolean(),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    format_name: z.string().max(200),
  })
  .passthrough();

const RESULT_SCHEMAS = {
  download_youtube: downloadResultSchema,
  process_video: processResultSchema,
  probe_video: probeResultSchema,
} as const;

/**
 * Corpo do callback `POST /api/webhooks/backend-jobs` (seção 4 da spec
 * 2026-10-17-backend-jobs-assincronos-webhook-spec.md). `succeeded` exige
 * `result` objeto e `error: null`; `failed` exige `error` e `result: null`.
 */
export const backendJobCallbackSchema = z
  .object({
    job_id: z.string().regex(BACKEND_JOB_ID_PATTERN),
    job_type: z.enum(BACKEND_JOB_TYPES),
    status: z.enum(["succeeded", "failed"]),
    result: jsonObject.nullable(),
    error: z
      .object({
        status_code: z.number().int().min(100).max(599),
        detail: z.string().max(10_000),
      })
      .nullable(),
  })
  .superRefine((payload, ctx) => {
    if (payload.status === "succeeded" && (payload.result === null || payload.error !== null)) {
      ctx.addIssue({ code: "custom", message: "succeeded exige result e error null" });
    }
    if (payload.status === "failed" && (payload.error === null || payload.result !== null)) {
      ctx.addIssue({ code: "custom", message: "failed exige error e result null" });
    }
    // B2 (Adendo 1): o resultado é validado por job_type ANTES de ser
    // gravado, para nunca persistir uma chave de storage fora dos formatos
    // gerados pelo sistema.
    if (payload.status === "succeeded" && payload.result !== null) {
      if (!RESULT_SCHEMAS[payload.job_type].safeParse(payload.result).success) {
        ctx.addIssue({ code: "custom", message: `result fora do contrato de ${payload.job_type}` });
      }
    }
  });

export type BackendJobCallback = z.infer<typeof backendJobCallbackSchema>;
