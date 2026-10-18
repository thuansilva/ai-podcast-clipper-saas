/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";
import {
  signBackendJobPayload,
  verifyBackendJobSignature,
  BACKEND_JOB_SIGNATURE_TOLERANCE_SECONDS,
} from "~/infrastructure/backend-jobs/backend-job-signature";

// Vetor calculado fora do código de produção (Python hmac/hashlib):
// HMAC_SHA256(SECRET, f"{T}.{BODY}").hexdigest()
const SECRET = "test-backend-webhook-secret-0123456789abcdef";
const T = 1760680000;
const BODY =
  '{"job_id":"proc_file123_run456","job_type":"process_video","status":"succeeded","result":{"success":true,"clips":[]},"error":null}';
const EXPECTED_HEX =
  "5a5203e245b35bc0fb9844d6301d746e99770d20fbaa3b86b5f4a3443d617010";

describe("backend job signature (X-Backend-Signature)", () => {
  it("assina no formato t=<unix>,v1=<hex> com o vetor conhecido", () => {
    expect(signBackendJobPayload(SECRET, BODY, T)).toBe(`t=${T},v1=${EXPECTED_HEX}`);
  });

  it("aceita a assinatura do vetor conhecido dentro da janela", () => {
    expect(
      verifyBackendJobSignature({
        secret: SECRET,
        rawBody: BODY,
        header: `t=${T},v1=${EXPECTED_HEX}`,
        nowSeconds: T + 10,
      }),
    ).toBe(true);
  });

  it("janela padrão é de 300 s", () => {
    expect(BACKEND_JOB_SIGNATURE_TOLERANCE_SECONDS).toBe(300);
  });

  it("rejeita timestamp fora da janela (passado e futuro)", () => {
    const header = `t=${T},v1=${EXPECTED_HEX}`;
    expect(
      verifyBackendJobSignature({ secret: SECRET, rawBody: BODY, header, nowSeconds: T + 301 }),
    ).toBe(false);
    expect(
      verifyBackendJobSignature({ secret: SECRET, rawBody: BODY, header, nowSeconds: T - 301 }),
    ).toBe(false);
  });

  it("rejeita corpo adulterado", () => {
    expect(
      verifyBackendJobSignature({
        secret: SECRET,
        rawBody: BODY.replace('"succeeded"', '"failed"'),
        header: `t=${T},v1=${EXPECTED_HEX}`,
        nowSeconds: T,
      }),
    ).toBe(false);
  });

  it("rejeita timestamp adulterado (t entra no HMAC)", () => {
    expect(
      verifyBackendJobSignature({
        secret: SECRET,
        rawBody: BODY,
        header: `t=${T + 1},v1=${EXPECTED_HEX}`,
        nowSeconds: T,
      }),
    ).toBe(false);
  });

  it("rejeita segredo errado", () => {
    expect(
      verifyBackendJobSignature({
        secret: SECRET + "x",
        rawBody: BODY,
        header: `t=${T},v1=${EXPECTED_HEX}`,
        nowSeconds: T,
      }),
    ).toBe(false);
  });

  it.each([
    ["header ausente", null],
    ["header vazio", ""],
    ["sem v1", `t=${T}`],
    ["sem t", `v1=${EXPECTED_HEX}`],
    ["t não numérico", `t=abc,v1=${EXPECTED_HEX}`],
    ["hex de tamanho errado", `t=${T},v1=abc123`],
    ["hex não hexadecimal", `t=${T},v1=${"z".repeat(64)}`],
  ])("rejeita %s", (_label, header) => {
    expect(
      verifyBackendJobSignature({ secret: SECRET, rawBody: BODY, header, nowSeconds: T }),
    ).toBe(false);
  });

  it("falha fechado com segredo ausente/vazio", () => {
    for (const secret of [undefined, ""]) {
      expect(
        verifyBackendJobSignature({
          secret,
          rawBody: BODY,
          header: `t=${T},v1=${EXPECTED_HEX}`,
          nowSeconds: T,
        }),
      ).toBe(false);
    }
  });
});
