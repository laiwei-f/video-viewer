export type VideoFormat =
  | 'MP4'
  | 'WebM'
  | 'MOV'
  | 'M4V'
  | 'OGG'
  | 'MKV'
  | 'AVI'
  | 'HLS'
  | 'DASH'
  | 'FLV'
  | 'TS'
  | 'UNKNOWN';

export type MediaSourceKind = 'sample' | 'local' | 'stream';

export type AspectRatioMode = 'contain' | 'cover' | '16:9' | '4:3';

export interface SubtitleCue {
  id: number;
  start: number; // seconds
  end: number;   // seconds
  text: string;
}

export interface SubtitleTrack {
  id: string;
  label: string;
  lang: string;
  format: 'VTT' | 'SRT' | 'ASS';
  cues: SubtitleCue[];
  url?: string;
  rawText?: string;
}

export interface SubtitleStyle {
  fontSize: number;      // px (14 - 36)
  bgOpacity: number;     // 0 - 0.9
  offsetSeconds: number; // -10 to +10
  bottomOffset: number;  // px (24 - 120)
}

export interface QualityLevel {
  index: number;
  label: string;
  height?: number;
  bitrate?: number;
}

export interface VideoItem {
  id: string;
  title: string;
  subtitle?: string;
  src: string;
  poster?: string;
  format: VideoFormat;
  sourceKind: MediaSourceKind;
  duration?: number;
  sizeBytes?: number;
  resolution?: string;
  codecHint?: string;
  subtitles: SubtitleTrack[];
  addedAt: number;
  lastPosition?: number;
  cached?: boolean;
  isOfflineStreamable?: boolean;
}

export interface CachedMediaRecord {
  id: string;
  title: string;
  subtitle?: string;
  format: VideoFormat;
  sourceKind: MediaSourceKind;
  mimeType: string;
  sizeBytes: number;
  duration?: number;
  poster?: string;
  codecHint?: string;
  cachedAt: number;
  blob: Blob;
  subtitles: SubtitleTrack[];
}

export interface PlaybackPreferences {
  playbackRate: number;
  volume: number;
  muted: boolean;
  aspectRatio: AspectRatioMode;
  autoPlayNext: boolean;
  loopMode: 'none' | 'one' | 'all';
  subtitleStyle: SubtitleStyle;
}

export interface CacheProgress {
  videoId: string;
  loadedBytes: number;
  totalBytes: number;
  percent: number;
  status: 'downloading' | 'saving' | 'error';
  error?: string;
}

export type AppSection = 'cinema' | 'library' | 'offline' | 'formats';
