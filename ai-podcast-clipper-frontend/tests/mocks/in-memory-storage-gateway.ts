import type {
  IStorageGateway,
  StorageObjectMetadata,
} from "~/domain/ports/storage-gateway";

export class InMemoryStorageGateway implements IStorageGateway {
  public deletedKeys: string[] = [];
  public presignedUrls: Map<string, string> = new Map();
  /** Objetos "gravados" no storage (simula o PUT do navegador). */
  public objects: Map<string, StorageObjectMetadata> = new Map();
  /**
   * Para testes que não tratam de existência do objeto: qualquer chave
   * desconhecida responde como existente (tamanho 0).
   */
  public assumeObjectsExist = false;

  putObject(key: string, sizeBytes: number, contentType = "video/mp4"): void {
    this.objects.set(key, { sizeBytes, contentType });
  }

  async getObjectMetadata(key: string): Promise<StorageObjectMetadata | null> {
    const found = this.objects.get(key);
    if (found) return { ...found };
    return this.assumeObjectsExist ? { sizeBytes: 0 } : null;
  }

  async createUploadPresignedUrl(
    s3Key: string,
    contentType: string,
    _fileSizeBytes: number,
    expiresInSeconds = 3600
  ): Promise<string> {
    const url = `https://mock-s3.amazonaws.com/${s3Key}?upload=true&expires=${expiresInSeconds}&contentType=${encodeURIComponent(contentType)}`;
    this.presignedUrls.set(s3Key, url);
    return url;
  }

  async createPlayPresignedUrl(
    s3Key: string,
    expiresInSeconds = 3600
  ): Promise<string> {
    const url = `https://mock-s3.amazonaws.com/${s3Key}?play=true&expires=${expiresInSeconds}`;
    this.presignedUrls.set(s3Key, url);
    return url;
  }

  async deleteFile(s3Key: string): Promise<void> {
    this.deletedKeys.push(s3Key);
    this.objects.delete(s3Key);
  }
}
