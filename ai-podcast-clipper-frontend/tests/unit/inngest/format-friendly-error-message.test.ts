import { describe, it, expect, vi } from "vitest";

vi.mock("~/server/db", () => ({ db: {} }));
vi.mock("~/infrastructure/factories/use-case-factories", () => ({}));

import { formatFriendlyErrorMessage } from "~/inngest/functions";
import { USER_BUSY_MESSAGE } from "~/inngest/backend-jobs";

const PROCESSING_5XX = "Ocorreu um erro interno ao processar o vídeo. Tente novamente em alguns minutos.";
const DOWNLOAD_5XX = "Não foi possível baixar o vídeo do YouTube agora. Tente novamente em alguns minutos.";

describe("formatFriendlyErrorMessage — M2 (Adendo 1): 5xx nunca mostra detalhe técnico", () => {
  it.each([
    ["Modal GPU processing failed with status 500: Traceback (most recent call last): File \"/app/core/x.py\"", PROCESSING_5XX],
    ["Modal GPU processing failed with status 503: upstream connect error", PROCESSING_5XX],
    ["Modal GPU processing failed with status 500: Erro interno no processamento (ref: proc_a_b)", PROCESSING_5XX],
    ["YouTube download failed with HTTP 500: ERROR: [youtube] Sign in to confirm you're not a bot", DOWNLOAD_5XX],
    ["YouTube download failed with HTTP 502: Bad Gateway", DOWNLOAD_5XX],
  ])("%s", (raw, expected) => {
    expect(formatFriendlyErrorMessage(raw)).toBe(expected);
  });

  it.each([
    "YouTube download failed with HTTP 404: Video unavailable",
    "YouTube download failed with HTTP 400: Invalid YouTube host",
    "YouTube download failed with HTTP 403: Private video",
    "Modal GPU processing failed with status 422: Manual cut ends after the video duration",
    "Modal GPU processing failed: processamento não concluído no tempo limite",
    "Insufficient credits to process this video",
    USER_BUSY_MESSAGE,
  ])("4xx conhecidos e mensagens de domínio continuam iguais: %s", (raw) => {
    expect(formatFriendlyErrorMessage(raw)).toBe(raw);
  });

  it("não confunde número qualquer com status 5xx", () => {
    const raw = "Vídeo excede 500 minutos";
    expect(formatFriendlyErrorMessage(raw)).toBe(raw);
  });
});
