import { DomainError } from "./domain-error";

/**
 * Operação sobre um projeto de upload direto depois que o arquivo original
 * saiu do storage (o prefixo `uploads/` expira em 1 dia, ver
 * `docs/operacao/aws-s3-lifecycle-rules.md`). `action` completa a frase
 * "Envie o vídeo de novo para ...": o retry cria um projeto novo; o
 * "adicionar cortes" faz novos cortes.
 */
export class UploadSourceExpiredError extends DomainError {
  constructor(action = "criar um projeto novo") {
    super(`O arquivo original expirou. Envie o vídeo de novo para ${action}.`);
  }
}

/** Mensagem de `UploadSourceExpiredError` para "adicionar mais cortes". */
export const APPEND_UPLOAD_SOURCE_EXPIRED_ACTION = "fazer novos cortes";
