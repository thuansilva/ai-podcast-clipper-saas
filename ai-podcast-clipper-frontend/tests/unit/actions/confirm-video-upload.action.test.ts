import { describe, it, expect, vi, beforeEach } from "vitest";
import { confirmVideoUpload } from "~/actions/upload";
import { makeConfirmVideoUploadUseCase } from "~/infrastructure/factories/use-case-factories";
import { UploadNotCompletedError } from "~/domain/errors/upload-not-completed-error";
import { revalidatePath } from "next/cache";

const mockAuthGateway = { getUserId: vi.fn(), getCurrentUser: vi.fn(), requireUserId: vi.fn() };
vi.mock("~/infrastructure/factories/auth-factory", () => ({
  makeAuthGateway: () => mockAuthGateway,
}));

vi.mock("~/infrastructure/factories/use-case-factories", () => ({
  makeConfirmVideoUploadUseCase: vi.fn(),
}));

const consume = vi.fn();
vi.mock("~/infrastructure/factories/rate-limiter-factory", () => ({
  makeUploadUrlRateLimiter: () => ({ consume }),
}));

vi.mock("~/application/services/processing-options.service", () => ({
  getProcessingOptions: vi.fn().mockResolvedValue({
    GENRE: [{ value: "podcast" }],
    ASPECT_RATIO: [{ value: "9:16" }],
    CLIP_MODEL: [{ value: "auto" }],
  }),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const ID = "cmvdzi8s20001ubuf81po5h05";

describe("confirmVideoUpload (server action)", () => {
  const execute = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    consume.mockResolvedValue(true);
    mockAuthGateway.getUserId.mockResolvedValue("user-1");
    execute.mockResolvedValue({ success: true, triggered: true, uploadedFileId: ID });
    vi.mocked(makeConfirmVideoUploadUseCase).mockReturnValue({ execute } as never);
  });

  it("sem sessão → erro e o use case nunca roda", async () => {
    mockAuthGateway.getUserId.mockResolvedValueOnce(null);
    expect(await confirmVideoUpload({ uploadedFileId: ID })).toEqual({ success: false, error: "Unauthorized" });
    expect(execute).not.toHaveBeenCalled();
  });

  it("payload inválido (campo extra vindo do navegador) → erro de validação, sem use case", async () => {
    const result = await confirmVideoUpload({ uploadedFileId: ID, durationSeconds: 1 } as never);
    expect(result.success).toBe(false);
    expect(execute).not.toHaveBeenCalled();
  });

  it("opção fora da lista vigente → erro, sem use case", async () => {
    expect(await confirmVideoUpload({ uploadedFileId: ID, genre: "terror" })).toEqual({
      success: false,
      error: "Invalid genre",
    });
    expect(execute).not.toHaveBeenCalled();
  });

  it("rate limit estourado → erro, sem use case", async () => {
    consume.mockResolvedValueOnce(false);
    const result = await confirmVideoUpload({ uploadedFileId: ID });
    expect(result.success).toBe(false);
    expect(execute).not.toHaveBeenCalled();
  });

  it("sucesso: chama o use case com o userId da sessão e revalida o dashboard", async () => {
    const result = await confirmVideoUpload({ uploadedFileId: ID, mode: "auto", genre: "podcast", preset: "HORMOZI" });
    expect(result).toEqual({ success: true, uploadedFileId: ID });
    expect(execute).toHaveBeenCalledWith({
      userId: "user-1",
      uploadedFileId: ID,
      mode: "auto",
      genre: "podcast",
      preset: "HORMOZI",
    });
    expect(revalidatePath).toHaveBeenCalledWith("/dashboard");
  });

  it("erro de domínio do use case vira mensagem para a tela", async () => {
    execute.mockRejectedValueOnce(new UploadNotCompletedError());
    expect(await confirmVideoUpload({ uploadedFileId: ID })).toEqual({
      success: false,
      error: "O envio do arquivo não terminou. Tente de novo.",
    });
  });

  it("erro inesperado não vaza detalhe técnico", async () => {
    execute.mockRejectedValueOnce(new Error("connect ECONNREFUSED 10.0.0.5:9000 bucket=prod-secret"));
    const result = await confirmVideoUpload({ uploadedFileId: ID });
    expect(result.success).toBe(false);
    expect(result.error).not.toContain("ECONNREFUSED");
    expect(result.error).not.toContain("bucket");
  });
});
