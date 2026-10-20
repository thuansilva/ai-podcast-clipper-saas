import { DomainError } from "./domain-error";

/**
 * "Adicionar mais cortes" precisa de um vídeo de origem utilizável: uma URL
 * do YouTube (re-baixa só o range/slice novo) ou o arquivo de um upload
 * direto (`sourceType="UPLOAD"`, enquanto existir no storage). Projetos sem
 * nenhum dos dois (ex.: YouTube sem `youtubeUrl`) não são suportados.
 */
export class UnsupportedAppendSourceError extends DomainError {
  constructor() {
    super(
      "Este projeto não tem um vídeo de origem disponível para adicionar mais cortes."
    );
  }
}
