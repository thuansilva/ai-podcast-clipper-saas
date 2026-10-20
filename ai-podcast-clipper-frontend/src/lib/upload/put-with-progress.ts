/**
 * Envio direto do navegador para o storage (MinIO/S3) via URL pré-assinada.
 * Usa XMLHttpRequest porque o `fetch` não informa progresso de upload.
 */

export type UploadErrorKind = "aborted" | "network" | "http";

export class UploadError extends Error {
  constructor(
    public readonly kind: UploadErrorKind,
    public readonly status?: number,
  ) {
    super(`upload ${kind}${status ? ` ${status}` : ""}`);
    this.name = "UploadError";
  }
}

export interface PutFileWithProgressInput {
  url: string;
  file: File;
  /** Precisa ser o mesmo `contentType` assinado em `generateUploadUrl`. */
  contentType: string;
  /** Porcentagem inteira de 0 a 100. */
  onProgress?: (percent: number) => void;
  signal?: AbortSignal;
  /** Injetável nos testes. */
  xhrFactory?: () => XMLHttpRequest;
}

export function putFileWithProgress({
  url,
  file,
  contentType,
  onProgress,
  signal,
  xhrFactory = () => new XMLHttpRequest(),
}: PutFileWithProgressInput): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new UploadError("aborted"));
      return;
    }

    const xhr = xhrFactory();
    const onAbortSignal = () => xhr.abort();
    const done = () => signal?.removeEventListener("abort", onAbortSignal);

    xhr.open("PUT", url);
    xhr.setRequestHeader("Content-Type", contentType);

    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && e.total > 0) {
        onProgress?.(Math.floor((e.loaded / e.total) * 100));
      }
    };
    xhr.onload = () => {
      done();
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress?.(100);
        resolve();
      } else {
        reject(new UploadError("http", xhr.status));
      }
    };
    xhr.onerror = () => {
      done();
      reject(new UploadError("network"));
    };
    xhr.ontimeout = xhr.onerror;
    xhr.onabort = () => {
      done();
      reject(new UploadError("aborted"));
    };

    signal?.addEventListener("abort", onAbortSignal);
    xhr.send(file);
  });
}

/** Mensagem para o usuário, sem detalhe técnico. */
export function describeUploadError(error: unknown): string {
  if (error instanceof UploadError) {
    if (error.kind === "aborted") return "Envio cancelado.";
    if (error.kind === "network") {
      return "A conexão caiu durante o envio. Verifique sua internet e tente de novo.";
    }
    if (error.status === 403) {
      return "O link de envio expirou ou o armazenamento recusou o arquivo. Tente de novo.";
    }
  }
  return "Não foi possível enviar o arquivo. Tente de novo.";
}
