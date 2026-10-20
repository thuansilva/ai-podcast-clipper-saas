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

/**
 * Miniatura JPEG em data URL, reduzida para no máximo 480 px de largura e
 * dentro do teto do schema (`MAX_THUMBNAIL_DATA_URL_LENGTH`). Fica no banco
 * porque `uploads/` expira em 1 dia. `null` se não der para gerar.
 */
export async function generateVideoThumbnail(file: File): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      const video = document.createElement("video");
      const url = URL.createObjectURL(file);

      const cleanup = () => {
        URL.revokeObjectURL(url);
        video.remove();
      };

      video.addEventListener("loadeddata", () => {
        // Quadro na metade do primeiro segundo, ou na metade do vídeo se for muito curto.
        video.currentTime = Math.min(1.0, video.duration / 2);
      });

      video.addEventListener("seeked", () => {
        try {
          const { width, height } = thumbnailSize(video.videoWidth, video.videoHeight);
          const canvas = document.createElement("canvas");
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext("2d");
          if (!ctx) {
            resolve(null);
            return;
          }
          ctx.drawImage(video, 0, 0, width, height);
          resolve(fitThumbnailDataUrl((q) => canvas.toDataURL("image/jpeg", q)));
        } catch {
          resolve(null);
        } finally {
          cleanup();
        }
      });

      video.addEventListener("error", () => {
        cleanup();
        resolve(null);
      });

      video.muted = true;
      video.playsInline = true;
      video.src = url;
      video.load();
    } catch {
      resolve(null);
    }
  });
}
