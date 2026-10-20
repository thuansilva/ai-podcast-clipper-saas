import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import type {
  IStorageGateway,
  StorageObjectMetadata,
} from "~/domain/ports/storage-gateway";

/**
 * Config injetada no gateway. Nenhum campo é lido de `~/env` diretamente
 * aqui: quem resolve a env (AWS real vs MinIO) é a factory
 * (`~/infrastructure/factories/storage-gateway.factory`), para que este
 * gateway permaneça agnóstico de onde a config vem (produção, teste de
 * integração contra MinIO, etc.).
 */
export interface IS3StorageGatewayConfig {
  region: string;
  bucket: string;
  credentials: {
    accessKeyId: string;
    secretAccessKey: string;
  };
  /** Setado para MinIO/S3-compatível; ausente = AWS S3 real. */
  endpoint?: string;
  /**
   * Quando omitido mas `endpoint` está presente, o gateway força
   * `true` sozinho (MinIO exige path-style). Sem `endpoint`, nunca é
   * enviado ao `S3Client` — regressão do caso AWS real.
   */
  forcePathStyle?: boolean;
}

export class S3StorageGateway implements IStorageGateway {
  private readonly s3Client: S3Client;
  private readonly bucket: string;

  constructor(config: IS3StorageGatewayConfig) {
    this.bucket = config.bucket;

    this.s3Client = new S3Client({
      region: config.region,
      credentials: config.credentials,
      // AWS SDK v3 adiciona por padrão um checksum (CRC32) na URL
      // pré-assinada, calculado sobre o corpo vazio na hora de assinar. O PUT
      // do navegador manda o arquivo real, então o S3 (e o MinIO) rejeitam
      // com `BadDigest`. "WHEN_REQUIRED" mantém o comportamento legado (sem
      // checksum automático) nos dois provedores.
      requestChecksumCalculation: "WHEN_REQUIRED",
      ...(config.endpoint
        ? {
            endpoint: config.endpoint,
            forcePathStyle: true,
          }
        : {}),
    });
  }

  async createUploadPresignedUrl(
    s3Key: string,
    contentType: string,
    fileSizeBytes: number,
    expiresInSeconds = 3600
  ): Promise<string> {
    const command = new PutObjectCommand({
      Bucket: this.bucket,
      Key: s3Key,
      ContentType: contentType,
      // Assinar com ContentLength faz o S3 rejeitar qualquer PUT cujo corpo
      // não bata exatamente com o tamanho declarado — impede que o cliente
      // envie mais bytes do que o anunciado (e validado) em generateUploadUrl.
      ContentLength: fileSizeBytes,
    });

    return await getSignedUrl(this.s3Client, command, {
      expiresIn: expiresInSeconds,
    });
  }

  async createPlayPresignedUrl(
    s3Key: string,
    expiresInSeconds = 3600
  ): Promise<string> {
    const command = new GetObjectCommand({
      Bucket: this.bucket,
      Key: s3Key,
    });

    return await getSignedUrl(this.s3Client, command, {
      expiresIn: expiresInSeconds,
    });
  }

  async deleteFile(key: string): Promise<void> {
    const command = new DeleteObjectCommand({
      Bucket: this.bucket,
      Key: key,
    });

    await this.s3Client.send(command);
  }

  async getObjectMetadata(key: string): Promise<StorageObjectMetadata | null> {
    try {
      const head = await this.s3Client.send(
        new HeadObjectCommand({ Bucket: this.bucket, Key: key }),
      );
      return {
        sizeBytes: head.ContentLength ?? 0,
        ...(head.ContentType ? { contentType: head.ContentType } : {}),
      };
    } catch (error) {
      // HEAD não tem corpo: objeto ausente chega como `NotFound` (S3) ou 404
      // (MinIO). Qualquer outro erro (credencial, rede) sobe: "não sei" não
      // pode virar "não existe".
      if (
        error instanceof S3ServiceException &&
        (error.name === "NotFound" || error.$metadata?.httpStatusCode === 404)
      ) {
        return null;
      }
      throw error;
    }
  }
}
