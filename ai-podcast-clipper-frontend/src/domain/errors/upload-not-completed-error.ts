import { DomainError } from "./domain-error";

/**
 * Upload direto: a confirmação chegou, mas o objeto ainda não existe no
 * storage (o PUT pelo navegador falhou, foi cancelado ou não terminou).
 * Nunca enfileira processamento sem o arquivo de verdade.
 */
export class UploadNotCompletedError extends DomainError {
  constructor() {
    super("O envio do arquivo não terminou. Tente de novo.");
  }
}
