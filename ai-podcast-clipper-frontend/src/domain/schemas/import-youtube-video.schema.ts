import { z, type ZodType } from "zod";
import type { ImportYouTubeVideoInput } from "~/application/dtos/video-dtos";
import { projectProcessingOptionsShape } from "./project-processing-options.schema";

/**
 * Payload de `importYouTubeVideo` (`src/actions/youtube.ts`) sem `userId`,
 * que não vem do cliente — é resolvido na própria action via
 * `makeAuthGateway().getUserId()` depois de autenticar a sessão.
 */
export type ImportYouTubeVideoActionInput = Omit<
  ImportYouTubeVideoInput,
  "userId"
>;

/**
 * Checagem de FORMA na borda. Note o que esta checagem deliberadamente NÃO
 * faz, para não duplicar regra de negócio que já mora em outro lugar:
 *
 * - `url`: só garante que é uma string não vazia. O formato real (é
 *   realmente uma URL do YouTube? qual o video id?) já é validado pelo value
 *   object de domínio `YouTubeUrl` dentro de `ImportYouTubeVideoUseCase`
 *   (`YouTubeUrl.tryCreate`), que lança `InvalidYouTubeUrlError` — reaplicar
 *   um `z.string().url()` aqui rejeitaria incorretamente entradas sem
 *   protocolo (ex: "youtube.com/watch?v=...") que o value object aceita.
 * - Opções do projeto: mesmas regras do upload direto
 *   (`projectProcessingOptionsShape`).
 */
export const importYouTubeVideoSchema: ZodType<ImportYouTubeVideoActionInput> =
  z.object({
    url: z.string().trim().min(1, "URL do YouTube é obrigatória."),
    ...projectProcessingOptionsShape,
    thumbnailUrl: z.string().trim().max(2000).optional(),
  });
