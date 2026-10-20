import { afterEach, describe, expect, it, vi } from "vitest";
import { generateVideoThumbnail, readVideoDuration } from "~/lib/video-utils";

/** <video> falso: guarda listeners para o teste disparar os eventos. */
function fakeVideo(props: { duration?: number; videoWidth?: number; videoHeight?: number }) {
  const listeners: Record<string, () => void> = {};
  const el = {
    ...props,
    currentTime: 0,
    muted: false,
    playsInline: false,
    preload: "",
    src: "",
    addEventListener: (name: string, fn: () => void) => {
      listeners[name] = fn;
    },
    load: vi.fn(),
    remove: vi.fn(),
    removeAttribute: vi.fn(),
  };
  return { el, fire: (name: string) => listeners[name]?.() };
}

function stubCreateElement(video: object, canvas?: object) {
  const real = document.createElement.bind(document);
  return vi.spyOn(document, "createElement").mockImplementation((tag: string) => {
    if (tag === "video") return video as HTMLVideoElement;
    if (tag === "canvas" && canvas) return canvas as HTMLCanvasElement;
    return real(tag);
  });
}

const file = new File(["x"], "a.mp4", { type: "video/mp4" });

describe("video-utils", () => {
  afterEach(() => vi.restoreAllMocks());

  it("readVideoDuration devolve a duração lida dos metadados", async () => {
    URL.createObjectURL = vi.fn(() => "blob:x");
    URL.revokeObjectURL = vi.fn();
    const v = fakeVideo({ duration: 125.4 });
    stubCreateElement(v.el);
    const p = readVideoDuration(file);
    v.fire("loadedmetadata");
    await expect(p).resolves.toBe(125.4);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:x");
  });

  it("readVideoDuration devolve null quando o navegador não lê o vídeo", async () => {
    URL.createObjectURL = vi.fn(() => "blob:x");
    URL.revokeObjectURL = vi.fn();
    const v = fakeVideo({ duration: Number.NaN });
    stubCreateElement(v.el);
    const p = readVideoDuration(file);
    v.fire("error");
    await expect(p).resolves.toBeNull();
  });

  it("generateVideoThumbnail desenha no máximo em 480 px de largura", async () => {
    URL.createObjectURL = vi.fn(() => "blob:x");
    URL.revokeObjectURL = vi.fn();
    const v = fakeVideo({ duration: 10, videoWidth: 1920, videoHeight: 1080 });
    const drawImage = vi.fn();
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => ({ drawImage }),
      toDataURL: vi.fn(() => "data:image/jpeg;base64,AAAA"),
    };
    stubCreateElement(v.el, canvas);
    const p = generateVideoThumbnail(file);
    v.fire("loadeddata");
    v.fire("seeked");
    await expect(p).resolves.toBe("data:image/jpeg;base64,AAAA");
    expect(canvas.width).toBe(480);
    expect(canvas.height).toBe(270);
    expect(drawImage).toHaveBeenCalledWith(v.el, 0, 0, 480, 270);
  });
});
