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
