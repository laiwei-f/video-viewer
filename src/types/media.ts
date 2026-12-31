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
  localPath?: string;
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
  /** Real filesystem path in Tauri desktop app (zero-copy reference) */
  localPath?: string;
  /** Stable signature key used to persist & restore playback progress */
  progressKey?: string;
  /** Browser-only: true if this item came from a previous session and needs re-selection/permission to play */
  needsRebind?: boolean;
  /** True if Chromium FileSystemFileHandle is saved in IndexedDB (zero-copy) */
  hasFileHandle?: boolean;
  fileName?: string;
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
  /** Optional MediaFolder ID this video belongs to */
  folderId?: string;
}

export interface MediaFolder {
  id: string;
  name: string;
  /** Real filesystem directory path in Tauri desktop app */
  localPath?: string;
  /** Parent folder ID for nested subfolders (undefined = root level) */
  parentId?: string;
  addedAt: number;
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
  loopMode: 'none' | 'one' | 'all' | 'pause';
  subtitleStyle: SubtitleStyle;
  playlistOpen: boolean;
  libraryCardWidth: number;
  theme?: 'dark' | 'paper';
}

export interface VideoMarker {
  id: string;
  videoKey: string;
  videoTitle: string;
  type: 'point' | 'range';
  startTime: number;
  endTime?: number;
  label: string;
  createdAt: number;
}

export interface CacheProgress {
  videoId: string;
  loadedBytes: number;
  totalBytes: number;
  percent: number;
  status: 'downloading' | 'saving' | 'error';
  error?: string;
}

export interface SavedProgressEntry {
  position: number;
  duration?: number;
  updatedAt: number;
}

export interface DownloadTask {
  taskId: string;
  inputUrl: string;
  title: string;
  coverUrl?: string;
  qualityLabel?: string;
  outputDir?: string;
  isAudioOnly?: boolean;
  status: 'starting' | 'downloading' | 'merging' | 'done' | 'error';
  percent: number;
  speed?: string;
  eta?: string;
  filePath?: string;
  message?: string;
  createdAt: number;
  subtitle?: SubtitleTrack;
}

export type AppSection = 'cinema' | 'library' | 'records' | 'offline' | 'formats';
