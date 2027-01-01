import type {VideoItem} from '../types/media';
import {
  analyzeAudioHeatmapDesktop,
  isTauriEnv,
  loadAudioHeatmapFromDisk,
  saveAudioHeatmapToDisk,
} from './tauriBridge';

const DEFAULT_BINS = 140;
const MEMORY_CACHE_LIMIT = 80;
const WEB_STORAGE_INDEX_KEY = 'purereel_heatmap_index_v1';
const WEB_STORAGE_PREFIX = 'purereel_hm_';
const WEB_STORAGE_LIMIT = 30;
const MAX_WEB_DECODE_BYTES = 60 * 1024 * 1024; // 60 MB safety cap for browser decodeAudioData

const memoryCache = new Map<string, number[]>();

function rememberInMemory(key: string, bins: number[]): void {
  if (memoryCache.has(key)) {
    memoryCache.delete(key);
  }
  while (memoryCache.size >= MEMORY_CACHE_LIMIT) {
    const oldest = memoryCache.keys().next().value;
    if (oldest !== undefined) {
      memoryCache.delete(oldest);
    } else {
      break;
    }
  }
  memoryCache.set(key, bins);
}

function hashKey(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b1;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16)}${(h2 >>> 0).toString(16)}`;
}

function loadFromWebStorage(cacheKey: string): number[] | null {
  try {
    const id = hashKey(cacheKey);
    const raw = window.localStorage.getItem(`${WEB_STORAGE_PREFIX}${id}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed) || parsed.length < 8) return null;
    return parsed.map((v) => Math.max(0, Math.min(100, Number(v) || 0)));
  } catch {
    return null;
  }
}

function saveToWebStorage(cacheKey: string, bins: number[]): void {
  try {
    const id = hashKey(cacheKey);
    const clamped = bins.map((v) => Math.max(0, Math.min(100, Math.round(v))));
    window.localStorage.setItem(`${WEB_STORAGE_PREFIX}${id}`, JSON.stringify(clamped));

    const idxRaw = window.localStorage.getItem(WEB_STORAGE_INDEX_KEY);
    const list: string[] = idxRaw ? (JSON.parse(idxRaw) as string[]) : [];
    const next = list.filter((k) => k !== id);
    next.push(id);
    while (next.length > WEB_STORAGE_LIMIT) {
      const removed = next.shift();
      if (removed) {
        window.localStorage.removeItem(`${WEB_STORAGE_PREFIX}${removed}`);
      }
    }
    window.localStorage.setItem(WEB_STORAGE_INDEX_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota errors
  }
}

export function getHeatmapCacheKey(item: VideoItem): string {
  if (item.localPath) {
    return `local:${item.localPath.replace(/\\/g, '/').toLowerCase()}`;
  }
  if (item.isBilibili && item.sourceUrl) {
    return `bili:${item.sourceUrl.trim()}`;
  }
  if (item.sourceUrl) {
    return `url:${item.sourceUrl.trim()}`;
  }
  if (item.progressKey) {
    return `pk:${item.progressKey}`;
  }
  if (item.src && !item.src.startsWith('blob:') && !item.src.startsWith('http://127.0.0.1:')) {
    return `src:${item.src.trim()}`;
  }
  return `id:${item.id}`;
}

function computeBinsFromPcm(channelData: Float32Array, binCount: number): number[] | null {
  const total = channelData.length;
  if (total < binCount * 4) return null;

  const raw = new Float32Array(binCount);
  for (let i = 0; i < binCount; i++) {
    const start = Math.floor((i * total) / binCount);
    const end = Math.max(start + 1, Math.floor(((i + 1) * total) / binCount));
    // Stride large buckets to keep browser computation instant (< 10ms)
    const span = end - start;
    const step = Math.max(1, Math.floor(span / 2000));
    let sumSq = 0;
    let peak = 0;
    let count = 0;
    for (let j = start; j < end; j += step) {
      const s = Math.abs(channelData[j]);
      sumSq += s * s;
      if (s > peak) peak = s;
      count++;
    }
    const rms = count > 0 ? Math.sqrt(sumSq / count) : 0;
    raw[i] = rms * 0.65 + peak * 0.35;
  }

  const smooth = new Float32Array(binCount);
  for (let i = 0; i < binCount; i++) {
    const prev = raw[Math.max(0, i - 1)];
    const curr = raw[i];
    const next = raw[Math.min(binCount - 1, i + 1)];
    smooth[i] = prev * 0.2 + curr * 0.6 + next * 0.2;
  }

  const sorted = Array.from(smooth).sort((a, b) => a - b);
  const low = sorted[Math.floor(sorted.length * 0.05)];
  let high = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.97))];
  if (high - low < 1e-4) {
    const minV = sorted[0];
    const maxV = sorted[sorted.length - 1];
    if (maxV - minV < 1e-5) return null;
    const s = maxV - minV;
    return Array.from(smooth, (v) =>
      Math.round(Math.pow(Math.max(0, Math.min(1, (v - minV) / s)), 0.85) * 100)
    );
  }
  high -= low;
  return Array.from(smooth, (v) =>
    Math.round(Math.pow(Math.max(0, Math.min(1, (v - low) / high)), 0.85) * 100)
  );
}

async function analyzeInBrowser(
  src: string,
  sizeBytes: number | undefined,
  signal: AbortSignal
): Promise<number[] | null> {
  if (!src) return null;
  // Skip adaptive streaming manifests in browser decodeAudioData fallback
  if (/\.(m3u8|mpd)(\?|$)/i.test(src)) return null;
  if (typeof sizeBytes === 'number' && sizeBytes > MAX_WEB_DECODE_BYTES) return null;

  try {
    // Check remote Content-Length before downloading entire body
    if (!src.startsWith('blob:') && typeof sizeBytes !== 'number') {
      const head = await fetch(src, {method: 'HEAD', signal});
      if (!head.ok) return null;
      const lenHeader = head.headers.get('content-length');
      if (lenHeader) {
        const len = Number(lenHeader);
        if (Number.isFinite(len) && len > MAX_WEB_DECODE_BYTES) {
          return null;
        }
      }
    }

    const res = await fetch(src, {signal});
    if (!res.ok) return null;
    const buf = await res.arrayBuffer();
    if (signal.aborted || buf.byteLength === 0 || buf.byteLength > MAX_WEB_DECODE_BYTES) {
      return null;
    }

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as {webkitAudioContext?: typeof AudioContext}).webkitAudioContext;
    if (!AudioCtx) return null;
    const ctx = new AudioCtx();
    try {
      const decoded = await ctx.decodeAudioData(buf);
      if (signal.aborted || decoded.numberOfChannels === 0) return null;
      const ch0 = decoded.getChannelData(0);
      if (decoded.numberOfChannels >= 2) {
        // Lightweight mono mix for stereo sources
        const ch1 = decoded.getChannelData(1);
        const mixed = new Float32Array(ch0.length);
        for (let i = 0; i < ch0.length; i++) {
          mixed[i] = (ch0[i] + ch1[i]) * 0.5;
        }
        return computeBinsFromPcm(mixed, DEFAULT_BINS);
      }
      return computeBinsFromPcm(ch0, DEFAULT_BINS);
    } finally {
      ctx.close().catch(() => {});
    }
  } catch {
    return null;
  }
}

export async function resolveVideoAudioHeatmap(params: {
  item: VideoItem;
  resolvedSrc: string;
  customFfmpeg?: string;
  signal: AbortSignal;
}): Promise<number[] | null> {
  const {item, resolvedSrc, customFfmpeg, signal} = params;
  const cacheKey = getHeatmapCacheKey(item);

  const mem = memoryCache.get(cacheKey);
  if (mem) return mem;

  if (isTauriEnv()) {
    const cached = await loadAudioHeatmapFromDisk(cacheKey);
    if (signal.aborted) return null;
    if (cached) {
      rememberInMemory(cacheKey, cached);
      return cached;
    }

    const desktopTarget = item.localPath || resolvedSrc;
    if (!desktopTarget || desktopTarget.startsWith('blob:')) return null;

    const bins = await analyzeAudioHeatmapDesktop({
      target: desktopTarget,
      bins: DEFAULT_BINS,
      customFfmpeg,
    });
    if (signal.aborted || !bins || bins.length < 8) return null;
    rememberInMemory(cacheKey, bins);
    void saveAudioHeatmapToDisk(cacheKey, bins);
    return bins;
  }

  // Web browser fallback (small direct files/CORS streams only)
  const webCached = loadFromWebStorage(cacheKey);
  if (webCached) {
    rememberInMemory(cacheKey, webCached);
    return webCached;
  }
  const bins = await analyzeInBrowser(resolvedSrc, item.sizeBytes, signal);
  if (signal.aborted || !bins || bins.length < 8) return null;
  rememberInMemory(cacheKey, bins);
  saveToWebStorage(cacheKey, bins);
  return bins;
}
