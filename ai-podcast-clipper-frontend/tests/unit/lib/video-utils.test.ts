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

  /** RGBA de 2x2 pixels com o mesmo cinza em todos. */
  const gray = (v: number) => ({ data: new Uint8ClampedArray(Array.from({ length: 16 }, (_, i) => (i % 4 === 3 ? 255 : v))) });

  function thumbSetup(brightness: number[]) {
    URL.createObjectURL = vi.fn(() => "blob:x");
    URL.revokeObjectURL = vi.fn();
    const v = fakeVideo({ duration: 10, videoWidth: 640, videoHeight: 360 });
    const times: number[] = [];
    let currentTime = 0;
    Object.defineProperty(v.el, "currentTime", {
      get: () => currentTime,
      set: (t: number) => {
        currentTime = t;
        times.push(t);
      },
    });
    let frame = 0;
    const getImageData = vi.fn(() => gray(brightness[Math.min(frame++, brightness.length - 1)]!));
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => ({ drawImage: vi.fn(), getImageData }),
      toDataURL: vi.fn(() => "data:image/jpeg;base64,AAAA"),
    };
    stubCreateElement(v.el, canvas);
    return { v, times, canvas };
  }

  it("generateVideoThumbnail pula quadros escuros e fica com o primeiro claro", async () => {
    const { v, times, canvas } = thumbSetup([2, 5, 120]);
    const p = generateVideoThumbnail(file);
    v.fire("loadeddata");
    v.fire("seeked");
    v.fire("seeked");
    v.fire("seeked");
    await expect(p).resolves.toBe("data:image/jpeg;base64,AAAA");
    // 10% da duração (1s), depois 25% e 50%.
    expect(times).toEqual([1, 2.5, 5]);
    expect(canvas.toDataURL).toHaveBeenCalled();
  });

  it("generateVideoThumbnail limita o primeiro instante a 30s em vídeos longos", async () => {
    URL.createObjectURL = vi.fn(() => "blob:x");
    URL.revokeObjectURL = vi.fn();
    const v = fakeVideo({ duration: 7200, videoWidth: 640, videoHeight: 360 });
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => ({ drawImage: vi.fn(), getImageData: () => gray(120) }),
      toDataURL: () => "data:image/jpeg;base64,AAAA",
    };
    stubCreateElement(v.el, canvas);
    const p = generateVideoThumbnail(file);
    v.fire("loadeddata");
    expect(v.el.currentTime).toBe(30);
    v.fire("seeked");
    await p;
  });

  it("generateVideoThumbnail usa o último quadro tentado se todos forem escuros", async () => {
    const { v, times } = thumbSetup([0]);
    const p = generateVideoThumbnail(file);
    v.fire("loadeddata");
    for (let i = 0; i < 6; i++) v.fire("seeked");
    await expect(p).resolves.toBe("data:image/jpeg;base64,AAAA");
    expect(times).toEqual([1, 2.5, 5, 7.5]);
  });
});
