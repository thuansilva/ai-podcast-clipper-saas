import { describe, expect, it, vi } from "vitest";
import { UploadError } from "~/lib/upload/put-with-progress";
import { UploadStepError, uploadVideoProject } from "~/lib/upload/upload-video-project";

const file = new File(["abc"], "meu video.mp4", { type: "video/mp4" });

function deps(overrides: Partial<Parameters<typeof uploadVideoProject>[0]["deps"]> = {}) {
  const calls: string[] = [];
  const base = {
    generateUploadUrl: vi.fn(async () => {
      calls.push("generate");
      return { success: true, signedUrl: "http://s/put", key: "k", uploadedFileId: "file_1" };
    }),
    putFile: vi.fn(async () => {
      calls.push("put");
    }),
    confirmVideoUpload: vi.fn(async () => {
      calls.push("confirm");
      return { success: true, uploadedFileId: "file_1" };
    }),
  };
  return { calls, d: { ...base, ...overrides } };
}

describe("uploadVideoProject", () => {
  it("pede a URL, envia o arquivo e confirma, nessa ordem, sem mandar duração", async () => {
    const { calls, d } = deps();
    const onProgress = vi.fn();
    const id = await uploadVideoProject({
      file,
      contentType: "video/mp4",
      thumbnailUrl: "data:image/jpeg;base64,AAAA",
      options: { mode: "auto", preset: "HORMOZI", sliceStartTime: 0, sliceEndTime: 60 },
      onProgress,
      deps: d,
    });
    expect(id).toBe("file_1");
    expect(calls).toEqual(["generate", "put", "confirm"]);
    expect(d.generateUploadUrl).toHaveBeenCalledWith({
      filename: "meu video.mp4",
      contentType: "video/mp4",
      fileSizeBytes: file.size,
      thumbnailUrl: "data:image/jpeg;base64,AAAA",
    });
    expect(d.putFile).toHaveBeenCalledWith(
      expect.objectContaining({ url: "http://s/put", file, contentType: "video/mp4", onProgress }),
    );
    const confirmArg = (vi.mocked(d.confirmVideoUpload).mock.calls[0] as unknown[])[0] as Record<string, unknown>;
    expect(confirmArg).toEqual({ uploadedFileId: "file_1", mode: "auto", preset: "HORMOZI", sliceStartTime: 0, sliceEndTime: 60 });
    expect(confirmArg).not.toHaveProperty("durationSeconds");
  });

  it("falha ao pedir a URL: erro da etapa 'prepare' com a mensagem do servidor, sem enviar", async () => {
    const { d } = deps({
      generateUploadUrl: vi.fn(async () => ({ success: false, signedUrl: "", key: "", uploadedFileId: "", error: "Arquivo maior que o limite de 2GB." })),
    });
    await expect(uploadVideoProject({ file, contentType: "video/mp4", options: {}, deps: d })).rejects.toMatchObject({
      step: "prepare",
      message: "Arquivo maior que o limite de 2GB.",
    });
    expect(d.putFile).not.toHaveBeenCalled();
  });

  it("falha no envio: erro da etapa 'upload' com a mensagem traduzida, sem confirmar", async () => {
    const { d } = deps({ putFile: vi.fn(async () => { throw new UploadError("network"); }) });
    const err = await uploadVideoProject({ file, contentType: "video/mp4", options: {}, deps: d }).catch((e) => e);
    expect(err).toBeInstanceOf(UploadStepError);
    expect(err.step).toBe("upload");
    expect(err.message).toMatch(/conexão/i);
    expect(d.confirmVideoUpload).not.toHaveBeenCalled();
  });

  it("cancelado no envio: etapa 'upload' marcada como cancelada", async () => {
    const { d } = deps({ putFile: vi.fn(async () => { throw new UploadError("aborted"); }) });
    await expect(uploadVideoProject({ file, contentType: "video/mp4", options: {}, deps: d })).rejects.toMatchObject({
      step: "upload",
      cancelled: true,
    });
  });

  it("falha na confirmação: erro da etapa 'confirm' com a mensagem do servidor", async () => {
    const { d } = deps({
      confirmVideoUpload: vi.fn(async () => ({ success: false, error: "O envio do arquivo não terminou. Tente de novo." })),
    });
    await expect(uploadVideoProject({ file, contentType: "video/mp4", options: {}, deps: d })).rejects.toMatchObject({
      step: "confirm",
      message: "O envio do arquivo não terminou. Tente de novo.",
    });
  });

  it("exceção inesperada de uma action vira mensagem genérica, sem detalhe técnico", async () => {
    const { d } = deps({ generateUploadUrl: vi.fn(async () => { throw new Error("Unauthorized: stack…"); }) });
    await expect(uploadVideoProject({ file, contentType: "video/mp4", options: {}, deps: d })).rejects.toMatchObject({
      step: "prepare",
      message: "Não foi possível preparar o envio. Tente de novo.",
    });
  });
});
