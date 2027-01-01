import {
  fetchBilibiliCoverBytes,
  isTauriEnv,
  resolveCoverAssetUrl,
  saveCoverToDisk,
} from './tauriBridge';

const PRIMARY_QUALITY = 0.55;
const SECOND_PASS_THRESHOLD = 60 * 1024; // 60 KB
const SECOND_PASS_QUALITY = 0.4;
const THIRD_PASS_THRESHOLD = 110 * 1024; // 110 KB
const THIRD_PASS_QUALITY = 0.28;

function canvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType: string,
  quality: number
): Promise<Blob | null> {
  return new Promise((resolve) => {
    try {
      canvas.toBlob((blob) => resolve(blob), mimeType, quality);
    } catch {
      resolve(null);
    }
  });
}

function drawOriginalSize(
  source: ImageBitmap | HTMLImageElement,
  srcW: number,
  srcH: number
): HTMLCanvasElement | null {
  if (!srcW || !srcH) return null;
  const canvas = document.createElement('canvas');
  canvas.width = srcW;
  canvas.height = srcH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  // Fill dark neutral background behind transparent images so WebP stays compact without alpha overhead
  ctx.fillStyle = '#111317';
  ctx.fillRect(0, 0, srcW, srcH);
  ctx.drawImage(source, 0, 0, srcW, srcH);
  return canvas;
}

async function encodeCompactWebpFromSource(
  source: ImageBitmap | HTMLImageElement,
  srcW: number,
  srcH: number
): Promise<Blob | null> {
  const canvas = drawOriginalSize(source, srcW, srcH);
  if (!canvas) return null;

  let blob = await canvasToBlob(canvas, 'image/webp', PRIMARY_QUALITY);
  const supportsWebp = Boolean(blob && blob.type === 'image/webp');
  const mime = supportsWebp ? 'image/webp' : 'image/jpeg';
  if (!supportsWebp) {
    blob = await canvasToBlob(canvas, mime, PRIMARY_QUALITY);
  }
  if (!blob) return null;

  if (blob.size > SECOND_PASS_THRESHOLD) {
    const pass2 = await canvasToBlob(canvas, mime, SECOND_PASS_QUALITY);
    if (pass2 && pass2.size < blob.size) blob = pass2;
  }

  if (blob.size > THIRD_PASS_THRESHOLD) {
    const pass3 = await canvasToBlob(canvas, mime, THIRD_PASS_QUALITY);
    if (pass3 && pass3.size < blob.size) blob = pass3;
  }

  return blob;
}

function loadHtmlImageFromBlob(blob: Blob): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(null);
    };
    img.src = url;
  });
}

export async function compressImageBlobToTinyWebp(blob: Blob): Promise<Uint8Array | null> {
  let compressed: Blob | null = null;

  if (typeof createImageBitmap === 'function') {
    let bitmap: ImageBitmap | null = null;
    try {
      bitmap = await createImageBitmap(blob);
      compressed = await encodeCompactWebpFromSource(bitmap, bitmap.width, bitmap.height);
    } catch {
      compressed = null;
    } finally {
      bitmap?.close();
    }
  }

  if (!compressed) {
    const img = await loadHtmlImageFromBlob(blob);
    if (img) {
      compressed = await encodeCompactWebpFromSource(img, img.naturalWidth, img.naturalHeight);
    }
  }

  if (!compressed || compressed.size === 0) return null;
  return new Uint8Array(await compressed.arrayBuffer());
}

export interface CachedDiskCover {
  localCoverPath: string;
  assetUrl: string;
}

async function persistRawBlobAsCover(
  coverKey: string,
  blob: Blob
): Promise<CachedDiskCover | null> {
  const webpBytes = await compressImageBlobToTinyWebp(blob);
  if (!webpBytes || webpBytes.length === 0) return null;
  const fileName = await saveCoverToDisk(coverKey, webpBytes);
  if (!fileName) return null;
  const assetUrl = await resolveCoverAssetUrl(fileName);
  if (!assetUrl) return null;
  return {localCoverPath: fileName, assetUrl};
}

/**
 * Download a Bilibili cover image, re-encode to compact WebP at its original dimensions,
 * and store inside <exe_dir>/data/covers/.
 */
export async function cacheBilibiliCoverToDisk(
  coverKey: string,
  localProxyCoverUrl?: string,
  remoteCoverUrl?: string
): Promise<CachedDiskCover | null> {
  if (!isTauriEnv() || !coverKey) return null;

  let sourceBlob: Blob | null = null;

  // Prefer the local proxy URL (already carries Referer + CORS) when live
  if (localProxyCoverUrl && localProxyCoverUrl.includes('://127.0.0.1:')) {
    try {
      const resp = await fetch(localProxyCoverUrl);
      if (resp.ok) {
        const b = await resp.blob();
        if (b.size > 0) sourceBlob = b;
      }
    } catch {
      sourceBlob = null;
    }
  }

  // Fallback: fetch directly via Rust reqwest with Bilibili Referer header
  if (!sourceBlob && remoteCoverUrl) {
    const rawBytes = await fetchBilibiliCoverBytes(remoteCoverUrl);
    if (rawBytes && rawBytes.length > 0) {
      const copy = new Uint8Array(rawBytes.byteLength);
      copy.set(rawBytes);
      sourceBlob = new Blob([copy]);
    }
  }

  if (!sourceBlob) return null;
  return persistRawBlobAsCover(coverKey, sourceBlob);
}

/**
 * Convert a canvas data URL (from local video cover extraction) into a tiny
 * WebP file inside <exe_dir>/data/covers/ so purereel_data.json stays slim.
 */
export async function saveDataUrlCoverToDisk(
  coverKey: string,
  dataUrl: string
): Promise<CachedDiskCover | null> {
  if (!isTauriEnv() || !coverKey || !dataUrl.startsWith('data:image/')) return null;
  try {
    const resp = await fetch(dataUrl);
    if (!resp.ok) return null;
    const blob = await resp.blob();
    if (blob.size === 0) return null;
    return await persistRawBlobAsCover(coverKey, blob);
  } catch {
    return null;
  }
}
