import { describe, it, expect } from "vitest";
import { confirmVideoUploadSchema } from "~/domain/schemas/confirm-video-upload.schema";
import { importYouTubeVideoSchema } from "~/domain/schemas/import-youtube-video.schema";

const base = { uploadedFileId: "cmvdzi8s20001ubuf81po5h05" };

describe("confirmVideoUploadSchema", () => {
  it("aceita só o id (opções são opcionais, como no YouTube)", () => {
    expect(confirmVideoUploadSchema.safeParse(base).success).toBe(true);
  });

  it("aceita as mesmas opções do projeto do YouTube", () => {
    const parsed = confirmVideoUploadSchema.safeParse({
      ...base,
      preset: "HORMOZI",
      mode: "auto",
      sliceStartTime: 0,
      sliceEndTime: 300,
      genre: "podcast",
      clipModel: "auto",
      aspectRatio: "9:16",
      autoZoom: true,
    });
    expect(parsed.success).toBe(true);
  });

  it.each([
    ["id vazio", { uploadedFileId: "" }],
    ["id com caractere inválido", { uploadedFileId: "../etc/passwd" }],
    ["preset fora da allowlist (chega ao backend)", { ...base, preset: "; rm -rf /" }],
    ["modo desconhecido", { ...base, mode: "sabotage" }],
    ["slice negativo", { ...base, sliceStartTime: -1 }],
    ["corte manual com fim antes do início", { ...base, mode: "manual", manualCuts: [{ startTime: 40, endTime: 10 }] }],
    ["campo extra (ex.: duração vinda do navegador)", { ...base, durationSeconds: 1 }],
  ])("recusa %s", (_label, payload) => {
    expect(confirmVideoUploadSchema.safeParse(payload).success).toBe(false);
  });

  it("YouTube e upload compartilham a mesma regra de opções (preset fora da allowlist recusado nos dois)", () => {
    expect(importYouTubeVideoSchema.safeParse({ url: "https://youtu.be/x", preset: "X" }).success).toBe(false);
    expect(confirmVideoUploadSchema.safeParse({ ...base, preset: "X" }).success).toBe(false);
  });
});
