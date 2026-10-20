import type { ConfirmVideoUploadActionInput } from "~/domain/schemas/confirm-video-upload.schema";
import {
  UploadError,
  describeUploadError,
  type PutFileWithProgressInput,
} from "./put-with-progress";

export type UploadStep = "prepare" | "upload" | "confirm";

export class UploadStepError extends Error {
  constructor(
    public readonly step: UploadStep,
    message: string,
    public readonly cancelled = false,
  ) {
    super(message);
    this.name = "UploadStepError";
  }
}

/** Opções do projeto, iguais às do YouTube. Nunca inclui duração: quem mede é o servidor. */
export type UploadProjectOptions = Omit<ConfirmVideoUploadActionInput, "uploadedFileId">;

export interface UploadVideoProjectDeps {
  generateUploadUrl: (input: {
    filename: string;
    contentType: string;
    fileSizeBytes: number;
    thumbnailUrl?: string;
  }) => Promise<{ success: boolean; signedUrl: string; uploadedFileId: string; error?: string }>;
  putFile: (input: PutFileWithProgressInput) => Promise<void>;
  confirmVideoUpload: (
    input: ConfirmVideoUploadActionInput,
  ) => Promise<{ success: boolean; uploadedFileId?: string; error?: string }>;
}

export interface UploadVideoProjectInput {
  file: File;
  contentType: string;
  thumbnailUrl?: string;
  options: UploadProjectOptions;
  onProgress?: (percent: number) => void;
  signal?: AbortSignal;
  deps: UploadVideoProjectDeps;
}

const PREPARE_FALLBACK = "Não foi possível preparar o envio. Tente de novo.";
const CONFIRM_FALLBACK = "O arquivo foi enviado, mas não conseguimos criar o projeto. Tente de novo.";

/**
 * Upload direto em 3 etapas: URL pré-assinada → PUT no storage → confirmação
 * (o servidor confere o objeto e enfileira o processamento). Devolve o id
 * do projeto. Cada falha vira `UploadStepError` com mensagem para o usuário.
 */
export async function uploadVideoProject({
  file,
  contentType,
  thumbnailUrl,
  options,
  onProgress,
  signal,
  deps,
}: UploadVideoProjectInput): Promise<string> {
  let prepared: Awaited<ReturnType<UploadVideoProjectDeps["generateUploadUrl"]>>;
  try {
    prepared = await deps.generateUploadUrl({
      filename: file.name,
      contentType,
      fileSizeBytes: file.size,
      ...(thumbnailUrl ? { thumbnailUrl } : {}),
    });
  } catch {
    throw new UploadStepError("prepare", PREPARE_FALLBACK);
  }
  if (!prepared.success || !prepared.signedUrl || !prepared.uploadedFileId) {
    throw new UploadStepError("prepare", prepared.error || PREPARE_FALLBACK);
  }

  try {
    await deps.putFile({ url: prepared.signedUrl, file, contentType, onProgress, signal });
  } catch (error) {
    const cancelled = error instanceof UploadError && error.kind === "aborted";
    throw new UploadStepError("upload", describeUploadError(error), cancelled);
  }

  let confirmed: Awaited<ReturnType<UploadVideoProjectDeps["confirmVideoUpload"]>>;
  try {
    confirmed = await deps.confirmVideoUpload({ uploadedFileId: prepared.uploadedFileId, ...options });
  } catch {
    throw new UploadStepError("confirm", CONFIRM_FALLBACK);
  }
  if (!confirmed.success) {
    throw new UploadStepError("confirm", confirmed.error || CONFIRM_FALLBACK);
  }
  return prepared.uploadedFileId;
}
