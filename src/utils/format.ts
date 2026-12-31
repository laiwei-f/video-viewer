import type {VideoFormat} from '../types/media';

export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00';
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function formatBytes(bytes?: number): string {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const exp = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const val = bytes / Math.pow(1024, exp);
  return `${val >= 100 || exp === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[exp]}`;
}

export function detectVideoFormat(nameOrUrl: string, mimeType?: string): VideoFormat {
  const clean = nameOrUrl.split('?')[0].split('#')[0].toLowerCase();
  if (clean.endsWith('.m3u8')) return 'HLS';
  if (clean.endsWith('.mpd')) return 'DASH';
  if (clean.endsWith('.flv')) return 'FLV';
  if (clean.endsWith('.ts') || clean.endsWith('.mts') || clean.endsWith('.m2ts')) return 'TS';
  if (clean.endsWith('.webm')) return 'WebM';
  if (clean.endsWith('.mp4')) return 'MP4';
  if (clean.endsWith('.m4v')) return 'M4V';
  if (clean.endsWith('.mov')) return 'MOV';
  if (clean.endsWith('.mkv')) return 'MKV';
  if (clean.endsWith('.ogv') || clean.endsWith('.ogg')) return 'OGG';
  if (clean.endsWith('.avi')) return 'AVI';

  if (mimeType) {
    const m = mimeType.toLowerCase();
    if (m.includes('mpegurl')) return 'HLS';
    if (m.includes('dash+xml')) return 'DASH';
    if (m.includes('flv')) return 'FLV';
    if (m.includes('mp2t')) return 'TS';
    if (m.includes('webm')) return 'WebM';
    if (m.includes('quicktime')) return 'MOV';
    if (m.includes('matroska')) return 'MKV';
    if (m.includes('ogg')) return 'OGG';
    if (m.includes('mp4')) return 'MP4';
    if (m.includes('msvideo')) return 'AVI';
  }

  return 'UNKNOWN';
}

export function getDisplayTitleFromName(nameOrUrl: string): string {
  try {
    let base = nameOrUrl.split('?')[0].split('#')[0];
    base = base.substring(base.lastIndexOf('/') + 1);
    base = decodeURIComponent(base);
    const dot = base.lastIndexOf('.');
    return (dot > 0 ? base.slice(0, dot) : base).replace(/[_-]+/g, ' ').trim() || '未命名视频';
  } catch {
    return '未命名视频';
  }
}

export function isStreamOnlyFormat(format: VideoFormat): boolean {
  return format === 'HLS' || format === 'DASH';
}

export interface CodecSupportRow {
  format: string;
  extension: string;
  engine: string;
  codecs: string;
  status: 'supported' | 'partial' | 'fallback';
  note: string;
}

export function probeCodecSupport(): CodecSupportRow[] {
  const video = typeof document !== 'undefined' ? document.createElement('video') : null;
  const can = (mime: string) => (video ? video.canPlayType(mime) : '');

  const mp4H264 = can('video/mp4; codecs="avc1.42E01E, mp4a.40.2"');
  const mp4Hevc = can('video/mp4; codecs="hvc1.1.6.L93.B0"');
  const webmVp9 = can('video/webm; codecs="vp9, opus"');
  const webmAv1 = can('video/webm; codecs="av01.0.05M.08"');
  const oggTheora = can('video/ogg; codecs="theora, vorbis"');
  const mov = can('video/quicktime');
  const mkv = can('video/x-matroska');
  const nativeHls = can('application/vnd.apple.mpegurl');

  return [
    {
      format: 'MP4 / M4V',
      extension: '.mp4, .m4v',
      engine: '原生硬件解码',
      codecs: mp4Hevc ? 'H.264 / HEVC / AAC' : 'H.264 / AAC',
      status: mp4H264 ? 'supported' : 'partial',
      note: mp4Hevc ? '当前浏览器同时支持 H.264 与 HEVC (H.265)' : '完整支持 H.264；HEVC 视系统硬件解码器而定',
    },
    {
      format: 'WebM',
      extension: '.webm',
      engine: '原生解码器',
      codecs: webmAv1 ? 'VP8 / VP9 / AV1 / Opus' : 'VP8 / VP9 / Opus',
      status: webmVp9 ? 'supported' : 'partial',
      note: webmAv1 ? '当前浏览器已开启 AV1 与 VP9 高清解码' : '支持 VP8 / VP9 / Opus 音视频封装',
    },
    {
      format: 'HLS 流媒体',
      extension: '.m3u8',
      engine: nativeHls ? '原生 / hls.js' : 'hls.js MSE 引擎',
      codecs: 'TS / fMP4 自适应码率',
      status: 'supported',
      note: '支持多清晰度切换、弱网缓冲恢复与直播流播放',
    },
    {
      format: 'MPEG-DASH',
      extension: '.mpd',
      engine: 'dash.js MSE 引擎',
      codecs: 'fMP4 自适应码率',
      status: 'supported',
      note: '支持行业标准自适应串流协议与多音轨调度',
    },
    {
      format: 'FLV / MPEG-TS',
      extension: '.flv, .ts, .m2ts',
      engine: 'mpegts.js 解复用',
      codecs: 'H.264 / AAC',
      status: 'supported',
      note: '浏览器内实时转封装为 fMP4 播放，支持本地与网络流',
    },
    {
      format: 'QuickTime MOV',
      extension: '.mov',
      engine: '原生容器兼容',
      codecs: 'H.264 / HEVC / AAC',
      status: mov || mp4H264 ? 'supported' : 'partial',
      note: 'H.264 编码的 MOV 可直接流畅播放',
    },
    {
      format: 'MKV (Matroska)',
      extension: '.mkv',
      engine: '容器直读兼容',
      codecs: 'H.264 / VP9 / AAC',
      status: mkv ? 'supported' : 'partial',
      note: 'H.264/VP9 轨道在 Chromium 内核可直接播放；AC3/DTS 音轨建议转码为 AAC',
    },
    {
      format: 'OGG / OGV',
      extension: '.ogv, .ogg',
      engine: '原生解码器',
      codecs: 'Theora / Vorbis',
      status: oggTheora ? 'supported' : 'fallback',
      note: oggTheora ? '当前浏览器原生支持 OGV 视频' : '当前浏览器未内置 Theora 解码器',
    },
  ];
}
