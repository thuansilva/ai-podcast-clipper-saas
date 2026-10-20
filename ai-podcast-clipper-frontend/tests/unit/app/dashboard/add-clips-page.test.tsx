import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { redirect } from "next/navigation";
import AddClipsToProjectPage from "~/app/dashboard/projects/[id]/add-clips/page";
import { makeAuthGateway } from "~/infrastructure/factories/auth-factory";
import { db } from "~/server/db";
import { createStorageGateway } from "~/infrastructure/factories/storage-gateway.factory";

vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    const error = new Error("NEXT_REDIRECT");
    (error as any).digest = `NEXT_REDIRECT;${url}`;
    throw error;
  }),
}));

vi.mock("~/infrastructure/factories/auth-factory", () => ({
  makeAuthGateway: vi.fn(),
}));

vi.mock("~/infrastructure/factories/storage-gateway.factory", () => ({
  createStorageGateway: vi.fn(),
}));

vi.mock("~/server/db", () => ({
  db: {
    uploadedFile: {
      findUnique: vi.fn(),
    },
    projectProcessingBatch: {
      findFirst: vi.fn(),
    },
    user: {
      findUnique: vi.fn(),
    },
  },
}));

vi.mock("~/components/dashboard/add-clips-to-project-client", () => ({
  AddClipsToProjectClient: (props: Record<string, unknown>) => (
    <div data-testid="add-clips-client">{JSON.stringify(props)}</div>
  ),
}));

const youtubeProject = {
  id: "proj-1",
  s3Key: "youtube/abc/original.mp4",
  displayName: "Meu Podcast",
  sourceType: "YOUTUBE",
  youtubeUrl: "https://www.youtube.com/watch?v=abc12345678",
  thumbnailUrl: "https://img.youtube.com/vi/abc12345678/hqdefault.jpg",
  durationSeconds: 3600,
  clips: [] as Array<{ sourceStartTime: number | null; sourceEndTime: number | null }>,
};

const getObjectMetadata = vi.fn();

const uploadProject = {
  ...youtubeProject,
  sourceType: "UPLOAD",
  youtubeUrl: null,
  s3Key: "uploads/u1/original.mp4",
  thumbnailUrl: null,
};

describe("AddClipsToProjectPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(makeAuthGateway).mockReturnValue({
      getUserId: vi.fn().mockResolvedValue("user-1"),
    } as any);
    vi.mocked(db.projectProcessingBatch.findFirst).mockResolvedValue(null);
    vi.mocked(db.user.findUnique).mockResolvedValue({ credits: 100 } as any);
    getObjectMetadata.mockResolvedValue({ sizeBytes: 1024 });
    vi.mocked(createStorageGateway).mockReturnValue({ getObjectMetadata } as any);
  });

  it("redirects to /login if user is not authenticated", async () => {
    vi.mocked(makeAuthGateway).mockReturnValue({
      getUserId: vi.fn().mockResolvedValue(null),
    } as any);

    await expect(
      AddClipsToProjectPage({ params: Promise.resolve({ id: "proj-1" }) })
    ).rejects.toThrow("NEXT_REDIRECT");
    expect(redirect).toHaveBeenCalledWith("/login");
  });

  it("redirects to /dashboard/projects if project does not exist or does not belong to user", async () => {
    vi.mocked(db.uploadedFile.findUnique).mockResolvedValue(null);

    await expect(
      AddClipsToProjectPage({ params: Promise.resolve({ id: "proj-404" }) })
    ).rejects.toThrow("NEXT_REDIRECT");
    expect(redirect).toHaveBeenCalledWith("/dashboard/projects");
  });

  it("blocks with UnsupportedAppendSourceError when a YouTube project has no youtubeUrl", async () => {
    vi.mocked(db.uploadedFile.findUnique).mockResolvedValue({
      ...youtubeProject,
      youtubeUrl: null,
    } as any);

    const result = await AddClipsToProjectPage({
      params: Promise.resolve({ id: "proj-1" }),
    });
    render(result);

    expect(
      screen.getByText(/não tem um vídeo de origem disponível/i)
    ).toBeInTheDocument();
    expect(screen.queryByTestId("add-clips-client")).not.toBeInTheDocument();
  });

  it("renders the client for an UPLOAD project while the original file still exists in storage", async () => {
    vi.mocked(db.uploadedFile.findUnique).mockResolvedValue({
      ...uploadProject,
      clips: [{ sourceStartTime: 10, sourceEndTime: 40 }],
    } as any);

    const result = await AddClipsToProjectPage({
      params: Promise.resolve({ id: "proj-1" }),
    });
    render(result);

    expect(getObjectMetadata).toHaveBeenCalledWith("uploads/u1/original.mp4");
    const props = JSON.parse(screen.getByTestId("add-clips-client").textContent || "{}");
    expect(props.projectId).toBe("proj-1");
    expect(props.youtubeUrl).toBeNull();
    expect(props.usedRanges).toEqual([{ start: 10, end: 40 }]);
  });

  it("blocks an UPLOAD project whose original file expired from storage, with a clear message", async () => {
    getObjectMetadata.mockResolvedValue(null);
    vi.mocked(db.uploadedFile.findUnique).mockResolvedValue({
      ...uploadProject,
    } as any);

    const result = await AddClipsToProjectPage({
      params: Promise.resolve({ id: "proj-1" }),
    });
    render(result);

    expect(
      screen.getByText(
        "O arquivo original expirou. Envie o vídeo de novo para fazer novos cortes."
      )
    ).toBeInTheDocument();
    expect(screen.queryByTestId("add-clips-client")).not.toBeInTheDocument();
  });

  it("blocks with LegacyClipsMissingSourceRangeError when a clip has no sourceStartTime/sourceEndTime", async () => {
    vi.mocked(db.uploadedFile.findUnique).mockResolvedValue({
      ...youtubeProject,
      clips: [{ sourceStartTime: null, sourceEndTime: null }],
    } as any);

    const result = await AddClipsToProjectPage({
      params: Promise.resolve({ id: "proj-1" }),
    });
    render(result);

    expect(
      screen.getByText(/clipes antigos sem o tempo original registrado/i)
    ).toBeInTheDocument();
    expect(screen.queryByTestId("add-clips-client")).not.toBeInTheDocument();
  });

  it("blocks with ProjectBatchInProgressError when there is an active batch", async () => {
    vi.mocked(db.uploadedFile.findUnique).mockResolvedValue({
      ...youtubeProject,
    } as any);
    vi.mocked(db.projectProcessingBatch.findFirst).mockResolvedValue({
      id: "batch-1",
      status: "processing",
    } as any);

    const result = await AddClipsToProjectPage({
      params: Promise.resolve({ id: "proj-1" }),
    });
    render(result);

    expect(
      screen.getByText(/já tem um processamento em andamento/i)
    ).toBeInTheDocument();
    expect(screen.queryByTestId("add-clips-client")).not.toBeInTheDocument();
  });

  it("renders AddClipsToProjectClient with the used ranges and credits when nothing blocks the append", async () => {
    vi.mocked(db.uploadedFile.findUnique).mockResolvedValue({
      ...youtubeProject,
      clips: [{ sourceStartTime: 10, sourceEndTime: 40 }],
    } as any);
    vi.mocked(db.user.findUnique).mockResolvedValue({ credits: 42 } as any);

    const result = await AddClipsToProjectPage({
      params: Promise.resolve({ id: "proj-1" }),
    });
    render(result);

    const client = screen.getByTestId("add-clips-client");
    const props = JSON.parse(client.textContent || "{}");
    expect(props.projectId).toBe("proj-1");
    expect(props.youtubeUrl).toBe(youtubeProject.youtubeUrl);
    expect(props.thumbnailUrl).toBe(youtubeProject.thumbnailUrl);
    expect(props.usedRanges).toEqual([{ start: 10, end: 40 }]);
    expect(props.userCredits).toBe(42);
  });
});
