import { z } from "zod";
import { manualCutsArraySchema } from "./manual-cut.schema";
import { PROJECT_SUBTITLE_PRESETS } from "./projects-actions.schema";

/**
 * Campos das opções de um projeto novo, compartilhados pelas duas origens
 * (`importYouTubeVideoSchema` e `confirmVideoUploadSchema`), para as regras
 * de borda nunca divergirem entre YouTube e upload direto.
 *
 * Checagem de FORMA. A checagem de que `genre`/`clipModel`/`aspectRatio`
 * pertencem à lista vigente de `ProcessingOption` (carregada do banco em
 * runtime) é feita por `assertProcessingOptionsAllowed`
 * (`~/application/services/project-processing-options.validator`).
 */
export const projectProcessingOptionsShape = {
  // Allowlist (não só tamanho): o preset chega ao backend de processamento,
  // que já foi vulnerável a injeção de shell via esse campo.
  preset: z.enum(PROJECT_SUBTITLE_PRESETS).optional(),
  mode: z.enum(["auto", "manual"]).optional(),
  manualCuts: manualCutsArraySchema.optional(),
  sliceStartTime: z.number().nonnegative().optional(),
  sliceEndTime: z.number().nonnegative().optional(),
  genre: z.string().trim().min(1).max(50).optional(),
  clipModel: z.string().trim().min(1).max(50).optional(),
  aspectRatio: z.string().trim().min(1).max(20).optional(),
  autoZoom: z.boolean().optional(),
};
