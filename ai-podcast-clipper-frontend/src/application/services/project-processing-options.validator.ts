import { DomainError } from "~/domain/errors/domain-error";
import type { ProcessingOption } from "./processing-options.service";

/**
 * Confere `genre`/`aspectRatio`/`clipModel` contra a lista vigente de
 * `ProcessingOption` (carregada do banco por `getProcessingOptions`).
 * Compartilhado por `importYouTubeVideo` e `confirmVideoUpload`, para as
 * duas origens de projeto aceitarem exatamente os mesmos valores. Campo
 * ausente não é checado.
 */
export function assertProcessingOptionsAllowed(
  input: { genre?: string; aspectRatio?: string; clipModel?: string },
  options: Record<string, ProcessingOption[] | undefined>,
): void {
  const allowed = (type: string, value: string) =>
    options[type]?.some((option) => option.value === value) ?? false;

  if (input.genre && !allowed("GENRE", input.genre)) {
    throw new DomainError("Invalid genre");
  }
  if (input.aspectRatio && !allowed("ASPECT_RATIO", input.aspectRatio)) {
    throw new DomainError("Invalid aspect ratio");
  }
  if (input.clipModel && !allowed("CLIP_MODEL", input.clipModel)) {
    throw new DomainError("Invalid clip model");
  }
}
