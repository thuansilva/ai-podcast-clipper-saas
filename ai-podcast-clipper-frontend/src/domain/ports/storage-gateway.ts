/** Metadados de um objeto já gravado no storage (resposta de um HEAD). */
export interface StorageObjectMetadata {
  sizeBytes: number;
  contentType?: string;
}

export interface IStorageGateway {
  createUploadPresignedUrl(
    s3Key: string,
    contentType: string,
    fileSizeBytes: number,
    expiresInSeconds?: number
  ): Promise<string>;

  createPlayPresignedUrl(
    s3Key: string,
    expiresInSeconds?: number
  ): Promise<string>;

  deleteFile(key: string): Promise<void>;

  /**
   * HEAD do objeto: `null` se ele não existe. Usado para confirmar que um
   * upload direto chegou de verdade (e com o tamanho declarado) antes de
   * cobrar e processar, e para checar se o arquivo de um retry ainda não
   * expirou.
   */
  getObjectMetadata(key: string): Promise<StorageObjectMetadata | null>;
}
