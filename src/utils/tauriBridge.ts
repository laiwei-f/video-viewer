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

export interface ExternalToolStatus {
  ytDlpPath: string | null;
  ytDlpVersion: string | null;
  ffmpegPath: string | null;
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
  customFfmpeg?: string
): Promise<ExternalToolStatus | null> {
  if (!isTauriEnv()) return null;
  const {invoke} = await import('@tauri-apps/api/core');
  return invoke<ExternalToolStatus>('get_bilibili_tool_status', {
    customYtDlp: customYtDlp || null,
    customFfmpeg: customFfmpeg || null,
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

export async function parseBilibiliVideo(
  input: string,
  customYtDlp?: string,
  customFfmpeg?: string
): Promise<BilibiliVideoInfo> {
  const {invoke} = await import('@tauri-apps/api/core');
  return invoke<BilibiliVideoInfo>('parse_bilibili_video', {
    input,
    customYtDlp: customYtDlp || null,
    customFfmpeg: customFfmpeg || null,
  });
}

export async function startBilibiliDownload(params: {
  taskId: string;
  input: string;
  formatId?: string;
  outputDir?: string;
  customYtDlp?: string;
  customFfmpeg?: string;
}): Promise<void> {
  const {invoke} = await import('@tauri-apps/api/core');
  await invoke('start_bilibili_download', {
    taskId: params.taskId,
    input: params.input,
    formatId: params.formatId || null,
    outputDir: params.outputDir || null,
    customYtDlp: params.customYtDlp || null,
    customFfmpeg: params.customFfmpeg || null,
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
