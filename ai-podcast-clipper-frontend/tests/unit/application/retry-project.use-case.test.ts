import { describe, it, expect, beforeEach } from "vitest";
import { RetryProjectUseCase } from "~/application/use-cases/retry-project.use-case";
import { InMemoryUploadedFileRepository } from "../../mocks/in-memory-uploaded-file-repository";
import { InMemoryClipRepository } from "../../mocks/in-memory-clip-repository";
import { InMemoryQueueGateway } from "../../mocks/in-memory-queue-gateway";
import { InMemoryStorageGateway } from "../../mocks/in-memory-storage-gateway";
import { UploadSourceExpiredError } from "~/domain/errors/upload-source-expired-error";
import { NotFoundError } from "~/domain/errors/not-found-error";
import { UnauthorizedError } from "~/domain/errors/unauthorized-error";

describe("RetryProjectUseCase", () => {
  let uploadedFileRepository: InMemoryUploadedFileRepository;
  let clipRepository: InMemoryClipRepository;
  let queueGateway: InMemoryQueueGateway;
  let storageGateway: InMemoryStorageGateway;
  let useCase: RetryProjectUseCase;

  beforeEach(() => {
    uploadedFileRepository = new InMemoryUploadedFileRepository();
    clipRepository = new InMemoryClipRepository();
    queueGateway = new InMemoryQueueGateway();
    storageGateway = new InMemoryStorageGateway();
    // Os cenários abaixo não tratam de expiração do arquivo de upload: o
    // objeto de origem existe no storage. A expiração tem teste próprio.
    storageGateway.assumeObjectsExist = true;
    useCase = new RetryProjectUseCase(
      uploadedFileRepository,
      queueGateway,
      clipRepository,
      storageGateway
    );
  });

  it("projeto de UPLOAD cujo arquivo de origem expirou (uploads/ dura 1 dia) → erro claro, nada muda", async () => {
    storageGateway.assumeObjectsExist = false;
    const project = await uploadedFileRepository.create({
      userId: "user-1",
      s3Key: "uploads/user-1/0b1c9e5e-3f5a-4d7e-9a43-1f2e3d4c5b6a/ep1.mp4",
      sourceType: "UPLOAD",
      status: "failed",
    });

    await expect(
      useCase.execute({ projectId: project.id, userId: "user-1" })
    ).rejects.toThrow(UploadSourceExpiredError);

    expect(queueGateway.sentEvents).toHaveLength(0);
    expect((await uploadedFileRepository.findById(project.id))?.status).toBe("failed");
  });

  it("projeto do YouTube não consulta o storage (o vídeo é baixado de novo)", async () => {
    storageGateway.assumeObjectsExist = false;
    const project = await uploadedFileRepository.create({
      userId: "user-1",
      s3Key: "youtube/0b1c9e5e-3f5a-4d7e-9a43-1f2e3d4c5b6a/original.mp4",
      sourceType: "YOUTUBE",
      status: "failed",
    });

    await useCase.execute({ projectId: project.id, userId: "user-1" });

    expect(queueGateway.sentEvents).toHaveLength(1);
  });

  it("deve lançar NotFoundError se o projeto não existir", async () => {
    await expect(
      useCase.execute({
        projectId: "non-existent-project",
        userId: "user-1",
      })
    ).rejects.toThrow(NotFoundError);
  });

  it("deve lançar UnauthorizedError se o userId não for o dono do projeto (IDOR)", async () => {
    const project = await uploadedFileRepository.create({
      userId: "user-1",
      s3Key: "test.mp4",
      sourceType: "UPLOAD",
      status: "failed",
    });

    await expect(
      useCase.execute({
        projectId: project.id,
        userId: "attacker-user",
      })
    ).rejects.toThrow(UnauthorizedError);

    expect(queueGateway.sentEvents).toHaveLength(0);
  });

  it("deve resetar o status para 'queued' e limpar a errorMessage", async () => {
    const project = await uploadedFileRepository.create({
      userId: "user-1",
      s3Key: "test.mp4",
      sourceType: "UPLOAD",
      status: "failed",
    });
    await uploadedFileRepository.update(project.id, {
      status: "failed",
      errorMessage: "deu ruim",
    });

    await useCase.execute({ projectId: project.id, userId: "user-1" });

    const updated = await uploadedFileRepository.findById(project.id);
    expect(updated?.status).toBe("queued");
    expect(updated?.errorMessage).toBeNull();
  });

  it("deve aplicar os updates opcionais (subtitlePreset, clipModel, aspectRatio, autoZoom, sliceStartTime, sliceEndTime)", async () => {
    const project = await uploadedFileRepository.create({
      userId: "user-1",
      s3Key: "test.mp4",
      sourceType: "UPLOAD",
      status: "failed",
    });

    await useCase.execute({
      projectId: project.id,
      userId: "user-1",
      updates: {
        subtitlePreset: "MRBEAST",
        clipModel: "manual",
        aspectRatio: "9:16",
        autoZoom: true,
        sliceStartTime: 5,
        sliceEndTime: 120,
      },
    });

    const updated = await uploadedFileRepository.findById(project.id);
    expect(updated?.subtitlePreset).toBe("MRBEAST");
    expect(updated?.clipModel).toBe("manual");
    expect(updated?.aspectRatio).toBe("9:16");
    expect(updated?.autoZoom).toBe(true);
    expect(updated?.sliceStartTime).toBe(5);
    expect(updated?.sliceEndTime).toBe(120);
  });

  it("deve deletar os clips antigos do projeto antes de reenfileirar", async () => {
    const project = await uploadedFileRepository.create({
      userId: "user-1",
      s3Key: "test.mp4",
      sourceType: "UPLOAD",
      status: "failed",
    });

    await clipRepository.createMany([
      {
        userId: "user-1",
        uploadedFileId: project.id,
        s3Key: "clip-1.mp4",
        title: "Clip 1",
        startTime: 0,
        endTime: 10,
        durationSeconds: 10,
      },
    ]);
    // Clip de outro projeto não deve ser afetado
    await clipRepository.createMany([
      {
        userId: "user-1",
        uploadedFileId: "other-project",
        s3Key: "clip-2.mp4",
        title: "Clip 2",
        startTime: 0,
        endTime: 10,
        durationSeconds: 10,
      },
    ]);

    expect(await clipRepository.findByUploadedFileId(project.id)).toHaveLength(1);

    await useCase.execute({ projectId: project.id, userId: "user-1" });

    expect(await clipRepository.findByUploadedFileId(project.id)).toHaveLength(0);
    expect(await clipRepository.findByUploadedFileId("other-project")).toHaveLength(1);
  });

  it("deve enviar o evento ao queueGateway usando o preset/mode default quando não há updates", async () => {
    const project = await uploadedFileRepository.create({
      userId: "user-1",
      s3Key: "test.mp4",
      sourceType: "UPLOAD",
      status: "failed",
    });

    await useCase.execute({ projectId: project.id, userId: "user-1" });

    expect(queueGateway.sentEvents).toHaveLength(1);
    expect(queueGateway.sentEvents[0]).toEqual({
      uploadedFileId: project.id,
      userId: "user-1",
      preset: "HORMOZI",
      mode: "auto",
      manualCuts: undefined,
    });
  });

  it("deve montar o evento a partir dos updates (preset/mode/manualCuts persistidos)", async () => {
    const project = await uploadedFileRepository.create({
      userId: "user-1",
      s3Key: "test.mp4",
      sourceType: "UPLOAD",
      status: "failed",
    });

    // `clipModel` nunca assume o valor "manual" na realidade (só "auto"/"face_focus",
    // opção de LAYOUT) — o modo manual é sinalizado exclusivamente por `manualCutsJson`
    // (D6), por isso não é setado em `updates` aqui.
    const manualCuts = [{ id: "cut-1", title: "Corte 1", startTime: 10, endTime: 30 }];
    await uploadedFileRepository.update(project.id, {
      manualCutsJson: JSON.stringify(manualCuts),
    });

    await useCase.execute({
      projectId: project.id,
      userId: "user-1",
      updates: {
        subtitlePreset: "MRBEAST",
      },
    });

    expect(queueGateway.sentEvents).toHaveLength(1);
    expect(queueGateway.sentEvents[0]).toEqual({
      uploadedFileId: project.id,
      userId: "user-1",
      preset: "MRBEAST",
      mode: "manual",
      manualCuts,
    });
  });

  describe("normalização de subtitlePreset legado (item MÉDIO do checklist go-live)", () => {
    it("deve cair no fallback 'HORMOZI' quando o preset salvo é legado/fora da allowlist e o retry não troca o preset", async () => {
      const project = await uploadedFileRepository.create({
        userId: "user-1",
        s3Key: "test.mp4",
        sourceType: "UPLOAD",
        status: "failed",
        subtitlePreset: "FOO_LEGADO",
      });

      await useCase.execute({ projectId: project.id, userId: "user-1" });

      expect(queueGateway.sentEvents).toHaveLength(1);
      expect(queueGateway.sentEvents[0]!.preset).toBe("HORMOZI");

      // Corrige o dado legado de volta no banco, para o dashboard parar de
      // mostrar um preset que não existe mais e o projeto não cair nesse
      // caminho de novo em retries futuros.
      const updated = await uploadedFileRepository.findById(project.id);
      expect(updated?.subtitlePreset).toBe("HORMOZI");
    });

    it("deve preservar o preset salvo quando ele já pertence à allowlist atual (ex.: NEON)", async () => {
      const project = await uploadedFileRepository.create({
        userId: "user-1",
        s3Key: "test.mp4",
        sourceType: "UPLOAD",
        status: "failed",
        subtitlePreset: "NEON",
      });

      await useCase.execute({ projectId: project.id, userId: "user-1" });

      expect(queueGateway.sentEvents[0]!.preset).toBe("NEON");
      const updated = await uploadedFileRepository.findById(project.id);
      expect(updated?.subtitlePreset).toBe("NEON");
    });

    it("deve preservar o preset salvo quando ele é 'NONE' (também pertence à allowlist)", async () => {
      const project = await uploadedFileRepository.create({
        userId: "user-1",
        s3Key: "test.mp4",
        sourceType: "UPLOAD",
        status: "failed",
        subtitlePreset: "NONE",
      });

      await useCase.execute({ projectId: project.id, userId: "user-1" });

      expect(queueGateway.sentEvents[0]!.preset).toBe("NONE");
      const updated = await uploadedFileRepository.findById(project.id);
      expect(updated?.subtitlePreset).toBe("NONE");
    });

    it("deve continuar caindo no fallback 'HORMOZI' quando o preset salvo é null (regressão)", async () => {
      const project = await uploadedFileRepository.create({
        userId: "user-1",
        s3Key: "test.mp4",
        sourceType: "UPLOAD",
        status: "failed",
        subtitlePreset: null,
      });

      await useCase.execute({ projectId: project.id, userId: "user-1" });

      expect(queueGateway.sentEvents[0]!.preset).toBe("HORMOZI");
    });

    it("deve continuar caindo no fallback 'HORMOZI' quando o preset salvo é string vazia (regressão)", async () => {
      const project = await uploadedFileRepository.create({
        userId: "user-1",
        s3Key: "test.mp4",
        sourceType: "UPLOAD",
        status: "failed",
        subtitlePreset: "",
      });

      await useCase.execute({ projectId: project.id, userId: "user-1" });

      expect(queueGateway.sentEvents[0]!.preset).toBe("HORMOZI");
    });

    it("deve usar o novo valor normalmente quando o retry troca o preset explicitamente (updates.subtitlePreset válido), mesmo partindo de um preset legado salvo", async () => {
      const project = await uploadedFileRepository.create({
        userId: "user-1",
        s3Key: "test.mp4",
        sourceType: "UPLOAD",
        status: "failed",
        subtitlePreset: "FOO_LEGADO",
      });

      await useCase.execute({
        projectId: project.id,
        userId: "user-1",
        updates: { subtitlePreset: "GAMER" },
      });

      expect(queueGateway.sentEvents[0]!.preset).toBe("GAMER");
      const updated = await uploadedFileRepository.findById(project.id);
      expect(updated?.subtitlePreset).toBe("GAMER");
    });
  });

  describe("regressão do BLOCKER de corte manual no retry (Fase 1 — TDD red)", () => {
    it("deve reenfileirar em modo manual quando há cortes salvos em manualCutsJson, sem nenhum update (clipModel nulo)", async () => {
      const project = await uploadedFileRepository.create({
        userId: "user-1",
        s3Key: "test.mp4",
        sourceType: "UPLOAD",
        status: "failed",
      });

      const manualCuts = [{ id: "cut-1", title: "Corte 1", startTime: 10, endTime: 30 }];
      await uploadedFileRepository.update(project.id, {
        manualCutsJson: JSON.stringify(manualCuts),
      });

      await useCase.execute({ projectId: project.id, userId: "user-1" });

      expect(queueGateway.sentEvents).toHaveLength(1);
      expect(queueGateway.sentEvents[0]).toEqual({
        uploadedFileId: project.id,
        userId: "user-1",
        preset: "HORMOZI",
        mode: "manual",
        manualCuts,
      });
    });

    it("deve preservar o modo manual no retry quando o usuário altera apenas o layout (clipModel 'face_focus')", async () => {
      const project = await uploadedFileRepository.create({
        userId: "user-1",
        s3Key: "test.mp4",
        sourceType: "UPLOAD",
        status: "failed",
      });

      const manualCuts = [{ id: "cut-1", title: "Corte 1", startTime: 10, endTime: 30 }];
      await uploadedFileRepository.update(project.id, {
        manualCutsJson: JSON.stringify(manualCuts),
      });

      await useCase.execute({
        projectId: project.id,
        userId: "user-1",
        updates: { clipModel: "face_focus" },
      });

      expect(queueGateway.sentEvents).toHaveLength(1);
      expect(queueGateway.sentEvents[0]!.mode).toBe("manual");
      expect(queueGateway.sentEvents[0]!.manualCuts).toEqual(manualCuts);
    });
  });
});
