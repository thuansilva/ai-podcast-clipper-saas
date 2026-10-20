/**
 * @vitest-environment node
 *
 * Clip.s3Key é único no banco. Um retry de step do Inngest reexecuta o mesmo
 * `createMany` com o mesmo payload: deve ser idempotente (sem P2002, sem
 * duplicar linhas).
 */
import { describe, it, expect } from "vitest";
import { db } from "~/server/db";
import { PrismaClipRepository } from "~/infrastructure/database/repositories/prisma-clip.repository";
import { useRollbackTransactionPerTest } from "../helpers/with-rollback-transaction";

describe("Clip.s3Key único (Postgres real)", () => {
  useRollbackTransactionPerTest();

  async function createUser() {
    const suffix = `${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    return db.user.create({
      data: {
        id: `user_s3u_${suffix}`,
        email: `s3u-${suffix}@example.com`,
        password: "hashedpassword123",
        credits: 100,
        reservedCredits: 0,
      },
    });
  }

  const input = (userId: string, s3Key: string, title = "Clip") => ({
    userId,
    uploadedFileId: null,
    s3Key,
    title,
    hook: null,
    viralityScore: null,
    reason: null,
    startTime: 0,
    endTime: 10,
    durationSeconds: 10,
  });

  it("o banco rejeita (P2002) criar dois Clip com o mesmo s3Key via create", async () => {
    const user = await createUser();
    const s3Key = `clips/dup-${Date.now()}.mp4`;
    await db.clip.create({ data: { userId: user.id, s3Key } });
    await expect(
      db.clip.create({ data: { userId: user.id, s3Key } }),
    ).rejects.toMatchObject({ code: "P2002" });
  });

  it("repo.createMany é idempotente: repetir o mesmo payload não duplica nem lança", async () => {
    const user = await createUser();
    const repo = new PrismaClipRepository();
    const key = `clips/retry-${Date.now()}`;
    const payload = [
      input(user.id, `${key}-a.mp4`),
      input(user.id, `${key}-b.mp4`),
    ];

    expect(await repo.createMany(payload)).toBe(2);
    await expect(repo.createMany(payload)).resolves.toBe(0);

    expect(await db.clip.count({ where: { userId: user.id } })).toBe(2);
  });

  it("createMany com skipDuplicates insere só os inéditos de um lote parcialmente repetido", async () => {
    const user = await createUser();
    const repo = new PrismaClipRepository();
    const key = `clips/partial-${Date.now()}`;
    await repo.createMany([input(user.id, `${key}-a.mp4`)]);

    const inserted = await repo.createMany([
      input(user.id, `${key}-a.mp4`),
      input(user.id, `${key}-b.mp4`),
    ]);

    expect(inserted).toBe(1);
    expect(await db.clip.count({ where: { userId: user.id } })).toBe(2);
  });
});
