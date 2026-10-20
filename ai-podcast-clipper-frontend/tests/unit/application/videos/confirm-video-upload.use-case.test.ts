import { describe, it, expect, beforeEach } from "vitest";
import { ConfirmVideoUploadUseCase } from "~/application/use-cases/videos/confirm-video-upload.use-case";
import { InMemoryUploadedFileRepository } from "../../../mocks/in-memory-uploaded-file-repository";
import { InMemoryQueueGateway } from "../../../mocks/in-memory-queue-gateway";
import { InMemoryStorageGateway } from "../../../mocks/in-memory-storage-gateway";
import { NotFoundError } from "~/domain/errors/not-found-error";
import { UnauthorizedError } from "~/domain/errors/unauthorized-error";
import { DomainError } from "~/domain/errors/domain-error";
import { UploadNotCompletedError } from "~/domain/errors/upload-not-completed-error";
import { UploadSizeMismatchError } from "~/domain/errors/upload-size-mismatch-error";

const USER = "user-1";
const SIZE = 10 * 1024 * 1024;

describe("ConfirmVideoUploadUseCase", () => {
  let files: InMemoryUploadedFileRepository;
  let queue: InMemoryQueueGateway;
  let storage: InMemoryStorageGateway;
  let useCase: ConfirmVideoUploadUseCase;

  beforeEach(() => {
    files = new InMemoryUploadedFileRepository();
    queue = new InMemoryQueueGateway();
    storage = new InMemoryStorageGateway();
    useCase = new ConfirmVideoUploadUseCase(files, storage, queue);
  });

  async function pendingUpload(overrides: Partial<Parameters<typeof files.create>[0]> = {}) {
    return files.create({
      userId: USER,
      s3Key: `uploads/${USER}/0b1c9e5e-3f5a-4d7e-9a43-1f2e3d4c5b6a/ep1.mp4`,
      sourceType: "UPLOAD",
      uploaded: false,
      fileSizeBytes: SIZE,
      ...overrides,
    });
  }

  it("arquivo inexistente → NotFoundError", async () => {
    await expect(useCase.execute({ uploadedFileId: "nope", userId: USER })).rejects.toThrow(
      NotFoundError,
    );
  });

  it("arquivo de outro usuário → UnauthorizedError e nenhum evento (IDOR)", async () => {
    const file = await pendingUpload();
    storage.putObject(file.s3Key, SIZE);
    await expect(useCase.execute({ uploadedFileId: file.id, userId: "attacker" })).rejects.toThrow(
      UnauthorizedError,
    );
    expect(queue.sentEvents).toHaveLength(0);
  });

  it("projeto que não é upload → DomainError e nenhum evento", async () => {
    const file = await pendingUpload({ sourceType: "YOUTUBE" });
    storage.putObject(file.s3Key, SIZE);
    await expect(useCase.execute({ uploadedFileId: file.id, userId: USER })).rejects.toThrow(
      DomainError,
    );
    expect(queue.sentEvents).toHaveLength(0);
  });

  it("objeto ainda não existe no storage → UploadNotCompletedError", async () => {
    const file = await pendingUpload();
    await expect(useCase.execute({ uploadedFileId: file.id, userId: USER })).rejects.toThrow(
      UploadNotCompletedError,
    );
    expect(queue.sentEvents).toHaveLength(0);
    expect((await files.findById(file.id))?.uploaded).toBe(false);
  });

  it("tamanho no storage diferente do declarado → UploadSizeMismatchError", async () => {
    const file = await pendingUpload();
    storage.putObject(file.s3Key, SIZE + 1);
    await expect(useCase.execute({ uploadedFileId: file.id, userId: USER })).rejects.toThrow(
      UploadSizeMismatchError,
    );
    expect(queue.sentEvents).toHaveLength(0);
  });

  it("registro sem tamanho declarado (legado) → UploadSizeMismatchError, nunca confia no objeto", async () => {
    const file = await pendingUpload({ fileSizeBytes: null });
    storage.putObject(file.s3Key, SIZE);
    await expect(useCase.execute({ uploadedFileId: file.id, userId: USER })).rejects.toThrow(
      UploadSizeMismatchError,
    );
  });

  it("upload válido: grava as opções, envia o evento com id idempotente e marca uploaded", async () => {
    const file = await pendingUpload();
    storage.putObject(file.s3Key, SIZE);

    const result = await useCase.execute({
      uploadedFileId: file.id,
      userId: USER,
      preset: "HORMOZI",
      mode: "auto",
      sliceStartTime: 30,
      sliceEndTime: 300,
      genre: "podcast",
      clipModel: "auto",
      aspectRatio: "9:16",
      autoZoom: true,
    });

    expect(result).toEqual({ success: true, triggered: true, uploadedFileId: file.id });
    expect(queue.sentEvents).toEqual([
      {
        uploadedFileId: file.id,
        userId: USER,
        preset: "HORMOZI",
        mode: "auto",
        manualCuts: undefined,
        eventId: `confirm-upload-${file.id}`,
      },
    ]);
    const saved = await files.findById(file.id);
    expect(saved).toMatchObject({
      uploaded: true,
      sliceStartTime: 30,
      sliceEndTime: 300,
      genre: "podcast",
      clipModel: "auto",
      aspectRatio: "9:16",
      autoZoom: true,
      subtitlePreset: "HORMOZI",
    });
  });

  it("modo manual: persiste manualCutsJson (para retry e rótulo de corte manual)", async () => {
    const file = await pendingUpload();
    storage.putObject(file.s3Key, SIZE);
    const manualCuts = [{ startTime: 10, endTime: 40, title: "Gancho" }];

    await useCase.execute({ uploadedFileId: file.id, userId: USER, mode: "manual", manualCuts });

    expect(queue.sentEvents[0]).toMatchObject({ mode: "manual", manualCuts });
    expect((await files.findById(file.id))?.manualCutsJson).toBe(JSON.stringify(manualCuts));
  });

  it("já confirmado: idempotente, não envia de novo", async () => {
    const file = await pendingUpload({ uploaded: true });
    storage.putObject(file.s3Key, SIZE);
    const result = await useCase.execute({ uploadedFileId: file.id, userId: USER });
    expect(result).toEqual({ success: true, triggered: false, uploadedFileId: file.id });
    expect(queue.sentEvents).toHaveLength(0);
  });
});
