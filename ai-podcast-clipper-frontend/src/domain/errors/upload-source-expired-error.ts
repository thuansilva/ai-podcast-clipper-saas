import { DomainError } from "./domain-error";

/**
 * Retry de projeto de upload direto depois que o arquivo original saiu do
 * storage (o prefixo `uploads/` expira em 1 dia, ver
 * `docs/operacao/aws-s3-lifecycle-rules.md`).
 */
export class UploadSourceExpiredError extends DomainError {
  constructor() {
    super("O arquivo original expirou. Envie o vídeo de novo para criar um projeto novo.");
  }
}
