import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { CreateProjectClient } from "~/components/dashboard/create-project-client";
import { generateUploadUrl } from "~/actions/s3";
import { confirmVideoUpload } from "~/actions/upload";
import { putFileWithProgress, UploadError } from "~/lib/upload/put-with-progress";
import { generateVideoThumbnail, readVideoDuration } from "~/lib/video-utils";
import { MAX_VIDEO_UPLOAD_SIZE_BYTES } from "~/domain/schemas/generate-upload-url.schema";
import { toast } from "sonner";

const mockPush = vi.fn();
let mockRefresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush, refresh: (...a: unknown[]) => mockRefresh(...a) }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("~/actions/youtube", () => ({ importYouTubeVideo: vi.fn() }));
vi.mock("~/actions/projects-actions", () => ({ retryProjectAction: vi.fn() }));
vi.mock("~/actions/s3", () => ({ generateUploadUrl: vi.fn() }));
vi.mock("~/actions/upload", () => ({ confirmVideoUpload: vi.fn() }));
vi.mock("~/lib/video-utils", () => ({ readVideoDuration: vi.fn(), generateVideoThumbnail: vi.fn() }));
vi.mock("~/lib/upload/put-with-progress", async (orig) => {
  const actual = await orig<typeof import("~/lib/upload/put-with-progress")>();
  return { ...actual, putFileWithProgress: vi.fn() };
});
vi.mock("~/components/ui/slider", () => ({
  Slider: ({ value, "data-testid": testId }: { value: number[]; "data-testid"?: string }) => (
    <div data-testid={testId}>
      {value.map((v, i) => (
        <span key={i} role="slider" aria-valuenow={v} />
      ))}
    </div>
  ),
}));

const order: string[] = [];

function videoFile(name = "podcast.mp4", type = "video/mp4", size = 1000): File {
  const f = new File(["x"], name, { type });
  Object.defineProperty(f, "size", { value: size });
  return f;
}

function setupHappyPath() {
  vi.mocked(readVideoDuration).mockResolvedValue(150);
  vi.mocked(generateVideoThumbnail).mockResolvedValue("data:image/jpeg;base64,AAAA");
  vi.mocked(generateUploadUrl).mockImplementation(async () => {
    order.push("generate");
    return { success: true, signedUrl: "http://minio/put", key: "k", uploadedFileId: "file_1" };
  });
  vi.mocked(putFileWithProgress).mockImplementation(async ({ onProgress }) => {
    order.push("put");
    onProgress?.(42);
  });
  vi.mocked(confirmVideoUpload).mockImplementation(async () => {
    order.push("confirm");
    return { success: true, uploadedFileId: "file_1" };
  });
}

async function chooseFile(file: File) {
  fireEvent.click(screen.getByRole("radio", { name: "Enviar arquivo" }));
  const input = screen.getByLabelText("Arquivo de vídeo");
  await act(async () => {
    fireEvent.change(input, { target: { files: [file] } });
  });
}

describe("CreateProjectClient — upload direto", () => {
  afterEach(() => {
    vi.clearAllMocks();
    order.length = 0;
  });

  it("começa no YouTube e alterna para o envio de arquivo", () => {
    render(<CreateProjectClient userCredits={100} />);
    expect(screen.getByRole("radio", { name: "Link do YouTube" })).toBeChecked();
    expect(screen.getByLabelText("Link do vídeo do YouTube")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: "Enviar arquivo" }));
    expect(screen.getByLabelText("Arquivo de vídeo")).toBeInTheDocument();
    expect(screen.queryByLabelText("Link do vídeo do YouTube")).not.toBeInTheDocument();
    expect(screen.getByText(/até 2 GB/)).toBeInTheDocument();
  });

  it("recusa tipo não suportado com erro acessível ligado ao campo", async () => {
    render(<CreateProjectClient userCredits={100} />);
    await chooseFile(videoFile("doc.pdf", "application/pdf"));
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent(/tipo de arquivo não suportado/i);
    expect(screen.getByLabelText("Arquivo de vídeo")).toHaveAttribute(
      "aria-describedby",
      expect.stringContaining(alert.id),
    );
    expect(readVideoDuration).not.toHaveBeenCalled();
  });

  it("recusa arquivo acima de 2 GB", async () => {
    render(<CreateProjectClient userCredits={100} />);
    await chooseFile(videoFile("big.mp4", "video/mp4", MAX_VIDEO_UPLOAD_SIZE_BYTES + 1));
    expect(screen.getByRole("alert")).toHaveTextContent(/2 GB/);
  });

  it("vídeo que o navegador não lê: pede para converter", async () => {
    vi.mocked(readVideoDuration).mockResolvedValue(null);
    render(<CreateProjectClient userCredits={100} />);
    await chooseFile(videoFile("a.avi", "video/x-msvideo"));
    expect(screen.getByRole("alert")).toHaveTextContent(/converta para MP4/i);
  });

  it("arquivo válido abre a configuração com duração estimada e aviso de confirmação", async () => {
    setupHappyPath();
    render(<CreateProjectClient userCredits={100} />);
    await chooseFile(videoFile());
    expect(await screen.findByText("podcast.mp4")).toBeInTheDocument();
    expect(screen.getByText(/Duração total: 02:30/)).toBeInTheDocument();
    expect(screen.getByText(/confirmados depois da análise do arquivo/i)).toBeInTheDocument();
    expect(screen.getByAltText("Miniatura do vídeo podcast.mp4")).toHaveAttribute("src", "data:image/jpeg;base64,AAAA");
    expect(screen.queryByTestId("upload-preview-player")).not.toBeInTheDocument();
    expect(document.querySelector("video")).toBeNull();
    expect(screen.queryByRole("button", { name: /Marcar (início|fim)/ })).not.toBeInTheDocument();
  });

  it("fluxo feliz: gera URL → envia → confirma, mostra progresso e volta ao dashboard", async () => {
    setupHappyPath();
    render(<CreateProjectClient userCredits={100} />);
    await chooseFile(videoFile());
    await screen.findByText("podcast.mp4");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Enviar e processar/ }));
    });
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/dashboard"));
    expect(order).toEqual(["generate", "put", "confirm"]);
    expect(generateUploadUrl).toHaveBeenCalledWith({
      filename: "podcast.mp4",
      contentType: "video/mp4",
      fileSizeBytes: 1000,
      thumbnailUrl: "data:image/jpeg;base64,AAAA",
    });
    const confirmArg = vi.mocked(confirmVideoUpload).mock.calls[0]![0];
    expect(confirmArg).toMatchObject({ uploadedFileId: "file_1", mode: "auto", sliceStartTime: 0, sliceEndTime: 150 });
    expect(confirmArg).not.toHaveProperty("durationSeconds");
    expect(toast.success).toHaveBeenCalledWith("Vídeo enviado para processamento!");
  });

  it("sucesso dentro de /dashboard (sem remontar): volta ao estado inicial da home e desarma o beforeunload", async () => {
    setupHappyPath();
    const addSpy = vi.spyOn(window, "addEventListener");
    const removeSpy = vi.spyOn(window, "removeEventListener");
    const refresh = vi.fn();
    mockRefresh = refresh;
    render(<CreateProjectClient userCredits={100} />);
    await chooseFile(videoFile());
    await screen.findByText("podcast.mp4");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Enviar e processar/ }));
    });
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/dashboard"));
    expect(refresh).toHaveBeenCalled();
    // Tela de configuração some; volta o seletor de arquivo, sem processamento.
    await waitFor(() => expect(screen.queryByText("podcast.mp4")).not.toBeInTheDocument());
    expect(screen.queryByRole("button", { name: /Enviar e processar/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Arquivo de vídeo")).toBeInTheDocument();
    // beforeunload: todo listener registrado foi removido.
    const added = addSpy.mock.calls.filter((c) => c[0] === "beforeunload").length;
    const removed = removeSpy.mock.calls.filter((c) => c[0] === "beforeunload").length;
    expect(added).toBeGreaterThan(0);
    expect(removed).toBe(added);
    addSpy.mockRestore();
    removeSpy.mockRestore();
    mockRefresh = vi.fn();
  });

  it("mostra a barra de progresso e permite cancelar durante o envio", async () => {
    setupHappyPath();
    let rejectPut: (e: unknown) => void = () => {};
    vi.mocked(putFileWithProgress).mockImplementation(({ onProgress, signal }) => {
      onProgress?.(42);
      return new Promise((_, reject) => {
        rejectPut = reject;
        signal?.addEventListener("abort", () => reject(new UploadError("aborted")));
      });
    });
    render(<CreateProjectClient userCredits={100} />);
    await chooseFile(videoFile());
    await screen.findByText("podcast.mp4");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Enviar e processar/ }));
    });
    const bar = await screen.findByRole("progressbar", { name: "Progresso do envio" });
    expect(bar).toHaveAttribute("aria-valuenow", "42");
    expect(screen.getByText(/Enviando arquivo… 42%/)).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Cancelar envio" }));
    });
    expect(await screen.findByText("Envio cancelado.")).toBeInTheDocument();
    expect(confirmVideoUpload).not.toHaveBeenCalled();
    expect(mockPush).not.toHaveBeenCalled();
    void rejectPut;
  });

  it.each([
    ["prepare", () => vi.mocked(generateUploadUrl).mockResolvedValue({ success: false, signedUrl: "", key: "", uploadedFileId: "", error: "Muitas tentativas. Aguarde um minuto." }), "Muitas tentativas. Aguarde um minuto."],
    ["upload", () => vi.mocked(putFileWithProgress).mockRejectedValue(new UploadError("network")), /conexão caiu/i],
    ["confirm", () => vi.mocked(confirmVideoUpload).mockResolvedValue({ success: false, error: "O envio do arquivo não terminou. Tente de novo." }), "O envio do arquivo não terminou. Tente de novo."],
  ] as const)("erro na etapa %s aparece na tela e não navega", async (_step, arrange, expected) => {
    setupHappyPath();
    arrange();
    render(<CreateProjectClient userCredits={100} />);
    await chooseFile(videoFile());
    await screen.findByText("podcast.mp4");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Enviar e processar/ }));
    });
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(expected);
    expect(mockPush).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /Enviar e processar/ })).toBeEnabled();
  });

  describe("envio só no clique", () => {
    async function openConfig() {
      setupHappyPath();
      render(<CreateProjectClient userCredits={100} />);
      await chooseFile(videoFile());
      await screen.findByText("podcast.mp4");
    }

    it("escolher o arquivo, mexer nos campos e apertar Enter não chamam as actions; só o clique", async () => {
      await openConfig();
      fireEvent.click(screen.getByRole("radio", { name: /Manual: eu defino os cortes/ }));
      fireEvent.change(screen.getByLabelText(/^Início/), { target: { value: "00:05" } });
      const end = screen.getByLabelText(/^Fim/);
      fireEvent.change(end, { target: { value: "00:30" } });
      fireEvent.keyDown(end, { key: "Enter", code: "Enter" });
      fireEvent.keyUp(end, { key: "Enter", code: "Enter" });
      fireEvent.keyDown(screen.getByLabelText(/^Título/), { key: "Enter", code: "Enter" });
      await act(async () => {
        await Promise.resolve();
      });
      expect(generateUploadUrl).not.toHaveBeenCalled();
      expect(putFileWithProgress).not.toHaveBeenCalled();
      expect(confirmVideoUpload).not.toHaveBeenCalled();
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: /Enviar e processar/ }));
      });
      await waitFor(() => expect(confirmVideoUpload).toHaveBeenCalledTimes(1));
      expect(generateUploadUrl).toHaveBeenCalledTimes(1);
    });

    it("o botão diz que envia e há um texto explicando que o envio começa ao clicar", async () => {
      await openConfig();
      const button = screen.getByRole("button", { name: /Enviar e processar/ });
      expect(screen.queryByRole("button", { name: /Confirmar e Processar/ })).not.toBeInTheDocument();
      const note = screen.getByText(/só começa quando você clicar em/i);
      expect(button.getAttribute("aria-describedby")).toContain(note.id);
    });
  });
});
