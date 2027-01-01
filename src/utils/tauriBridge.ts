import type {SubtitleTrack} from '../types/media';
import {parseSubtitleText} from './subtitleParser';

export function isTauriEnv(): boolean {
  return (
    typeof window !== 'undefined' &&
    ('__TAURI_INTERNALS__' in window || '__TAURI__' in window)
  );
}

export async function convertLocalPathToUrl(filePath: string): Promise<string> {
  const {convertFileSrc} = await import('@tauri-apps/api/core');
  return convertFileSrc(filePath);
}

/**
 * Register a local file path on the in-process Tokio loopback HTTP Range server
 * (127.0.0.1) so seeking large MP4 / MKV / TS files jumps directly via OS seek
 * instead of routing Range requests through WebView2 asset:// IPC.
 */
export async function registerLocalStreamUrl(filePath: string): Promise<string> {
  if (isTauriEnv()) {
    try {
      const {invoke} = await import('@tauri-apps/api/core');
      return await invoke<string>('register_local_stream_url', {path: filePath});
    } catch {
      // Fallback cleanly to Tauri asset:// protocol
    }
  }
  return convertLocalPathToUrl(filePath);
}

export interface ScannedFolderFile {
  path: string;
  fileName: string;
  relativeDir: string;
  sizeBytes: number;
}

export interface ScannedFolder {
  rootPath: string;
  rootName: string;
  files: ScannedFolderFile[];
  truncated: boolean;
}

export async function getLocalFileSize(filePath: string): Promise<number | undefined> {
  if (!isTauriEnv()) return undefined;
  try {
    const {invoke} = await import('@tauri-apps/api/core');
    const size = await invoke<number | null>('get_local_file_size', {path: filePath});
    return typeof size === 'number' ? size : undefined;
  } catch {
    return undefined;
  }
}

export async function isLocalDirectory(path: string): Promise<boolean> {
  if (!isTauriEnv()) return false;
  try {
    const {invoke} = await import('@tauri-apps/api/core');
    return await invoke<boolean>('is_local_directory', {path});
  } catch {
    return false;
  }
}

export async function scanLocalFolder(path: string): Promise<ScannedFolder> {
  const {invoke} = await import('@tauri-apps/api/core');
  return invoke<ScannedFolder>('scan_local_folder', {path});
}

export async function readLocalSubtitleFromPath(filePath: string): Promise<SubtitleTrack> {
  const {invoke} = await import('@tauri-apps/api/core');
  const bytesArr = await invoke<number[]>('read_local_subtitle_bytes', {path: filePath});
  const bytes = new Uint8Array(bytesArr);
  const buffer = bytes.buffer;

  let text = '';
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    text = new TextDecoder('utf-16le').decode(buffer);
  } else if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    text = new TextDecoder('utf-16be').decode(buffer);
  } else {
    const utf8 = new TextDecoder('utf-8', {fatal: false}).decode(buffer);
    const replacementCount = (utf8.match(/\uFFFD/g) || []).length;
    if (replacementCount > 2) {
      try {
        text = new TextDecoder('gb18030').decode(buffer);
      } catch {
        text = utf8;
      }
    } else {
      text = utf8;
    }
  }

  const baseName = filePath.split(/[/\\]/).pop() || '外挂字幕.srt';
  const {format, cues} = parseSubtitleText(text, baseName);
  const label = baseName.replace(/\.(srt|vtt|ass|ssa)$/i, '').replace(/[_-]+/g, ' ').trim() || '外挂字幕';

  return {
    id: `sub-path-${normalizePathKey(filePath)}`,
    label,
    lang: /en/i.test(label) ? 'en' : 'zh',
    format,
    cues,
    localPath: filePath,
  };
}

export async function openNativeVideoDialog(): Promise<string[] | null> {
  if (!isTauriEnv()) return null;
  const {open} = await import('@tauri-apps/plugin-dialog');
  const selected = await open({
    multiple: true,
    title: '选择视频文件（仅记录路径，不复制）',
    filters: [
      {
        name: '视频文件',
        extensions: ['mp4', 'mkv', 'webm', 'mov', 'm4v', 'flv', 'ts', 'm2ts', 'ogv', 'ogg', 'avi'],
      },
      {
        name: '字幕文件',
        extensions: ['srt', 'vtt', 'ass', 'ssa'],
      },
    ],
  });
  if (!selected) return [];
  return Array.isArray(selected) ? selected : [selected];
}

export async function openNativeSubtitleDialog(): Promise<string | null> {
  if (!isTauriEnv()) return null;
  const {open} = await import('@tauri-apps/plugin-dialog');
  const selected = await open({
    multiple: false,
    title: '选择外挂字幕文件',
    filters: [
      {
        name: '字幕文件',
        extensions: ['srt', 'vtt', 'ass', 'ssa'],
      },
    ],
  });
  return typeof selected === 'string' ? selected : null;
}

export interface DragDropPayload {
  type: 'enter' | 'over' | 'drop' | 'leave';
  paths?: string[];
}

export async function listenTauriDragDrop(
  handler: (event: DragDropPayload) => void
): Promise<() => void> {
  if (!isTauriEnv()) return () => {};
  const {getCurrentWebview} = await import('@tauri-apps/api/webview');
  const unlisten = await getCurrentWebview().onDragDropEvent((event) => {
    const payload = event.payload as {type: string; paths?: string[]};
    if (payload.type === 'enter') {
      handler({type: 'enter', paths: payload.paths});
    } else if (payload.type === 'over') {
      handler({type: 'over'});
    } else if (payload.type === 'drop') {
      handler({type: 'drop', paths: payload.paths || []});
    } else {
      handler({type: 'leave'});
    }
  });
  return unlisten;
}

export function normalizePathKey(filePath: string): string {
  return `path:${filePath.replace(/\\/g, '/').toLowerCase()}`;
}

export function getFileSignatureKey(file: File): string {
  return `file:${file.name.toLowerCase()}|${file.size}|${file.lastModified}`;
}

export function getBaseNameFromPath(filePath: string): string {
  return filePath.split(/[/\\]/).pop() || filePath;
}

/* ---------- Bilibili Desktop Integration (external yt-dlp + optional ffmpeg) ---------- */

export type BiliCookieSource = 'none' | 'cookies_file' | 'firefox' | 'edge' | 'chrome';

export interface ExternalToolStatus {
  ytDlpPath: string | null;
  ytDlpVersion: string | null;
  ffmpegPath: string | null;
  cookiesFilePath: string | null;
  appDir: string;
  defaultDownloadDir: string;
}

export interface BilibiliQualityOption {
  formatId: string;
  label: string;
  ext: string;
  height?: number;
  hasAudio: boolean;
  requiresFfmpeg: boolean;
  fileSize?: number;
}

export interface BilibiliVideoInfo {
  inputUrl: string;
  id: string;
  title: string;
  uploader?: string;
  duration?: number;
  coverUrl?: string;
  rawCoverUrl?: string;
  streamUrl?: string;
  streamLabel?: string;
  formats: BilibiliQualityOption[];
  hasFfmpeg: boolean;
}

export interface BilibiliDownloadProgress {
  taskId: string;
  status: 'starting' | 'downloading' | 'merging' | 'done' | 'error';
  percent: number;
  speed?: string;
  eta?: string;
  filePath?: string;
  message?: string;
}

export async function getBilibiliToolStatus(
  customYtDlp?: string,
  customFfmpeg?: string,
  cookiesFile?: string
): Promise<ExternalToolStatus | null> {
  if (!isTauriEnv()) return null;
  const {invoke} = await import('@tauri-apps/api/core');
  return invoke<ExternalToolStatus>('get_bilibili_tool_status', {
    customYtDlp: customYtDlp || null,
    customFfmpeg: customFfmpeg || null,
    cookiesFile: cookiesFile || null,
  });
}

export async function openLocalFolder(path: string): Promise<void> {
  if (!isTauriEnv()) return;
  const {invoke} = await import('@tauri-apps/api/core');
  await invoke('open_local_folder', {path});
}

export interface ToolDownloadProgress {
  status: 'starting' | 'downloading' | 'done' | 'error';
  percent: number;
  downloadedBytes: number;
  totalBytes?: number | null;
  filePath?: string | null;
  message?: string | null;
}

export async function downloadYtDlpToAppDir(): Promise<string> {
  const {invoke} = await import('@tauri-apps/api/core');
  return invoke<string>('download_yt_dlp');
}

export async function listenYtDlpDownloadProgress(
  handler: (progress: ToolDownloadProgress) => void
): Promise<() => void> {
  if (!isTauriEnv()) return () => {};
  const {listen} = await import('@tauri-apps/api/event');
  const unlisten = await listen<ToolDownloadProgress>(
    'yt-dlp-download-progress',
    (event) => handler(event.payload)
  );
  return unlisten;
}

export async function pickExecutableDialog(title: string): Promise<string | null> {
  if (!isTauriEnv()) return null;
  const {open} = await import('@tauri-apps/plugin-dialog');
  const selected = await open({
    multiple: false,
    title,
    filters: [
      {
        name: '可执行文件',
        extensions: ['exe'],
      },
    ],
  });
  return typeof selected === 'string' ? selected : null;
}

export async function pickDirectoryDialog(title: string): Promise<string | null> {
  if (!isTauriEnv()) return null;
  const {open} = await import('@tauri-apps/plugin-dialog');
  const selected = await open({
    multiple: false,
    directory: true,
    title,
  });
  return typeof selected === 'string' ? selected : null;
}

export async function pickCookiesFileDialog(title: string): Promise<string | null> {
  if (!isTauriEnv()) return null;
  const {open} = await import('@tauri-apps/plugin-dialog');
  const selected = await open({
    multiple: false,
    title,
    filters: [
      {
        name: 'Cookies 文件',
        extensions: ['txt'],
      },
    ],
  });
  return typeof selected === 'string' ? selected : null;
}

export async function parseBilibiliVideo(
  input: string,
  customYtDlp?: string,
  customFfmpeg?: string,
  cookiesBrowser?: string,
  cookiesFile?: string
): Promise<BilibiliVideoInfo> {
  const {invoke} = await import('@tauri-apps/api/core');
  return invoke<BilibiliVideoInfo>('parse_bilibili_video', {
    input,
    customYtDlp: customYtDlp || null,
    customFfmpeg: customFfmpeg || null,
    cookiesBrowser: cookiesBrowser || null,
    cookiesFile: cookiesFile || null,
  });
}

export async function startBilibiliDownload(params: {
  taskId: string;
  input: string;
  formatId?: string;
  outputDir?: string;
  customYtDlp?: string;
  customFfmpeg?: string;
  cookiesBrowser?: string;
  cookiesFile?: string;
}): Promise<void> {
  const {invoke} = await import('@tauri-apps/api/core');
  await invoke('start_bilibili_download', {
    taskId: params.taskId,
    input: params.input,
    formatId: params.formatId || null,
    outputDir: params.outputDir || null,
    customYtDlp: params.customYtDlp || null,
    customFfmpeg: params.customFfmpeg || null,
    cookiesBrowser: params.cookiesBrowser || null,
    cookiesFile: params.cookiesFile || null,
  });
}

export async function listenBilibiliDownloadProgress(
  handler: (progress: BilibiliDownloadProgress) => void
): Promise<() => void> {
  if (!isTauriEnv()) return () => {};
  const {listen} = await import('@tauri-apps/api/event');
  const unlisten = await listen<BilibiliDownloadProgress>(
    'bilibili-download-progress',
    (event) => handler(event.payload)
  );
  return unlisten;
}

export type AudioExtractFormat = 'copy' | 'm4a' | 'mp3' | 'flac' | 'wav';

export interface AudioExtractProgress {
  taskId: string;
  status: 'starting' | 'extracting' | 'done' | 'error';
  percent: number;
  outputPath?: string;
  message?: string;
}

export async function extractAudioDesktop(params: {
  taskId: string;
  inputPath: string;
  outputFormat: AudioExtractFormat;
  outputDir?: string;
  startSec?: number;
  endSec?: number;
  totalDuration?: number;
  customFfmpeg?: string;
}): Promise<void> {
  const {invoke} = await import('@tauri-apps/api/core');
  await invoke('extract_audio', {
    taskId: params.taskId,
    inputPath: params.inputPath,
    outputFormat: params.outputFormat,
    outputDir: params.outputDir || null,
    startSec: params.startSec ?? null,
    endSec: params.endSec ?? null,
    totalDuration: params.totalDuration ?? null,
    customFfmpeg: params.customFfmpeg || null,
  });
}

export async function listenAudioExtractProgress(
  handler: (progress: AudioExtractProgress) => void
): Promise<() => void> {
  if (!isTauriEnv()) return () => {};
  const {listen} = await import('@tauri-apps/api/event');
  const unlisten = await listen<AudioExtractProgress>(
    'audio-extract-progress',
    (event) => handler(event.payload)
  );
  return unlisten;
}

/* ---------- Portable EXE-adjacent data/ folder storage ---------- */

export interface DesktopAppData {
  version: number;
  updatedAt: number;
  prefs?: unknown;
  progressMap?: Record<string, unknown>;
  libraryRefs?: unknown[];
  folders?: unknown[];
  deletedSampleIds?: string[];
  markers?: unknown[];
  biliTools?: Record<string, unknown>;
}

export async function getDesktopDataDir(): Promise<string | null> {
  if (!isTauriEnv()) return null;
  try {
    const {invoke} = await import('@tauri-apps/api/core');
    return await invoke<string>('get_data_dir');
  } catch {
    return null;
  }
}

export async function loadDesktopAppData(): Promise<DesktopAppData | null> {
  if (!isTauriEnv()) return null;
  try {
    const {invoke} = await import('@tauri-apps/api/core');
    const raw = await invoke<string | null>('load_app_data');
    if (!raw) return null;
    const parsed = JSON.parse(raw) as DesktopAppData;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export async function saveDesktopAppData(data: DesktopAppData): Promise<void> {
  if (!isTauriEnv()) return;
  try {
    const {invoke} = await import('@tauri-apps/api/core');
    await invoke('save_app_data', {content: JSON.stringify(data)});
  } catch {
    // ignore disk errors silently
  }
}

/* ---------- Portable EXE-adjacent data/covers/ WebP cache ---------- */

export async function fetchBilibiliCoverBytes(url: string): Promise<Uint8Array | null> {
  if (!isTauriEnv() || !url) return null;
  try {
    const {invoke} = await import('@tauri-apps/api/core');
    const arr = await invoke<number[]>('fetch_cover_bytes', {url});
    if (!Array.isArray(arr) || arr.length === 0) return null;
    return new Uint8Array(arr);
  } catch {
    return null;
  }
}

export async function saveCoverToDisk(
  coverKey: string,
  bytes: Uint8Array
): Promise<string | null> {
  if (!isTauriEnv() || bytes.length === 0) return null;
  try {
    const {invoke} = await import('@tauri-apps/api/core');
    return await invoke<string>('save_cover_file', {
      coverKey,
      bytes: Array.from(bytes),
    });
  } catch {
    return null;
  }
}

export async function resolveCoverAssetUrl(fileName: string): Promise<string | null> {
  if (!isTauriEnv() || !fileName) return null;
  try {
    const {invoke} = await import('@tauri-apps/api/core');
    const fullPath = await invoke<string | null>('resolve_cover_path', {fileName});
    if (!fullPath) return null;
    return await convertLocalPathToUrl(fullPath);
  } catch {
    return null;
  }
}

export async function deleteCoverFromDisk(fileName: string): Promise<void> {
  if (!isTauriEnv() || !fileName) return;
  try {
    const {invoke} = await import('@tauri-apps/api/core');
    await invoke('delete_cover_file', {fileName});
  } catch {
    // ignore cleanup errors
  }
}

/* ---------- Portable EXE-adjacent data/heatmaps/ audio energy cache ---------- */

export async function loadAudioHeatmapFromDisk(cacheKey: string): Promise<number[] | null> {
  if (!isTauriEnv() || !cacheKey) return null;
  try {
    const {invoke} = await import('@tauri-apps/api/core');
    const arr = await invoke<number[] | null>('load_audio_heatmap', {cacheKey});
    if (!Array.isArray(arr) || arr.length < 8) return null;
    return arr;
  } catch {
    return null;
  }
}

export async function saveAudioHeatmapToDisk(
  cacheKey: string,
  bins: number[]
): Promise<void> {
  if (!isTauriEnv() || !cacheKey || bins.length < 8) return;
  try {
    const {invoke} = await import('@tauri-apps/api/core');
    const payload = bins.map((v) => Math.max(0, Math.min(100, Math.round(v))));
    await invoke('save_audio_heatmap', {cacheKey, bins: payload});
  } catch {
    // ignore disk errors silently
  }
}

export async function analyzeAudioHeatmapDesktop(params: {
  target: string;
  bins?: number;
  customFfmpeg?: string;
}): Promise<number[] | null> {
  if (!isTauriEnv() || !params.target) return null;
  try {
    const {invoke} = await import('@tauri-apps/api/core');
    const arr = await invoke<number[]>('analyze_audio_heatmap', {
      target: params.target,
      bins: params.bins ?? 140,
      customFfmpeg: params.customFfmpeg || null,
    });
    if (!Array.isArray(arr) || arr.length < 8) return null;
    return arr;
  } catch {
    return null;
  }
}

/* ---------- Tampermonkey / Browser Companion Bridge (127.0.0.1:47821) ---------- */

export interface ExternalAddPayload {
  url: string;
  title?: string | null;
  autoPlay?: boolean;
}

export async function listenExternalAdd(
  handler: (payload: ExternalAddPayload) => void
): Promise<() => void> {
  if (!isTauriEnv()) return () => {};
  const {listen} = await import('@tauri-apps/api/event');
  const unlisten = await listen<ExternalAddPayload>('purereel-external-add', (event) => {
    if (event.payload && typeof event.payload.url === 'string') {
      handler(event.payload);
    }
  });
  return unlisten;
}


