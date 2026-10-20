import { fitThumbnailDataUrl, thumbnailSize } from "~/lib/upload/video-file";

/**
 * Duração (segundos) lida dos metadados do arquivo no navegador. Serve só
 * para exibir e estimar créditos: a cobrança usa a duração medida no
 * servidor (`probe_video`). `null` quando o navegador não lê o vídeo.
 */
export function readVideoDuration(file: File): Promise<number | null> {
  return new Promise((resolve) => {
    try {
      const video = document.createElement("video");
      const url = URL.createObjectURL(file);
      const finish = (value: number | null) => {
        URL.revokeObjectURL(url);
        video.removeAttribute("src");
        resolve(value);
      };
      video.addEventListener("loadedmetadata", () => {
        const d = video.duration;
        finish(Number.isFinite(d) && d > 0 ? d : null);
      });
      video.addEventListener("error", () => finish(null));
      video.preload = "metadata";
      video.muted = true;
      video.src = url;
      video.load();
    } catch {
      resolve(null);
    }
  });
}

/** Brilho médio (0-255) abaixo do qual o quadro é considerado "preto". */
const MIN_THUMBNAIL_BRIGHTNESS = 24;
const MAX_FIRST_FRAME_SECONDS = 30;

/** Instantes candidatos: 10% da duração (máx. 30s), depois 25%, 50% e 75%. */
export function thumbnailCandidateTimes(duration: number): number[] {
  const times = [
    Math.min(duration * 0.1, MAX_FIRST_FRAME_SECONDS),
    duration * 0.25,
    duration * 0.5,
    duration * 0.75,
  ];
  return times.filter((t, i) => i === 0 || t > (times[i - 1] ?? 0));
}

/** Luminância média (0-255) do canvas; `null` se não der para medir. */
function averageBrightness(ctx: CanvasRenderingContext2D, w: number, h: number): number | null {
  try {
    const { data } = ctx.getImageData(0, 0, w, h);
    let sum = 0;
    let count = 0;
    // Amostra a cada 4º pixel: suficiente para detectar quadro preto.
    for (let i = 0; i + 2 < data.length; i += 16) {
      sum += 0.2126 * data[i]! + 0.7152 * data[i + 1]! + 0.0722 * data[i + 2]!;
      count++;
    }
    return count ? sum / count : null;
  } catch {
    return null;
  }
}

/**
 * Miniatura JPEG em data URL, reduzida para no máximo 480 px de largura e
 * dentro do teto do schema (`MAX_THUMBNAIL_DATA_URL_LENGTH`). Fica no banco
 * porque `uploads/` expira em 1 dia. Podcasts costumam abrir com preto/fade,
 * então tenta alguns instantes e fica com o primeiro quadro que não seja
 * escuro (se todos forem, usa o último tentado). `null` se não der para gerar.
 */
export async function generateVideoThumbnail(file: File): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      const video = document.createElement("video");
      const url = URL.createObjectURL(file);
      let finished = false;

      const cleanup = () => {
        URL.revokeObjectURL(url);
        video.remove();
      };
      const finish = (value: string | null) => {
        if (finished) return;
        finished = true;
        cleanup();
        resolve(value);
      };

      let times: number[] = [];
      let attempt = 0;

      video.addEventListener("loadeddata", () => {
        times = thumbnailCandidateTimes(video.duration);
        video.currentTime = times[0] ?? 0;
      });

      video.addEventListener("seeked", () => {
        if (finished) return;
        try {
          const { width, height } = thumbnailSize(video.videoWidth, video.videoHeight);
          const canvas = document.createElement("canvas");
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext("2d");
          if (!ctx) {
            finish(null);
            return;
          }
          ctx.drawImage(video, 0, 0, width, height);
          const brightness = averageBrightness(ctx, width, height);
          const dark = brightness !== null && brightness < MIN_THUMBNAIL_BRIGHTNESS;
          const next = times[attempt + 1];
          if (dark && next !== undefined) {
            attempt++;
            video.currentTime = next;
            return;
          }
          finish(fitThumbnailDataUrl((q) => canvas.toDataURL("image/jpeg", q)));
        } catch {
          finish(null);
        }
      });

      video.addEventListener("error", () => finish(null));

      video.muted = true;
      video.playsInline = true;
      video.src = url;
      video.load();
    } catch {
      resolve(null);
    }
  });
}
