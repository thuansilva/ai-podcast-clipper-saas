import { describe, expect, it, vi } from "vitest";
import {
  UploadError,
  describeUploadError,
  putFileWithProgress,
} from "~/lib/upload/put-with-progress";

/** XHR falso: o teste dispara os eventos à mão. */
class FakeXhr {
  static last: FakeXhr | null = null;
  method = "";
  url = "";
  headers: Record<string, string> = {};
  body: unknown = null;
  status = 0;
  aborted = false;
  upload: { onprogress: ((e: { lengthComputable: boolean; loaded: number; total: number }) => void) | null } = {
    onprogress: null,
  };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  ontimeout: (() => void) | null = null;
  constructor() {
    FakeXhr.last = this;
  }
  open(method: string, url: string) {
    this.method = method;
    this.url = url;
  }
  setRequestHeader(k: string, v: string) {
    this.headers[k] = v;
  }
  send(body: unknown) {
    this.body = body;
  }
  abort() {
    this.aborted = true;
    this.onabort?.();
  }
}

const file = new File(["abc"], "video.mp4", { type: "video/mp4" });
const factory = () => new FakeXhr() as unknown as XMLHttpRequest;

describe("putFileWithProgress", () => {
  it("faz PUT na URL com o Content-Type e o arquivo, e resolve em 2xx", async () => {
    const p = putFileWithProgress({ url: "http://s/put", file, contentType: "video/mp4", xhrFactory: factory });
    const xhr = FakeXhr.last!;
    expect(xhr.method).toBe("PUT");
    expect(xhr.url).toBe("http://s/put");
    expect(xhr.headers["Content-Type"]).toBe("video/mp4");
    expect(xhr.body).toBe(file);
    xhr.status = 200;
    xhr.onload!();
    await expect(p).resolves.toBeUndefined();
  });

  it("informa o progresso em porcentagem inteira", async () => {
    const onProgress = vi.fn();
    const p = putFileWithProgress({ url: "u", file, contentType: "video/mp4", onProgress, xhrFactory: factory });
    const xhr = FakeXhr.last!;
    xhr.upload.onprogress!({ lengthComputable: true, loaded: 1, total: 3 });
    xhr.upload.onprogress!({ lengthComputable: false, loaded: 2, total: 0 });
    xhr.status = 204;
    xhr.onload!();
    await p;
    expect(onProgress).toHaveBeenCalledWith(33);
    expect(onProgress).toHaveBeenLastCalledWith(100);
  });

  it("status fora de 2xx rejeita com UploadError http e o status", async () => {
    const p = putFileWithProgress({ url: "u", file, contentType: "video/mp4", xhrFactory: factory });
    const xhr = FakeXhr.last!;
    xhr.status = 403;
    xhr.onload!();
    await expect(p).rejects.toMatchObject({ kind: "http", status: 403 });
  });

  it("erro de rede rejeita com kind network", async () => {
    const p = putFileWithProgress({ url: "u", file, contentType: "video/mp4", xhrFactory: factory });
    FakeXhr.last!.onerror!();
    await expect(p).rejects.toMatchObject({ kind: "network" });
  });

  it("AbortSignal cancela o envio e rejeita com kind aborted", async () => {
    const ctrl = new AbortController();
    const p = putFileWithProgress({ url: "u", file, contentType: "video/mp4", signal: ctrl.signal, xhrFactory: factory });
    ctrl.abort();
    await expect(p).rejects.toMatchObject({ kind: "aborted" });
    expect(FakeXhr.last!.aborted).toBe(true);
  });

  it("signal já abortado rejeita sem enviar", async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    const before = FakeXhr.last;
    await expect(
      putFileWithProgress({ url: "u", file, contentType: "video/mp4", signal: ctrl.signal, xhrFactory: factory }),
    ).rejects.toMatchObject({ kind: "aborted" });
    expect(FakeXhr.last).toBe(before);
  });
});

describe("describeUploadError", () => {
  it("traduz cada tipo de falha para português, sem detalhe técnico", () => {
    expect(describeUploadError(new UploadError("aborted"))).toBe("Envio cancelado.");
    expect(describeUploadError(new UploadError("network"))).toMatch(/conexão/i);
    expect(describeUploadError(new UploadError("http", 403))).toMatch(/expirou|recusou/i);
    expect(describeUploadError(new UploadError("http", 500))).toMatch(/tente de novo/i);
    expect(describeUploadError(new Error("x"))).toMatch(/tente de novo/i);
  });
});
