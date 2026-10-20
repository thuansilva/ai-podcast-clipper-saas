import { NotFoundError } from "~/domain/errors/not-found-error";
import { UnauthorizedError } from "~/domain/errors/unauthorized-error";
import { NotAnUploadProjectError } from "~/domain/errors/not-an-upload-project-error";
import { UploadNotCompletedError } from "~/domain/errors/upload-not-completed-error";
import { UploadSizeMismatchError } from "~/domain/errors/upload-size-mismatch-error";
import type { IUploadedFileRepository } from "~/domain/ports/uploaded-file-repository";
import type { IStorageGateway } from "~/domain/ports/storage-gateway";
import type { IQueueGateway } from "~/domain/ports/queue-gateway";
import type {
  ConfirmVideoUploadInput,
  ConfirmVideoUploadOutput,
} from "~/application/dtos/video-dtos";

/**
 * Upload direto, passo 2 (depois do PUT do navegador na URL pré-assinada de
 * `GenerateUploadUrlUseCase`): confere que o objeto chegou de verdade ao
 * storage e com o tamanho declarado, grava as opções do projeto e enfileira
 * o processamento. A duração NÃO vem daqui nem do navegador: o pipeline mede
 * o arquivo no backend (`probe_video`) antes de cobrar.
 * Spec: docs/historico/superpowers/specs/2026-10-18-upload-direto-de-video-spec.md.
 */
export class ConfirmVideoUploadUseCase {
  constructor(
    private readonly uploadedFileRepository: IUploadedFileRepository,
    private readonly storageGateway: IStorageGateway,
    private readonly queueGateway: IQueueGateway,
  ) {}

  async execute(input: ConfirmVideoUploadInput): Promise<ConfirmVideoUploadOutput> {
    const file = await this.uploadedFileRepository.findById(input.uploadedFileId);
    if (!file) {
      throw new NotFoundError("Vídeo", input.uploadedFileId);
    }
    if (file.userId !== input.userId) {
      throw new UnauthorizedError("confirmar este envio");
    }
    if (file.sourceType !== "UPLOAD") {
      throw new NotAnUploadProjectError();
    }
    if (file.uploaded) {
      return { success: true, triggered: false, uploadedFileId: file.id };
    }

    const stored = await this.storageGateway.getObjectMetadata(file.s3Key);
    if (!stored) {
      throw new UploadNotCompletedError();
    }
    // Sem tamanho declarado (registro anterior a esta regra) não há com o
    // que comparar: recusa em vez de confiar no objeto.
    if (file.fileSizeBytes == null || stored.sizeBytes !== file.fileSizeBytes) {
      throw new UploadSizeMismatchError();
    }

    const hasManualCuts = Boolean(input.manualCuts && input.manualCuts.length > 0);

    await this.uploadedFileRepository.update(file.id, {
      subtitlePreset: input.preset,
      sliceStartTime: input.sliceStartTime ?? 0,
      sliceEndTime: input.sliceEndTime ?? 0,
      genre: input.genre,
      clipModel: input.clipModel,
      aspectRatio: input.aspectRatio,
      autoZoom: input.autoZoom,
      // Persistido (como no YouTube) para o retry reprocessar em modo manual
      // e o clipe ser rotulado "Corte Manual".
      ...(hasManualCuts ? { manualCutsJson: JSON.stringify(input.manualCuts) } : {}),
    });

    await this.queueGateway.sendProcessVideoEvent({
      uploadedFileId: file.id,
      userId: file.userId,
      preset: input.preset,
      mode: input.mode,
      manualCuts: input.manualCuts,
      // Duplo clique ou retry de rede da confirmação: o Inngest descarta o
      // 2º evento com o mesmo id, então o vídeo nunca é processado (e
      // cobrado) duas vezes.
      eventId: `confirm-upload-${file.id}`,
    });

    await this.uploadedFileRepository.update(file.id, { uploaded: true });

    return { success: true, triggered: true, uploadedFileId: file.id };
  }
}
