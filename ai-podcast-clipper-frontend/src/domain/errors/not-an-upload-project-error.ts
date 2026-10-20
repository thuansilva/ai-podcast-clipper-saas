import { DomainError } from "./domain-error";

/** Confirmação de upload chamada para um projeto que não é upload direto. */
export class NotAnUploadProjectError extends DomainError {
  constructor() {
    super("Este projeto não é um envio de arquivo.");
  }
}
