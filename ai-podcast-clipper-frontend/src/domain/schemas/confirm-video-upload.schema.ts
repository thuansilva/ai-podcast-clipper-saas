import { z, type ZodType } from "zod";
import type { ConfirmVideoUploadInput } from "~/application/dtos/video-dtos";
import { projectProcessingOptionsShape } from "./project-processing-options.schema";

/** Payload de `confirmVideoUpload` (`src/actions/upload.ts`) sem `userId` (vem da sessão). */
export type ConfirmVideoUploadActionInput = Omit<ConfirmVideoUploadInput, "userId">;

/**
 * Confirmação do upload direto, depois do PUT no storage. `.strict()`: o
 * navegador não manda duração, tamanho nem chave de storage — esses valores
 * vêm do servidor (HEAD do objeto e `probe_video` no backend), nunca do
 * cliente, porque a cobrança depende deles.
 */
export const confirmVideoUploadSchema: ZodType<ConfirmVideoUploadActionInput> = z
  .object({
    uploadedFileId: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,64}$/, "Identificador do envio inválido."),
    ...projectProcessingOptionsShape,
  })
  .strict();
