import {
  ALLOWED_VIDEO_MIME_TYPES,
  MAX_THUMBNAIL_DATA_URL_LENGTH,
  MAX_VIDEO_UPLOAD_SIZE_BYTES,
} from "~/domain/schemas/generate-upload-url.schema";

type AllowedVideoMimeType = (typeof ALLOWED_VIDEO_MIME_TYPES)[number];

/**
 * Alguns navegadores não informam `file.type` para .mkv/.avi; nesse caso a
 * extensão decide. O servidor valida o tipo de novo (schema do
 * `generateUploadUrl`) e o backend confere o conteúdo real (`probe_video`).
 */
const EXTENSION_TO_MIME: Record<string, AllowedVideoMimeType> = {
  mp4: "video/mp4",
  m4v: "video/mp4",
  mov: "video/quicktime",
  mkv: "video/x-matroska",
  webm: "video/webm",
  avi: "video/x-msvideo",
  mpeg: "video/mpeg",
  mpg: "video/mpeg",
};

export const VIDEO_FILE_ACCEPT = [
  ...ALLOWED_VIDEO_MIME_TYPES,
  ...Object.keys(EXTENSION_TO_MIME).map((ext) => `.${ext}`),
].join(",");

export const ALLOWED_VIDEO_FORMATS_LABEL = "MP4, MOV, MKV, WebM, AVI ou MPEG";

const MAX_SIZE_GB = MAX_VIDEO_UPLOAD_SIZE_BYTES / (1024 * 1024 * 1024);

function isAllowedMime(type: string): type is AllowedVideoMimeType {
  return (ALLOWED_VIDEO_MIME_TYPES as readonly string[]).includes(type);
}

export function resolveVideoContentType(file: File): AllowedVideoMimeType | null {
  if (isAllowedMime(file.type)) return file.type;
  const ext = file.name.includes(".") ? file.name.split(".").pop()!.toLowerCase() : "";
  return EXTENSION_TO_MIME[ext] ?? null;
}

/** `null` quando o arquivo pode ser enviado; senão, a mensagem de erro. */
export function validateVideoFile(file: File): string | null {
  if (!resolveVideoContentType(file)) {
    return `Tipo de arquivo não suportado. Envie um vídeo ${ALLOWED_VIDEO_FORMATS_LABEL}.`;
  }
  if (file.size <= 0) return "O arquivo está vazio.";
  if (file.size > MAX_VIDEO_UPLOAD_SIZE_BYTES) {
    return `O arquivo passa do limite de ${MAX_SIZE_GB} GB.`;
  }
  return null;
}

export const THUMBNAIL_MAX_WIDTH = 480;

export function thumbnailSize(
  videoWidth: number,
  videoHeight: number,
  maxWidth = THUMBNAIL_MAX_WIDTH,
): { width: number; height: number } {
  if (videoWidth <= maxWidth) return { width: videoWidth, height: videoHeight };
  return { width: maxWidth, height: Math.round((videoHeight * maxWidth) / videoWidth) };
}

const THUMBNAIL_QUALITIES = [0.7, 0.5, 0.3];

/**
 * Tenta qualidades decrescentes até o data URL caber no teto do schema.
 * A miniatura fica no banco (data URL) porque `uploads/` expira em 1 dia.
 */
export function fitThumbnailDataUrl(
  encode: (quality: number) => string,
  maxLength = MAX_THUMBNAIL_DATA_URL_LENGTH,
): string | null {
  for (const quality of THUMBNAIL_QUALITIES) {
    const dataUrl = encode(quality);
    if (!dataUrl.startsWith("data:image/jpeg;base64,")) return null;
    if (dataUrl.length <= maxLength) return dataUrl;
  }
  return null;
}
