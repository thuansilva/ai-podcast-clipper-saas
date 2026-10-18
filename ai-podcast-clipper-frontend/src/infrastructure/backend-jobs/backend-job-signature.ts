import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Assinatura do callback de conclusão de jobs do backend
 * (`POST /api/webhooks/backend-jobs`, header `X-Backend-Signature`).
 *
 * Formato: `t=<unix_segundos>,v1=<hex>`, com
 * `hex = HMAC_SHA256(BACKEND_WEBHOOK_SECRET, "<t>.<corpo bruto>")` sobre os
 * bytes exatos do corpo. Mesmo contrato do backend Python (ver
 * docs/historico/superpowers/specs/2026-10-17-backend-jobs-assincronos-webhook-spec.md).
 */
export const BACKEND_JOB_SIGNATURE_HEADER = "x-backend-signature";
export const BACKEND_JOB_SIGNATURE_TOLERANCE_SECONDS = 300;
/**
 * Teto do corpo do callback (o resultado traz transcrição por palavra).
 * 4 MB: abaixo do limite de ~4,5 MB de corpo das funções da Vercel.
 */
export const MAX_BACKEND_JOB_CALLBACK_BYTES = 4 * 1024 * 1024;

const HEX_SHA256 = /^[0-9a-f]{64}$/;

function computeHex(secret: string, rawBody: string, t: number): string {
  return createHmac("sha256", secret).update(`${t}.${rawBody}`, "utf8").digest("hex");
}

export function signBackendJobPayload(secret: string, rawBody: string, t: number): string {
  return `t=${t},v1=${computeHex(secret, rawBody, t)}`;
}

function parseHeader(header: string): { t: number; v1: string } | null {
  let t: number | null = null;
  let v1: string | null = null;
  for (const part of header.split(",")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (key === "t" && /^\d+$/.test(value)) t = Number(value);
    if (key === "v1") v1 = value.toLowerCase();
  }
  if (t === null || v1 === null || !HEX_SHA256.test(v1)) return null;
  return { t, v1 };
}

/**
 * `true` só se o header for bem formado, o `t` estiver dentro da janela
 * (passado ou futuro) e o HMAC bater (comparação em tempo constante).
 * Segredo ausente/vazio falha fechado.
 */
export function verifyBackendJobSignature({
  secret,
  rawBody,
  header,
  nowSeconds = Math.floor(Date.now() / 1000),
  toleranceSeconds = BACKEND_JOB_SIGNATURE_TOLERANCE_SECONDS,
}: {
  secret: string | undefined | null;
  rawBody: string;
  header: string | undefined | null;
  nowSeconds?: number;
  toleranceSeconds?: number;
}): boolean {
  if (!secret || !header) return false;
  const parsed = parseHeader(header);
  if (!parsed) return false;
  if (Math.abs(nowSeconds - parsed.t) > toleranceSeconds) return false;

  const expected = Buffer.from(computeHex(secret, rawBody, parsed.t), "hex");
  const received = Buffer.from(parsed.v1, "hex");
  if (expected.length !== received.length) return false;
  return timingSafeEqual(expected, received);
}
