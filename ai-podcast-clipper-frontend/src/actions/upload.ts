"use server";

import { revalidatePath } from "next/cache";
import { makeAuthGateway } from "~/infrastructure/factories/auth-factory";
import { makeConfirmVideoUploadUseCase } from "~/infrastructure/factories/use-case-factories";
import { makeUploadUrlRateLimiter } from "~/infrastructure/factories/rate-limiter-factory";
import { DomainError } from "~/domain/errors/domain-error";
import { RateLimitExceededError } from "~/domain/errors/rate-limit-exceeded-error";
import { getProcessingOptions } from "~/application/services/processing-options.service";
import { assertProcessingOptionsAllowed } from "~/application/services/project-processing-options.validator";
import {
  confirmVideoUploadSchema,
  type ConfirmVideoUploadActionInput,
} from "~/domain/schemas/confirm-video-upload.schema";
import { logger } from "~/lib/observability/logger";

export type { ConfirmVideoUploadActionInput };

export interface ConfirmVideoUploadResult {
  success: boolean;
  uploadedFileId?: string;
  error?: string;
}

/**
 * Upload direto, passo 2: chamar depois que o PUT na URL de
 * `generateUploadUrl` (`~/actions/s3`) terminou. Confere o objeto no
 * storage, grava as opções do projeto e enfileira o processamento. Mesmas
 * opções e validações do `importYouTubeVideo`.
 */
export async function confirmVideoUpload(
  input: ConfirmVideoUploadActionInput,
): Promise<ConfirmVideoUploadResult> {
  const userId = await makeAuthGateway().getUserId();
  if (!userId) {
    return { success: false, error: "Unauthorized" };
  }

  const parsed = confirmVideoUploadSchema.safeParse(input);
  if (!parsed.success) {
    return { success: false, error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
  }

  try {
    if (!(await makeUploadUrlRateLimiter().consume(userId))) {
      throw new RateLimitExceededError(
        "Muitas tentativas seguidas. Espere um minuto e tente de novo.",
      );
    }

    assertProcessingOptionsAllowed(parsed.data, await getProcessingOptions());

    const result = await makeConfirmVideoUploadUseCase().execute({ userId, ...parsed.data });

    revalidatePath("/dashboard");
    return { success: true, uploadedFileId: result.uploadedFileId };
  } catch (error) {
    if (error instanceof DomainError) {
      return { success: false, error: error.message };
    }
    // Erro de infraestrutura (storage, banco, fila): detalhe só no log.
    logger.error("confirmVideoUpload failed", { userId, uploadedFileId: parsed.data.uploadedFileId, error });
    return { success: false, error: "Não foi possível confirmar o envio. Tente de novo." };
  }
}
