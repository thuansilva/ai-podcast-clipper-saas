/**
 * Integração de UI do upload direto: `CreateProjectClient` com as Server
 * Actions REAIS (`generateUploadUrl` e `confirmVideoUpload`), use cases reais
 * e Prisma real (Postgres de teste, rollback por teste). Mockados só: auth
 * (Clerk), fila (Inngest), `next/cache`, router, o storage (gateway em
 * memória, com HEAD controlável), o PUT do navegador e a leitura de mídia
 * do <video> (jsdom não decodifica vídeo).
 *
 * Cenários (escolher arquivo → configurar → enviar → Postgres real), base
 * para um e2e futuro: mesmos rótulos/papéis que a tela expõe.
 * - Fluxo feliz: cria `UploadedFile` UPLOAD com `fileSizeBytes`, faz o PUT na
 *   URL assinada, confirma (`uploaded: true`) e dispara `process-video-events`.
 * - Corte manual digitado nos campos (a config mostra a miniatura, sem
 *   player): só o clique em "Enviar e processar" grava (manualCutsJson no
 *   Postgres real).
 * - Pós-sucesso na própria /dashboard (o router é mockado e não remonta o
 *   componente, como no Next real): a tela volta ao estado inicial da home
 *   (seletor "Arquivo de vídeo", sem "Enviar e processar"), pronta para
 *   um novo envio.
 * - Objeto ausente no storage: a confirmação falha com mensagem clara, o
 *   projeto não é enfileirado e a tela não navega.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { db } from "~/server/db";
import { useRollbackTransactionPerTest } from "../helpers/with-rollback-transaction";

const mockGetUserId = vi.fn();
vi.mock("~/infrastructure/factories/auth-factory", () => ({
  makeAuthGateway: () => ({ getUserId: mockGetUserId }),
}));

const mockInngestSend = vi.fn();
vi.mock("~/inngest/client", () => ({
  inngest: { send: (...args: unknown[]) => mockInngestSend(...args) },
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  unstable_cache: (fn: (...args: unknown[]) => unknown) => fn,
}));

const mockPush = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush, refresh: vi.fn() }),
}));

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

// Storage em memória: o PUT (mock abaixo) grava o tamanho; o HEAD lê.
const storedObjects = vi.hoisted(() => new Map<string, number>());
const presignedKeys = vi.hoisted(() => new Map<string, string>());
vi.mock("~/infrastructure/factories/storage-gateway.factory", () => ({
  createStorageGateway: () => ({
    createUploadPresignedUrl: async (key: string) => {
      const url = `https://storage.test/put/${encodeURIComponent(key)}`;
      presignedKeys.set(url, key);
      return url;
    },
    createPlayPresignedUrl: async () => "https://storage.test/play",
    deleteFile: async () => undefined,
    getObjectMetadata: async (key: string) =>
      storedObjects.has(key) ? { sizeBytes: storedObjects.get(key)!, contentType: "video/mp4" } : null,
  }),
}));

const putCalls = vi.hoisted(() => [] as { url: string; contentType: string; size: number }[]);
const putBehavior = vi.hoisted(() => ({ store: true }));
vi.mock("~/lib/upload/put-with-progress", async (orig) => {
  const actual = await orig<typeof import("~/lib/upload/put-with-progress")>();
  return {
    ...actual,
    putFileWithProgress: async ({ url, file, contentType, onProgress }: { url: string; file: File; contentType: string; onProgress?: (p: number) => void }) => {
      putCalls.push({ url, contentType, size: file.size });
      if (putBehavior.store) storedObjects.set(presignedKeys.get(url)!, file.size);
      onProgress?.(100);
    },
  };
});

vi.mock("~/lib/video-utils", () => ({
  readVideoDuration: async () => 125,
  generateVideoThumbnail: async () => "data:image/jpeg;base64,AAAA",
}));

vi.mock("~/components/ui/slider", () => ({
  Slider: ({ value, "data-testid": testId }: { value: number[]; "data-testid"?: string }) => (
    <div data-testid={testId}>
      {value.map((v, i) => (
        <span key={i} role="slider" aria-valuenow={v} />
      ))}
    </div>
  ),
}));

import { CreateProjectClient } from "~/components/dashboard/create-project-client";

const OPTIONS = {
  CLIP_MODEL: [{ id: "cm", type: "CLIP_MODEL", value: "auto", label: "Auto", order: 0, isActive: true, isDefault: true }],
  ASPECT_RATIO: [{ id: "ar", type: "ASPECT_RATIO", value: "9:16", label: "9:16", order: 0, isActive: true, isDefault: true }],
};

describe("CreateProjectClient — upload direto (Server Actions reais + Prisma real)", () => {
  useRollbackTransactionPerTest();

  async function createUser(credits = 100) {
    const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    await db.processingOption.createMany({
      data: [
        { type: "CLIP_MODEL", value: "auto", label: "Auto" },
        { type: "ASPECT_RATIO", value: "9:16", label: "9:16" },
      ],
    });
    return db.user.create({
      data: {
        id: `user_upload_ui_it_${suffix}`,
        email: `upload-ui-it-${suffix}@example.com`,
        password: "hashedpassword123",
        credits,
      },
    });
  }

  function videoFile() {
    const f = new File(["fake-bytes"], "entrevista.mp4", { type: "video/mp4" });
    Object.defineProperty(f, "size", { value: 5_000_000 });
    return f;
  }

  async function chooseFile() {
    render(<CreateProjectClient userCredits={100} options={OPTIONS as never} />);
    fireEvent.click(screen.getByRole("radio", { name: "Enviar arquivo" }));
    await act(async () => {
      fireEvent.change(screen.getByLabelText("Arquivo de vídeo"), { target: { files: [videoFile()] } });
    });
    await screen.findByText("entrevista.mp4");
  }

  async function chooseAndSubmit() {
    render(<CreateProjectClient userCredits={100} options={OPTIONS as never} />);
    fireEvent.click(screen.getByRole("radio", { name: "Enviar arquivo" }));
    await act(async () => {
      fireEvent.change(screen.getByLabelText("Arquivo de vídeo"), { target: { files: [videoFile()] } });
    });
    await screen.findByText("entrevista.mp4");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Enviar e processar/ }));
    });
  }

  afterEach(() => {
    mockInngestSend.mockReset();
    mockGetUserId.mockReset();
    mockPush.mockReset();
    storedObjects.clear();
    presignedKeys.clear();
    putCalls.length = 0;
    putBehavior.store = true;
  });

  it("fluxo feliz: cria o UploadedFile, envia para a URL assinada, confirma e enfileira o processamento", async () => {
    const user = await createUser();
    mockGetUserId.mockResolvedValue(user.id);

    await chooseAndSubmit();
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/dashboard"));

    const file = await db.uploadedFile.findFirstOrThrow({ where: { userId: user.id } });
    expect(file.sourceType).toBe("UPLOAD");
    expect(file.displayName).toBe("entrevista.mp4");
    expect(Number(file.fileSizeBytes)).toBe(5_000_000);
    expect(file.uploaded).toBe(true);
    expect(file.s3Key).toMatch(new RegExp(`^uploads/${user.id}/`));
    expect(file.thumbnailUrl).toBe("data:image/jpeg;base64,AAAA");

    expect(putCalls).toEqual([
      { url: `https://storage.test/put/${encodeURIComponent(file.s3Key)}`, contentType: "video/mp4", size: 5_000_000 },
    ]);
    expect(mockInngestSend).toHaveBeenCalledTimes(1);
    const sent = JSON.stringify(mockInngestSend.mock.calls[0]);
    expect(sent).toContain("process-video-events");
    expect(sent).toContain(file.id);
  });

  it("pós-sucesso na /dashboard: volta ao estado inicial da home, sem tela de configuração presa", async () => {
    const user = await createUser();
    mockGetUserId.mockResolvedValue(user.id);

    await chooseAndSubmit();
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/dashboard"));

    await waitFor(() => expect(screen.queryByText("entrevista.mp4")).not.toBeInTheDocument());
    expect(screen.queryByRole("button", { name: /Enviar e processar/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Arquivo de vídeo")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Enviar arquivo" })).toBeChecked();
    expect(mockInngestSend).toHaveBeenCalledTimes(1);
  });

  it("objeto ausente no storage: mostra o erro, não enfileira e não navega", async () => {
    const user = await createUser();
    mockGetUserId.mockResolvedValue(user.id);
    putBehavior.store = false;

    await chooseAndSubmit();

    expect(await screen.findByRole("alert")).toHaveTextContent("O envio do arquivo não terminou. Tente de novo.");
    expect(mockInngestSend).not.toHaveBeenCalled();
    expect(mockPush).not.toHaveBeenCalled();
    const file = await db.uploadedFile.findFirstOrThrow({ where: { userId: user.id } });
    expect(file.uploaded).toBe(false);
  });

  it("corte manual digitado nos campos: mostra a miniatura, só grava ao clicar em Enviar e processar", async () => {
    const user = await createUser();
    mockGetUserId.mockResolvedValue(user.id);

    await chooseFile();
    expect(screen.getByAltText("Miniatura do vídeo entrevista.mp4")).toHaveAttribute("src", "data:image/jpeg;base64,AAAA");
    expect(document.querySelector("video")).toBeNull();

    fireEvent.click(screen.getByRole("radio", { name: /Manual: eu defino os cortes/ }));
    fireEvent.change(screen.getByLabelText(/^Início/), { target: { value: "00:30" } });
    fireEvent.change(screen.getByLabelText(/^Fim/), { target: { value: "01:15" } });
    fireEvent.change(screen.getByLabelText(/^Título/), { target: { value: "Momento forte" } });

    // Até aqui nada foi enviado nem gravado.
    expect(putCalls).toHaveLength(0);
    expect(await db.uploadedFile.count({ where: { userId: user.id } })).toBe(0);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Enviar e processar/ }));
    });
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/dashboard"));

    const file = await db.uploadedFile.findFirstOrThrow({ where: { userId: user.id } });
    expect(file.uploaded).toBe(true);
    // O use case grava o array serializado (JSON.stringify) na coluna Json.
    const stored = typeof file.manualCutsJson === "string" ? JSON.parse(file.manualCutsJson) : file.manualCutsJson;
    expect(stored).toEqual([expect.objectContaining({ startTime: 30, endTime: 75, title: "Momento forte" })]);
    expect(mockInngestSend).toHaveBeenCalledTimes(1);
  });
});
