export interface ExtractedVideoMeta {
  poster?: string;
  duration?: number;
  resolution?: string;
}

const COVER_QUALITY = 0.55;
const TIMEOUT_MS = 6500;

function isMostlyDarkFrame(ctx: CanvasRenderingContext2D, width: number, height: number): boolean {
  try {
    const sampleW = Math.min(width, 32);
    const sampleH = Math.min(height, 18);
    const data = ctx.getImageData(
      Math.floor((width - sampleW) / 2),
      Math.floor((height - sampleH) / 2),
      sampleW,
      sampleH
    ).data;
    let sum = 0;
    const pixels = data.length / 4;
    for (let i = 0; i < data.length; i += 4) {
      sum += (data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114);
    }
    return pixels > 0 && sum / pixels < 10;
  } catch {
    return false;
  }
}

export function extractVideoCover(src: string): Promise<ExtractedVideoMeta> {
  return new Promise((resolve) => {
    if (!src) {
      resolve({});
      return;
    }

    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'metadata';
    if (!src.startsWith('blob:') && !src.startsWith('data:')) {
      video.crossOrigin = 'anonymous';
    }

    let settled = false;
    let retriedBrightSeek = false;
    let duration: number | undefined;
    let resolution: string | undefined;

    const cleanup = () => {
      video.removeEventListener('loadedmetadata', onMeta);
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('error', onError);
      window.clearTimeout(timer);
      video.pause();
      video.removeAttribute('src');
      video.load();
    };

    const finish = (meta: ExtractedVideoMeta) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(meta);
    };

    const timer = window.setTimeout(() => {
      finish({duration, resolution});
    }, TIMEOUT_MS);

    const onError = () => {
      finish({});
    };

    const captureFrame = (): string | undefined => {
      const vw = video.videoWidth;
      const vh = video.videoHeight;
      if (!vw || !vh) return undefined;

      const cw = vw;
      const ch = vh;
      const canvas = document.createElement('canvas');
      canvas.width = cw;
      canvas.height = ch;
      const ctx = canvas.getContext('2d');
      if (!ctx) return undefined;

      try {
        ctx.drawImage(video, 0, 0, cw, ch);
        if (!retriedBrightSeek && isMostlyDarkFrame(ctx, cw, ch) && duration && duration > 4) {
          retriedBrightSeek = true;
          video.currentTime = Math.min(duration * 0.25, 22);
          return undefined;
        }
        const webpUrl = canvas.toDataURL('image/webp', COVER_QUALITY);
        if (webpUrl.startsWith('data:image/webp')) {
          return webpUrl;
        }
        return canvas.toDataURL('image/jpeg', COVER_QUALITY);
      } catch {
        // Canvas tainted by cross-origin resource without CORS headers
        return undefined;
      }
    };

    const onSeeked = () => {
      const poster = captureFrame();
      if (retriedBrightSeek && !poster) {
        // Waiting for second seeked event
        return;
      }
      finish({poster, duration, resolution});
    };

    const onMeta = () => {
      if (Number.isFinite(video.duration) && video.duration > 0) {
        duration = video.duration;
      }
      if (video.videoWidth > 0 && video.videoHeight > 0) {
        resolution = `${video.videoWidth}×${video.videoHeight}`;
      }

      const targetTime =
        duration && duration > 0.6
          ? Math.min(Math.max(0.5, duration * 0.1), 8)
          : 0.05;

      try {
        video.currentTime = targetTime;
      } catch {
        finish({duration, resolution});
      }
    };

    video.addEventListener('loadedmetadata', onMeta);
    video.addEventListener('seeked', onSeeked);
    video.addEventListener('error', onError);
    video.src = src;
  });
}

// Lightweight sequential queue so batch imports never starve playback or spike CPU
let queueTail: Promise<void> = Promise.resolve();

export function queueVideoCoverExtraction(
  src: string,
  onDone: (meta: ExtractedVideoMeta) => void
): void {
  queueTail = queueTail
    .then(async () => {
      const meta = await extractVideoCover(src);
      onDone(meta);
    })
    .catch(() => {
      // swallow to keep queue healthy
    });
}
