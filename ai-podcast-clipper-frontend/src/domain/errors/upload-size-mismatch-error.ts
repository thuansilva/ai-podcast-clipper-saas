import { DomainError } from "./domain-error";

/**
 * Upload direto: o objeto no storage não tem o tamanho declarado em
 * `generateUploadUrl` (ou não há tamanho declarado, caso de registro
 * legado). A URL pré-assinada já amarra o `Content-Length`; esta checagem
 * é a defesa do lado do app antes de cobrar e processar.
 */
export class UploadSizeMismatchError extends DomainError {
  constructor() {
    super("O arquivo recebido não confere com o que foi enviado. Envie de novo.");
  }
}
