import { env } from "~/env";
import {
  BACKEND_JOB_SIGNATURE_HEADER,
  MAX_BACKEND_JOB_CALLBACK_BYTES,
  verifyBackendJobSignature,
} from "~/infrastructure/backend-jobs/backend-job-signature";
import { backendJobCallbackSchema } from "~/domain/schemas/backend-job-callback.schema";
import { makeCompleteBackendJobUseCase } from "~/infrastructure/factories/use-case-factories";
import { logger } from "~/lib/observability/logger";

/**
 * Callback de conclusão de jobs assíncronos do backend (Modal /
 * local_server): download do YouTube e processamento de vídeo.
 *
 * Pública (sem sessão Clerk): a autenticação é a assinatura HMAC
 * `X-Backend-Signature` com `BACKEND_WEBHOOK_SECRET`. Ordem das barreiras:
 * tamanho (Content-Length inválido 400; acima de 4 MB, inclusive lendo em
 * stream, 413) → assinatura (401) → contrato, incluindo o `result` por
 * `job_type` (400) → job (404; 409 se `job_type` diverge ou se o job já
 * terminou por timeout) → 200.
 * Ver docs/historico/superpowers/specs/2026-10-17-backend-jobs-assincronos-webhook-spec.md.
 */
class PayloadTooLargeError extends Error {}

/**
 * B1 (Adendo 1): lê o corpo em stream contando bytes e aborta assim que
 * passa do teto — nunca bufferiza um corpo gigante (ou sem fim) para só
 * depois medir. `Content-Length` declarado acima do teto falha antes de ler.
 */
async function readBodyWithLimit(req: Request, maxBytes: number): Promise<string> {
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new PayloadTooLargeError();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function POST(req: Request): Promise<Response> {
  const declared = req.headers.get("content-length");
  if (declared !== null) {
    if (!/^\d+$/.test(declared)) {
      return Response.json({ error: "invalid content-length" }, { status: 400 });
    }
    if (Number(declared) > MAX_BACKEND_JOB_CALLBACK_BYTES) {
      return Response.json({ error: "payload too large" }, { status: 413 });
    }
  }

  let rawBody: string;
  try {
    rawBody = await readBodyWithLimit(req, MAX_BACKEND_JOB_CALLBACK_BYTES);
  } catch (error) {
    if (error instanceof PayloadTooLargeError) {
      return Response.json({ error: "payload too large" }, { status: 413 });
    }
    throw error;
  }

  const signatureOk = verifyBackendJobSignature({
    secret: env.BACKEND_WEBHOOK_SECRET,
    rawBody,
    header: req.headers.get(BACKEND_JOB_SIGNATURE_HEADER),
  });
  if (!signatureOk) {
    logger.warn("backend-jobs webhook: invalid signature");
    return Response.json({ error: "invalid signature" }, { status: 401 });
  }

  let json: unknown;
  try {
    json = JSON.parse(rawBody);
  } catch {
    return Response.json({ error: "invalid json" }, { status: 400 });
  }
  const parsed = backendJobCallbackSchema.safeParse(json);
  if (!parsed.success) {
    return Response.json({ error: "invalid payload" }, { status: 400 });
  }

  const payload = parsed.data;
  try {
    const result = await makeCompleteBackendJobUseCase().execute({
      jobId: payload.job_id,
      jobType: payload.job_type,
      outcome:
        payload.status === "succeeded"
          ? { status: "succeeded", result: payload.result! }
          : {
              status: "failed",
              errorStatus: payload.error!.status_code,
              errorDetail: payload.error!.detail,
            },
    });

    if (result === "not_found") {
      return Response.json({ error: "unknown job" }, { status: 404 });
    }
    if (result === "type_mismatch") {
      return Response.json({ error: "job type mismatch" }, { status: 409 });
    }
    if (result === "timed_out") {
      // M1: o pipeline já encerrou este job por timeout e reembolsou.
      return Response.json({ error: "job timed out" }, { status: 409 });
    }

    logger.info("backend-jobs webhook: job completed", {
      jobId: payload.job_id,
      jobType: payload.job_type,
      status: payload.status,
      duplicate: result === "duplicate",
    });
    return Response.json({ ok: true }, { status: 200 });
  } catch (error) {
    // 5xx de propósito: o backend reenvia o callback (até 3 tentativas).
    logger.error("backend-jobs webhook: failed to complete job", {
      jobId: payload.job_id,
      error,
    });
    return Response.json({ error: "internal error" }, { status: 500 });
  }
}
