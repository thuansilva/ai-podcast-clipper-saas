import { describe, expect, it } from "vitest";
import {
  MAX_THUMBNAIL_DATA_URL_LENGTH,
  MAX_VIDEO_UPLOAD_SIZE_BYTES,
} from "~/domain/schemas/generate-upload-url.schema";
import {
  fitThumbnailDataUrl,
  resolveVideoContentType,
  thumbnailSize,
  validateVideoFile,
} from "~/lib/upload/video-file";

function fileOf(name: string, type: string, size = 10): File {
  const f = new File(["x"], name, { type });
  Object.defineProperty(f, "size", { value: size });
  return f;
}

describe("resolveVideoContentType", () => {
  it("usa o tipo do navegador quando é um vídeo permitido", () => {
    expect(resolveVideoContentType(fileOf("a.mp4", "video/mp4"))).toBe("video/mp4");
  });
  it("cai para a extensão quando o navegador não informa o tipo (ex.: .mkv)", () => {
    expect(resolveVideoContentType(fileOf("a.MKV", ""))).toBe("video/x-matroska");
    expect(resolveVideoContentType(fileOf("a.mov", ""))).toBe("video/quicktime");
  });
  it("recusa o que não é vídeo", () => {
    expect(resolveVideoContentType(fileOf("a.pdf", "application/pdf"))).toBeNull();
    expect(resolveVideoContentType(fileOf("a", ""))).toBeNull();
  });
});

describe("validateVideoFile", () => {
  it("aceita vídeo dentro do limite", () => {
    expect(validateVideoFile(fileOf("a.mp4", "video/mp4", 1000))).toBeNull();
  });
  it("recusa tipo não suportado", () => {
    expect(validateVideoFile(fileOf("a.png", "image/png"))).toMatch(/tipo de arquivo/i);
  });
  it("recusa arquivo vazio", () => {
    expect(validateVideoFile(fileOf("a.mp4", "video/mp4", 0))).toMatch(/vazio/i);
  });
  it("recusa acima de 2 GB", () => {
    expect(validateVideoFile(fileOf("a.mp4", "video/mp4", MAX_VIDEO_UPLOAD_SIZE_BYTES + 1))).toMatch(/2 GB/);
  });
});

describe("thumbnailSize", () => {
  it("reduz para no máximo 480 px de largura mantendo a proporção", () => {
    expect(thumbnailSize(1920, 1080)).toEqual({ width: 480, height: 270 });
  });
  it("não aumenta vídeo pequeno", () => {
    expect(thumbnailSize(320, 240)).toEqual({ width: 320, height: 240 });
  });
  it("vídeo vertical também respeita 480 px de largura", () => {
    expect(thumbnailSize(1080, 1920)).toEqual({ width: 480, height: 853 });
  });
});

describe("fitThumbnailDataUrl", () => {
  it("usa a primeira qualidade que cabe no teto", () => {
    const encode = (q: number) => "data:image/jpeg;base64," + "a".repeat(q > 0.6 ? MAX_THUMBNAIL_DATA_URL_LENGTH : 10);
    expect(fitThumbnailDataUrl(encode)).toBe("data:image/jpeg;base64,aaaaaaaaaa");
  });
  it("devolve null se nenhuma qualidade couber", () => {
    expect(fitThumbnailDataUrl(() => "data:image/jpeg;base64," + "a".repeat(MAX_THUMBNAIL_DATA_URL_LENGTH))).toBeNull();
  });
  it("devolve null quando o canvas não gera JPEG", () => {
    expect(fitThumbnailDataUrl(() => "data:,")).toBeNull();
  });
});
