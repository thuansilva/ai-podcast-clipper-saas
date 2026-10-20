import { z } from "zod";

/**
 * Este app só processa vídeo (a IA transcreve/corta/legenda vídeo — não faz
 * sentido aceitar outro tipo de mídia aqui). 2GB casa com o teto já
 * documentado em docs/operacao/aws-s3-lifecycle-rules.md para uploads/downloads
 * brutos.
 */
export const MAX_VIDEO_UPLOAD_SIZE_BYTES = 2 * 1024 * 1024 * 1024; // 2GB

export const ALLOWED_VIDEO_MIME_TYPES = [
  "video/mp4",
  "video/quicktime", // .mov
  "video/x-matroska", // .mkv
  "video/webm",
  "video/x-msvideo", // .avi
  "video/mpeg",
] as const;

/**
 * Miniatura do upload direto: gerada no navegador (`generateVideoThumbnail`,
 * reduzida a no máx. 480 px de largura) e guardada como data URL, porque o
 * prefixo `uploads/` do storage expira em 1 dia. Só raster (JPEG/PNG/WebP;
 * nunca SVG, que pode carregar script) e nunca URL externa. ~200 KB de texto
 * cobre com folga uma JPEG de 480 px e fica bem abaixo do limite de corpo
 * das server actions (1 MB).
 */
export const MAX_THUMBNAIL_DATA_URL_LENGTH = 200_000;
const THUMBNAIL_DATA_URL_PATTERN = /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/;

export const generateUploadUrlSchema = z.object({
  filename: z.string().trim().min(1).max(255),
  contentType: z.enum(ALLOWED_VIDEO_MIME_TYPES, {
    errorMap: () => ({
      message: `Tipo de arquivo não suportado. Envie apenas vídeo (${ALLOWED_VIDEO_MIME_TYPES.join(", ")}).`,
    }),
  }),
  fileSizeBytes: z
    .number()
    .int()
    .positive("O arquivo está vazio.")
    .max(
      MAX_VIDEO_UPLOAD_SIZE_BYTES,
      `Arquivo maior que o limite de ${MAX_VIDEO_UPLOAD_SIZE_BYTES / (1024 * 1024 * 1024)}GB.`
    ),
  thumbnailUrl: z
    .string()
    .max(MAX_THUMBNAIL_DATA_URL_LENGTH, "Miniatura grande demais.")
    .regex(THUMBNAIL_DATA_URL_PATTERN, "Miniatura inválida.")
    .optional(),
});
