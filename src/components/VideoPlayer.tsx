import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  AlertCircle,
  Cast,
  Check,
  Download,
  FolderOpen,
  Headphones,
  Loader2,
  Maximize,
  Minimize,
  PanelRightOpen,
  Pause,
  PictureInPicture2,
  Play,
  RotateCcw,
  RotateCw,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Subtitles,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type {
  AspectRatioMode,
  CacheProgress,
  QualityLevel,
  SubtitleStyle,
  SubtitleTrack,
  VideoItem,
  VideoMarker,
} from '../types/media';
import {hasDroppedDirectory} from '../utils/fileHandleStore';
import {formatTime, isStreamOnlyFormat} from '../utils/format';
import {getMarkerColor, hasCustomMarkerNote} from '../utils/markerColors';
import {findActiveCues} from '../utils/subtitleParser';

const SPEED_PRESETS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3];
const ASPECT_OPTIONS: {value: AspectRatioMode; label: string}[] = [
  {value: 'contain', label: '适应'},
  {value: 'cover', label: '铺满'},
  {value: '16:9', label: '16:9'},
  {value: '4:3', label: '4:3'},
];

interface VideoPlayerProps {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  item: VideoItem | null;
  engineName: string;
  error: string | null;
  isPlaying: boolean;
  isBuffering: boolean;
  currentTime: number;
  duration: number;
  bufferedEnd: number;
  playbackRate: number;
  volume: number;
  muted: boolean;
  aspectRatio: AspectRatioMode;
  audioOnlyMode: boolean;
  subtitles: SubtitleTrack[];
  activeSubtitleId: string | null;
  secondarySubtitleId: string | null;
  subtitleStyle: SubtitleStyle;
  qualities: QualityLevel[];
  activeQuality: number;
  castState: 'connecting' | 'connected' | 'disconnected';
  cacheProgress?: CacheProgress;
  isCached: boolean;
  onTogglePlay: () => void;
  onSeek: (time: number) => void;
  onSkip: (delta: number) => void;
  onPrev: () => void;
  onNext: () => void;
  onChangeRate: (rate: number) => void;
  onChangeVolume: (vol: number) => void;
  onToggleMute: () => void;
  onChangeAspectRatio: (mode: AspectRatioMode) => void;
  onToggleAudioOnly: () => void;
  onOpenSubtitles: () => void;
  onToggleSubtitlesQuick: () => void;
  onOpenCast: () => void;
  onSelectQuality: (index: number) => void;
  onCacheToggle: () => void;
  onDropFiles: (files: File[]) => void;
  onRetry: () => void;
  onOpenAddModal: () => void;
  onRequestRebind?: (item: VideoItem) => void;
  playlistOpen?: boolean;
  onTogglePlaylist?: () => void;
  savedResumeTime?: number;
  markers?: VideoMarker[];
  pendingRangeStart?: number | null;
  activeLoopRange?: {start: number; end: number} | null;
  onAddPointMarker?: () => void;
  onClearLoopRange?: () => void;
  shortcutsEnabled?: boolean;
}

export const VideoPlayer: React.FC<VideoPlayerProps> = ({
  videoRef,
  item,
  engineName,
  error,
  isPlaying,
  isBuffering,
  currentTime,
  duration,
  bufferedEnd,
  playbackRate,
  volume,
  muted,
  aspectRatio,
  audioOnlyMode,
  subtitles,
  activeSubtitleId,
  secondarySubtitleId,
  subtitleStyle,
  qualities,
  activeQuality,
  castState,
  cacheProgress,
  isCached,
  onTogglePlay,
  onSeek,
  onSkip,
  onPrev,
  onNext,
  onChangeRate,
  onChangeVolume,
  onToggleMute,
  onChangeAspectRatio,
  onToggleAudioOnly,
  onOpenSubtitles,
  onToggleSubtitlesQuick,
  onOpenCast,
  onSelectQuality,
  onCacheToggle,
  onDropFiles,
  onRetry,
  onOpenAddModal,
  onRequestRebind,
  playlistOpen = true,
  onTogglePlaylist,
  savedResumeTime = 0,
  markers = [],
  pendingRangeStart = null,
  activeLoopRange = null,
  onAddPointMarker,
  onClearLoopRange,
  shortcutsEnabled = true,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const progressRef = useRef<HTMLDivElement>(null);
  const isHoveringControlsRef = useRef(false);
  const hideTimerRef = useRef<number | null>(null);

  const [controlsVisible, setControlsVisible] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isDraggingStage, setIsDraggingStage] = useState(false);
  const [hoverTime, setHoverTime] = useState<number | null>(null);
  const [hoverPct, setHoverPct] = useState<number>(0);
  const [openMenu, setOpenMenu] = useState<'none' | 'speed' | 'settings' | 'quality'>('none');
  const [seekFeedback, setSeekFeedback] = useState<{side: 'left' | 'right'; text: string} | null>(null);
  const feedbackTimerRef = useRef<number | null>(null);
  const [posterFailed, setPosterFailed] = useState(false);

  useEffect(() => {
    setPosterFailed(false);
  }, [item?.id, item?.poster]);

  const showSeekFeedback = useCallback((side: 'left' | 'right', text: string) => {
    setSeekFeedback({side, text});
    if (feedbackTimerRef.current) window.clearTimeout(feedbackTimerRef.current);
    feedbackTimerRef.current = window.setTimeout(() => setSeekFeedback(null), 650);
  }, []);

  useEffect(() => {
    return () => {
      if (feedbackTimerRef.current) window.clearTimeout(feedbackTimerRef.current);
    };
  }, []);

  const revealControls = useCallback(() => {
    setControlsVisible(true);
    if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    if (openMenu === 'none' && !audioOnlyMode && !isHoveringControlsRef.current) {
      hideTimerRef.current = window.setTimeout(() => {
        if (!isHoveringControlsRef.current) {
          setControlsVisible(false);
        }
      }, 5000);
    }
  }, [openMenu, audioOnlyMode]);

  useEffect(() => {
    revealControls();
    return () => {
      if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    };
  }, [openMenu, audioOnlyMode, isPlaying, revealControls]);

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const toggleFullscreen = useCallback(async () => {
    const el = containerRef.current;
    if (!el) return;
    try {
      if (!document.fullscreenElement) {
        await el.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      // fullscreen blocked by browser/iframe policy
    }
  }, []);

  const togglePiP = useCallback(async () => {
    const video = videoRef.current;
    if (!video) return;
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else if (document.pictureInPictureEnabled && !video.disablePictureInPicture) {
        await video.requestPictureInPicture();
      }
    } catch {
      // PiP not ready or unsupported
    }
  }, [videoRef]);

  // Keyboard shortcuts
  useEffect(() => {
    if (!shortcutsEnabled) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      switch (e.key.toLowerCase()) {
        case ' ':
        case 'k':
          e.preventDefault();
          onTogglePlay();
          revealControls();
          break;
        case 'arrowleft':
          e.preventDefault();
          onSkip(-5);
          showSeekFeedback('left', '-5 秒');
          revealControls();
          break;
        case 'arrowright':
          e.preventDefault();
          onSkip(5);
          showSeekFeedback('right', '+5 秒');
          revealControls();
          break;
        case 'arrowup':
          e.preventDefault();
          onChangeVolume(Math.min(1, Number((volume + 0.05).toFixed(2))));
          revealControls();
          break;
        case 'arrowdown':
          e.preventDefault();
          onChangeVolume(Math.max(0, Number((volume - 0.05).toFixed(2))));
          revealControls();
          break;
        case 'm':
          onToggleMute();
          revealControls();
          break;
        case 'f':
          toggleFullscreen();
          break;
        case 'c':
          onToggleSubtitlesQuick();
          revealControls();
          break;
        case 'p':
          togglePiP();
          break;
        case '[':
          onChangeRate(Math.max(0.5, Number((playbackRate - 0.25).toFixed(2))));
          revealControls();
          break;
        case ']':
          onChangeRate(Math.min(3, Number((playbackRate + 0.25).toFixed(2))));
          revealControls();
          break;
        case 'b':
          if (onAddPointMarker) {
            onAddPointMarker();
            revealControls();
          }
          break;
        default:
          break;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    onTogglePlay,
    onSkip,
    onChangeVolume,
    volume,
    onToggleMute,
    toggleFullscreen,
    onToggleSubtitlesQuick,
    togglePiP,
    onChangeRate,
    playbackRate,
    onAddPointMarker,
    revealControls,
    showSeekFeedback,
    shortcutsEnabled,
  ]);

  const primaryTrack = useMemo(
    () => subtitles.find((t) => t.id === activeSubtitleId) || null,
    [subtitles, activeSubtitleId]
  );
  const secondaryTrack = useMemo(
    () => subtitles.find((t) => t.id === secondarySubtitleId && t.id !== activeSubtitleId) || null,
    [subtitles, secondarySubtitleId, activeSubtitleId]
  );

  const primaryCues = useMemo(
    () => (primaryTrack ? findActiveCues(primaryTrack.cues, currentTime, subtitleStyle.offsetSeconds) : []),
    [primaryTrack, currentTime, subtitleStyle.offsetSeconds]
  );
  const secondaryCues = useMemo(
    () => (secondaryTrack ? findActiveCues(secondaryTrack.cues, currentTime, subtitleStyle.offsetSeconds) : []),
    [secondaryTrack, currentTime, subtitleStyle.offsetSeconds]
  );

  const progressPct = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;
  const bufferedPct = duration > 0 ? Math.min(100, (bufferedEnd / duration) * 100) : 0;

  const seekFromClientX = (clientX: number) => {
    const bar = progressRef.current;
    if (!bar || !duration) return;
    const rect = bar.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    onSeek(ratio * duration);
  };

  const handleProgressHover = (e: React.MouseEvent<HTMLDivElement>) => {
    const bar = progressRef.current;
    if (!bar || !duration) return;
    const rect = bar.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    setHoverPct(ratio * 100);
    setHoverTime(ratio * duration);
  };

  const rangeMarkers = useMemo(
    () => markers.filter((m) => m.type === 'range' && m.endTime !== undefined && m.endTime > m.startTime),
    [markers]
  );

  const pointMarkers = useMemo(
    () => markers.filter((m) => m.type === 'point'),
    [markers]
  );

  const hoveredMarker = useMemo(() => {
    if (hoverTime === null || !duration || markers.length === 0) return null;
    const tol = Math.max(0.6, duration * 0.018);
    return (
      markers.find((m) =>
        m.type === 'range' && m.endTime !== undefined
          ? hoverTime >= m.startTime - tol * 0.5 && hoverTime <= m.endTime + tol * 0.5
          : Math.abs(hoverTime - m.startTime) <= tol
      ) || null
    );
  }, [hoverTime, duration, markers]);

  const handleDoubleClick = (e: React.MouseEvent<HTMLElement>) => {
    if (!containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const xRatio = (e.clientX - rect.left) / rect.width;
    if (xRatio < 0.32) {
      onSkip(-10);
      showSeekFeedback('left', '-10 秒');
    } else if (xRatio > 0.68) {
      onSkip(10);
      showSeekFeedback('right', '+10 秒');
    } else {
      toggleFullscreen();
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    setIsDraggingStage(false);
    if (hasDroppedDirectory(e.dataTransfer)) {
      return; // Bubble up to global window drop handler to keep folder structure
    }
    e.preventDefault();
    e.stopPropagation();
    const files = Array.from(e.dataTransfer.files || []);
    if (files.length) onDropFiles(files);
  };

  const videoFitClass =
    aspectRatio === 'cover'
      ? 'object-cover w-full h-full'
      : aspectRatio === '16:9'
        ? 'object-fill aspect-video w-full max-h-full'
        : aspectRatio === '4:3'
          ? 'object-fill aspect-[4/3] max-h-full max-w-full'
          : 'object-contain w-full h-full';

  const canCacheCurrent = item && !isStreamOnlyFormat(item.format) && !item.localPath && !item.needsRebind;
  const showControls = controlsVisible || openMenu !== 'none' || audioOnlyMode || Boolean(item?.needsRebind);

  return (
    <div
      ref={containerRef}
      className={`cinema-stage relative w-full select-none overflow-hidden bg-black ${
        isFullscreen ? 'h-screen w-screen rounded-none' : 'aspect-video rounded-2xl border border-white/8'
      } ${!showControls ? 'cursor-none' : ''}`}
      onMouseMove={revealControls}
      onMouseLeave={() => {
        isHoveringControlsRef.current = false;
        if (isPlaying && openMenu === 'none' && !audioOnlyMode) {
          setControlsVisible(false);
        }
      }}
      onDragOver={(e) => {
        e.preventDefault();
        setIsDraggingStage(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setIsDraggingStage(false);
      }}
      onDrop={handleDrop}
    >
      {/* Underlying video element always mounted so audio keeps playing in background mode */}
      <video
        ref={videoRef}
        playsInline
        preload="auto"
        poster={item?.poster}
        className={`block bg-black transition-opacity duration-200 ${videoFitClass} ${
          audioOnlyMode ? 'opacity-0 pointer-events-none' : 'opacity-100'
        }`}
        onClick={() => {
          if (openMenu !== 'none') {
            setOpenMenu('none');
            return;
          }
          onTogglePlay();
          revealControls();
        }}
        onDoubleClick={handleDoubleClick}
      />

      {/* Audio-only Background Listening Overlay */}
      {audioOnlyMode && item && (
        <div
          className="absolute inset-0 z-10 flex flex-col items-center justify-center bg-[#0D0F13] px-6 text-center"
          onClick={() => {
            if (openMenu !== 'none') setOpenMenu('none');
          }}
        >
          <div className="relative h-28 w-48 overflow-hidden rounded-xl border border-white/10 bg-[#15181F] shadow-lg sm:h-36 sm:w-64">
            {item.poster && !posterFailed ? (
              <img
                src={item.poster}
                alt={item.title}
                referrerPolicy="no-referrer"
                onError={() => setPosterFailed(true)}
                className="h-full w-full object-cover opacity-80"
              />
            ) : (
              <div className="flex h-full w-full items-center justify-center text-[#6B7280]">
                <Headphones className="w-8 h-8" />
              </div>
            )}
          </div>
          <h3 className="mt-5 max-w-lg truncate text-lg font-semibold text-[#F1F2F4]">{item.title}</h3>
          <p className="mt-1.5 text-xs text-[#9CA3AF]">
            后台听音模式 · 已开启系统锁屏媒体控制
          </p>
          <button
            type="button"
            onClick={onToggleAudioOnly}
            className="mt-4 inline-flex items-center gap-2 rounded-lg border border-white/14 bg-white/[0.04] px-4 py-2 text-xs font-medium text-[#E5E7EB] hover:bg-white/10 transition-colors cursor-pointer"
          >
            恢复视频画面
          </button>
        </div>
      )}

      {/* Empty State when no video selected */}
      {!item && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-[#0D0F13] px-6 text-center">
          <p className="text-base font-medium text-[#F1F2F4]">尚未选择视频</p>
          <p className="mt-1.5 text-sm text-[#9CA3AF]">从右侧播放列表选择，或直接将视频文件拖入窗口</p>
          <button
            type="button"
            onClick={onOpenAddModal}
            className="mt-5 rounded-lg bg-[#E5A93C] px-4 py-2 text-sm font-medium text-[#0A0B0D] hover:bg-[#F0B951] transition-colors cursor-pointer"
          >
            导入视频
          </button>
        </div>
      )}

      {/* Rebind Overlay for browser-only local references across reloads */}
      {item && item.needsRebind && (
        <div className="absolute inset-0 z-25 flex flex-col items-center justify-center bg-[#0A0B0D]/92 px-6 text-center">
          <FolderOpen className="w-8 h-8 text-[#E5A93C]" aria-hidden="true" />
          <p className="mt-3 max-w-md text-sm font-medium text-[#F1F2F4]">{item.title}</p>
          <p className="mt-1.5 max-w-md text-xs leading-relaxed text-[#9CA3AF]">
            仅记录了原文件引用（未复制视频文件）
            {savedResumeTime >= 2 ? `，已保存进度 ${formatTime(savedResumeTime)}` : ''}。
            请重新授权读取或直接把原视频拖入窗口继续播放。
          </p>
          <button
            type="button"
            onClick={() => onRequestRebind?.(item)}
            className="mt-5 inline-flex items-center gap-2 rounded-lg bg-[#E5A93C] px-4 py-2 text-xs font-semibold text-[#0A0B0D] hover:bg-[#F0B951] transition-colors cursor-pointer"
          >
            <FolderOpen className="w-4 h-4" />
            <span>{item.hasFileHandle ? '恢复访问并续播' : '选择原文件续播'}</span>
          </button>
        </div>
      )}

      {/* Buffering indicator (no backdrop-blur over video layer to preserve GPU overlay) */}
      {item && isBuffering && !error && !audioOnlyMode && (
        <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-full bg-black/70 text-[#F1F2F4]">
            <Loader2 className="w-6 h-6 animate-spin" />
          </div>
        </div>
      )}

      {/* Double-click / arrow seek feedback */}
      {seekFeedback && !audioOnlyMode && (
        <div
          className={`pointer-events-none absolute top-1/2 z-20 -translate-y-1/2 rounded-xl bg-black/75 px-4 py-2 text-sm font-medium text-[#F1F2F4] ${
            seekFeedback.side === 'left' ? 'left-8' : 'right-8'
          }`}
        >
          {seekFeedback.text}
        </div>
      )}

      {/* Error overlay */}
      {error && (
        <div className="absolute inset-0 z-30 flex flex-col items-center justify-center bg-[#0A0B0D]/92 px-6 text-center">
          <AlertCircle className="w-8 h-8 text-amber-400" aria-hidden="true" />
          <p className="mt-3 max-w-md text-sm leading-relaxed text-[#E5E7EB]">{error}</p>
          <div className="mt-5 flex items-center gap-3">
            <button
              type="button"
              onClick={onRetry}
              className="rounded-lg bg-[#E5A93C] px-4 py-2 text-xs font-semibold text-[#0A0B0D] hover:bg-[#F0B951] transition-colors cursor-pointer"
            >
              重新加载
            </button>
            <button
              type="button"
              onClick={onOpenAddModal}
              className="rounded-lg border border-white/14 px-4 py-2 text-xs font-medium text-[#D1D5DB] hover:bg-white/8 transition-colors cursor-pointer"
            >
              更换片源
            </button>
          </div>
        </div>
      )}

      {/* Drag & drop overlay */}
      {isDraggingStage && (
        <div className="pointer-events-none absolute inset-0 z-40 flex flex-col items-center justify-center bg-[#0A0B0D]/80 backdrop-blur-sm border-2 border-dashed border-[#E5A93C] rounded-2xl">
          <p className="text-base font-semibold text-[#F1F2F4]">松开以加载视频或字幕文件</p>
          <p className="mt-1 text-xs text-[#9CA3AF]">支持 MP4 / WebM / MOV / MKV / FLV 及 SRT / VTT / ASS 字幕</p>
        </div>
      )}

      {/* Custom Subtitle Overlay (compositor-friendly transform, no backdrop-blur readback over video) */}
      {!audioOnlyMode && (primaryCues.length > 0 || secondaryCues.length > 0) && (
        <div
          className="pointer-events-none absolute inset-x-0 z-20 flex flex-col items-center px-4 text-center transition-transform duration-150 will-change-transform"
          style={{
            bottom: `${subtitleStyle.bottomOffset}px`,
            transform: showControls ? 'translateY(-56px)' : 'translateY(0)',
          }}
        >
          <div
            className="max-w-[85%] rounded-lg px-3.5 py-1.5"
            style={{
              backgroundColor: `rgba(8, 9, 12, ${subtitleStyle.bgOpacity})`,
            }}
          >
            {primaryCues.map((cue) => (
              <div
                key={`p-${cue.id}`}
                className="font-medium leading-snug text-[#F9FAFB] whitespace-pre-line"
                style={{
                  fontSize: `${subtitleStyle.fontSize}px`,
                  textShadow: subtitleStyle.bgOpacity < 0.25 ? '0 2px 6px rgba(0,0,0,0.92)' : 'none',
                }}
              >
                {cue.text}
              </div>
            ))}
            {secondaryCues.map((cue) => (
              <div
                key={`s-${cue.id}`}
                className="mt-1 font-normal leading-snug text-[#D1D5DB] whitespace-pre-line"
                style={{
                  fontSize: `${Math.max(13, Math.round(subtitleStyle.fontSize * 0.78))}px`,
                  textShadow: subtitleStyle.bgOpacity < 0.25 ? '0 2px 6px rgba(0,0,0,0.92)' : 'none',
                }}
              >
                {cue.text}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Top Scrim & Minimal Title Bar */}
      {item && (
        <div
          className={`pointer-events-none absolute inset-x-0 top-0 z-20 flex items-center justify-between gap-4 bg-gradient-to-b from-black/75 via-black/35 to-transparent px-4 pt-3.5 pb-10 transition-opacity duration-200 sm:px-6 ${
            showControls ? 'opacity-100' : 'opacity-0'
          }`}
        >
          <div className="min-w-0">
            <div className="truncate text-sm font-medium text-[#F1F2F4] sm:text-base">{item.title}</div>
            <div className="mt-0.5 flex items-center gap-2 text-xs text-[#D1D5DB]/80">
              <span>{item.format}</span>
              <span aria-hidden="true">·</span>
              <span>{engineName}</span>
              {castState === 'connected' && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-[#E5A93C]">已投屏到电视</span>
                </>
              )}
              {isCached && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-[#E5A93C]">已离线缓存</span>
                </>
              )}
              {activeLoopRange && (
                <>
                  <span aria-hidden="true">·</span>
                  <button
                    type="button"
                    onClick={onClearLoopRange}
                    className="pointer-events-auto font-mono-num text-[#E5A93C] hover:underline cursor-pointer"
                  >
                    循环 {formatTime(activeLoopRange.start)}–{formatTime(activeLoopRange.end)}（取消）
                  </button>
                </>
              )}
            </div>
          </div>

          <div className="pointer-events-auto flex items-center gap-1 shrink-0">
            {canCacheCurrent && (
              <button
                type="button"
                onClick={onCacheToggle}
                aria-label={isCached ? '已离线缓存' : '离线缓存此视频'}
                title={isCached ? '已离线缓存（点击移除）' : '离线缓存至本机'}
                className={`inline-flex h-9 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  isCached
                    ? 'text-[#E5A93C] bg-black/45 hover:bg-black/65'
                    : 'text-[#F1F2F4] bg-black/35 hover:bg-black/60'
                }`}
              >
                {cacheProgress && cacheProgress.status === 'downloading' ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span className="font-mono-num">{cacheProgress.percent}%</span>
                  </>
                ) : isCached ? (
                  <>
                    <Check className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">已缓存</span>
                  </>
                ) : (
                  <>
                    <Download className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">缓存</span>
                  </>
                )}
              </button>
            )}

            <button
              type="button"
              onClick={onToggleAudioOnly}
              aria-label={audioOnlyMode ? '恢复画面' : '后台听音模式'}
              title={audioOnlyMode ? '恢复画面' : '后台纯音频播放'}
              className={`flex h-9 w-9 items-center justify-center rounded-lg transition-colors cursor-pointer ${
                audioOnlyMode
                  ? 'bg-[#E5A93C]/20 text-[#E5A93C]'
                  : 'bg-black/35 text-[#F1F2F4] hover:bg-black/60'
              }`}
            >
              <Headphones className="w-4 h-4" />
            </button>

            {onTogglePlaylist && !playlistOpen && (
              <button
                type="button"
                onClick={onTogglePlaylist}
                aria-label="展开播放列表"
                title="展开播放列表"
                className="hidden lg:flex h-9 items-center gap-1.5 rounded-lg bg-black/35 px-2.5 text-xs font-medium text-[#F1F2F4] hover:bg-black/60 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <PanelRightOpen className="w-4 h-4" />
                <span>列表</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Center Play Affordance when paused */}
      {item && !item.needsRebind && !isPlaying && !error && !isBuffering && !audioOnlyMode && (
        <button
          type="button"
          onClick={onTogglePlay}
          aria-label="播放"
          className={`absolute left-1/2 top-1/2 z-20 flex h-16 w-16 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-black/60 text-[#F1F2F4] border border-white/15 hover:bg-[#E5A93C] hover:text-[#0A0B0D] hover:border-transparent transition-all duration-200 cursor-pointer ${
            showControls ? 'opacity-100' : 'opacity-0 pointer-events-none'
          }`}
        >
          <Play className="w-7 h-7 fill-current ml-0.5" />
        </button>
      )}

      {/* Bottom Scrim & Control Bar */}
      <div
        onMouseEnter={() => {
          isHoveringControlsRef.current = true;
          if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
          setControlsVisible(true);
        }}
        onMouseLeave={() => {
          isHoveringControlsRef.current = false;
          revealControls();
        }}
        className={`absolute inset-x-0 bottom-0 z-30 bg-gradient-to-t from-black/90 via-black/60 to-transparent px-3 pt-10 pb-3 transition-opacity duration-200 sm:px-5 sm:pb-4 ${
          showControls ? 'opacity-100' : 'pointer-events-none opacity-0'
        }`}
      >
        {/* Scrubber Track */}
        <div
          ref={progressRef}
          role="slider"
          aria-label="播放进度"
          aria-valuemin={0}
          aria-valuemax={Math.round(duration || 0)}
          aria-valuenow={Math.round(currentTime)}
          tabIndex={0}
          className="group relative flex h-5 w-full cursor-pointer items-center"
          onClick={(e) => seekFromClientX(e.clientX)}
          onMouseMove={handleProgressHover}
          onMouseLeave={() => setHoverTime(null)}
        >
          {hoverTime !== null && (
            <div
              className="pointer-events-none absolute bottom-7 -translate-x-1/2 rounded-lg bg-[#121418] border border-white/15 px-2.5 py-1.5 text-[11px] text-[#F1F2F4] shadow-xl max-w-[260px]"
              style={{left: `${Math.max(12, Math.min(88, hoverPct))}%`}}
            >
              <div className="flex items-center gap-1.5 whitespace-nowrap">
                {hoveredMarker && (
                  <span
                    className="inline-block h-2 w-2 rounded-full shrink-0"
                    style={{backgroundColor: getMarkerColor(hoveredMarker)}}
                  />
                )}
                <span className="font-mono-num text-[#F1F2F4]">
                  {hoveredMarker && hoveredMarker.type === 'range' && hoveredMarker.endTime !== undefined
                    ? `${formatTime(hoveredMarker.startTime)} – ${formatTime(hoveredMarker.endTime)}`
                    : formatTime(hoverTime)}
                </span>
                {hoveredMarker && (
                  <span className="text-[10px] text-[#9CA3AF]">
                    {hoveredMarker.type === 'range' ? '时间段' : '时间点'}
                  </span>
                )}
              </div>
              {hoveredMarker && hasCustomMarkerNote(hoveredMarker) && (
                <div className="mt-1 border-t border-white/10 pt-1 text-[11px] leading-snug text-[#D1D5DB] break-words">
                  {hoveredMarker.label}
                </div>
              )}
            </div>
          )}

          {/* Range marker track sitting distinctly above the playback bar */}
          {duration > 0 && rangeMarkers.length > 0 && (
              <div className="pointer-events-none absolute inset-x-0 top-[2px] h-[5px]">
                {rangeMarkers.map((m) => {
                    const left = Math.max(0, Math.min(100, (m.startTime / duration) * 100));
                    const right = Math.max(left, Math.min(100, ((m.endTime as number) / duration) * 100));
                    const color = getMarkerColor(m);
                    const isHovered = hoveredMarker?.id === m.id;
                    return (
                      <div
                        key={`band-${m.id}`}
                        className="absolute inset-y-0 rounded-full transition-all duration-150"
                        style={{
                          left: `${left}%`,
                          width: `${Math.max(0.8, right - left)}%`,
                          backgroundColor: color,
                          opacity: isHovered ? 1 : 0.85,
                          boxShadow: isHovered ? `0 0 8px ${color}` : `0 0 3px ${color}80`,
                        }}
                      />
                    );
                  })}
              </div>
            )}

          <div className="relative h-1 w-full rounded-full bg-white/22 transition-transform duration-150 group-hover:scale-y-150">
            <div
              className="absolute inset-y-0 left-0 rounded-full bg-white/32"
              style={{width: `${bufferedPct}%`}}
            />
            {/* Range marker translucent fill + crisp start/end boundary ticks on track */}
            {duration > 0 &&
              rangeMarkers.map((m) => {
                  const left = Math.max(0, Math.min(100, (m.startTime / duration) * 100));
                  const right = Math.max(left, Math.min(100, ((m.endTime as number) / duration) * 100));
                  const color = getMarkerColor(m);
                  return (
                    <div
                      key={m.id}
                      className="absolute inset-y-0 border-x-[2px]"
                      style={{
                        left: `${left}%`,
                        width: `${Math.max(0.8, right - left)}%`,
                        backgroundColor: `${color}55`,
                        borderColor: color,
                      }}
                    />
                  );
                })}
            <div
              className="absolute inset-y-0 left-0 rounded-full bg-[#E5A93C]"
              style={{width: `${progressPct}%`}}
            />
            {/* Point marker pins */}
            {duration > 0 &&
              pointMarkers.map((m) => {
                  const left = Math.max(0, Math.min(100, (m.startTime / duration) * 100));
                  return (
                    <div
                      key={m.id}
                      className="absolute -top-[5px] flex flex-col items-center -translate-x-1/2"
                      style={{left: `${left}%`}}
                    >
                      <span className="h-[5px] w-[5px] rounded-full bg-[#FDE68A] shadow-sm" />
                      <span className="h-[8px] w-[1.5px] bg-[#FDE68A]/90" />
                    </div>
                  );
                })}
            {/* Pending range start indicator */}
            {duration > 0 && pendingRangeStart !== null && (
              <div
                className="absolute top-1/2 h-3.5 w-[2px] -translate-x-1/2 -translate-y-1/2 bg-[#38BDF8]"
                style={{left: `${Math.max(0, Math.min(100, (pendingRangeStart / duration) * 100))}%`}}
              />
            )}
          </div>
          <div
            className="pointer-events-none absolute h-3.5 w-3.5 -translate-x-1/2 rounded-full bg-[#F1F2F4] border-2 border-[#E5A93C] shadow-md transition-transform duration-150 scale-0 group-hover:scale-100"
            style={{left: `${progressPct}%`}}
          />
        </div>

        {/* Control Buttons Row */}
        <div className="mt-1 flex items-center justify-between gap-2">
          {/* Left: Transport + Time + Volume */}
          <div className="flex items-center gap-0.5 sm:gap-1 min-w-0">
            <button
              type="button"
              onClick={onPrev}
              aria-label="上一个视频"
              className="hidden sm:flex h-10 w-9 items-center justify-center rounded-lg text-[#E5E7EB] hover:bg-white/10 hover:text-white transition-colors cursor-pointer"
            >
              <SkipBack className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={onTogglePlay}
              aria-label={isPlaying ? '暂停' : '播放'}
              className="flex h-10 w-10 items-center justify-center rounded-lg text-[#F1F2F4] hover:bg-white/10 transition-colors cursor-pointer"
            >
              {isPlaying ? <Pause className="w-5 h-5 fill-current" /> : <Play className="w-5 h-5 fill-current" />}
            </button>

            <button
              type="button"
              onClick={onNext}
              aria-label="下一个视频"
              className="hidden sm:flex h-10 w-9 items-center justify-center rounded-lg text-[#E5E7EB] hover:bg-white/10 hover:text-white transition-colors cursor-pointer"
            >
              <SkipForward className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => {
                onSkip(-10);
                showSeekFeedback('left', '-10 秒');
              }}
              aria-label="快退 10 秒"
              title="快退 10 秒"
              className="hidden md:flex h-10 w-9 items-center justify-center rounded-lg text-[#D1D5DB] hover:bg-white/10 hover:text-white transition-colors cursor-pointer"
            >
              <RotateCcw className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => {
                onSkip(10);
                showSeekFeedback('right', '+10 秒');
              }}
              aria-label="快进 10 秒"
              title="快进 10 秒"
              className="hidden md:flex h-10 w-9 items-center justify-center rounded-lg text-[#D1D5DB] hover:bg-white/10 hover:text-white transition-colors cursor-pointer"
            >
              <RotateCw className="w-4 h-4" />
            </button>

            {/* Volume */}
            <div className="flex items-center gap-1 ml-0.5">
              <button
                type="button"
                onClick={onToggleMute}
                aria-label={muted || volume === 0 ? '取消静音' : '静音'}
                className="flex h-10 w-9 items-center justify-center rounded-lg text-[#E5E7EB] hover:bg-white/10 hover:text-white transition-colors cursor-pointer"
              >
                {muted || volume === 0 ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
              </button>
              <input
                type="range"
                aria-label="音量"
                min={0}
                max={1}
                step={0.02}
                value={muted ? 0 : volume}
                onChange={(e) => onChangeVolume(Number(e.target.value))}
                className="cinema-slider hidden w-20 lg:block"
              />
            </div>

            <div className="font-mono-num ml-1.5 text-xs text-[#D1D5DB] whitespace-nowrap shrink-0">
              <span className="text-[#F1F2F4]">{formatTime(currentTime)}</span>
              <span className="mx-1 text-[#6B7280]">/</span>
              <span>{formatTime(duration)}</span>
            </div>
          </div>

          {/* Right: Speed, Subtitles, Quality, Aspect, Cast, PiP, Fullscreen */}
          <div className="relative flex items-center gap-0.5 sm:gap-1 shrink-0">
            {/* Quality Selector (HLS / DASH multi-bitrate) */}
            {qualities.length > 0 && (
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setOpenMenu(openMenu === 'quality' ? 'none' : 'quality')}
                  className="font-mono-num h-9 rounded-lg px-2 text-xs font-medium text-[#E5E7EB] hover:bg-white/10 hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {activeQuality === -1
                    ? '自动'
                    : qualities.find((q) => q.index === activeQuality)?.label || '自动'}
                </button>
                {openMenu === 'quality' && (
                  <div className="absolute right-0 bottom-12 w-32 rounded-xl bg-[#14171D]/95 border border-white/10 p-1.5 shadow-2xl">
                    <button
                      type="button"
                      onClick={() => {
                        onSelectQuality(-1);
                        setOpenMenu('none');
                      }}
                      className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-xs cursor-pointer ${
                        activeQuality === -1 ? 'bg-[#E5A93C]/18 text-[#E5A93C]' : 'text-[#E5E7EB] hover:bg-white/8'
                      }`}
                    >
                      <span>自动画质</span>
                      {activeQuality === -1 && <Check className="w-3.5 h-3.5" />}
                    </button>
                    {qualities.map((q) => (
                      <button
                        key={q.index}
                        type="button"
                        onClick={() => {
                          onSelectQuality(q.index);
                          setOpenMenu('none');
                        }}
                        className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-xs font-mono-num cursor-pointer ${
                          activeQuality === q.index ? 'bg-[#E5A93C]/18 text-[#E5A93C]' : 'text-[#E5E7EB] hover:bg-white/8'
                        }`}
                      >
                        <span>{q.label}</span>
                        {activeQuality === q.index && <Check className="w-3.5 h-3.5" />}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Playback Speed Menu */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setOpenMenu(openMenu === 'speed' ? 'none' : 'speed')}
                aria-label="播放倍速"
                className={`font-mono-num inline-flex h-9 items-center justify-center rounded-lg px-2.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  playbackRate !== 1
                    ? 'text-[#E5A93C] bg-[#E5A93C]/12 hover:bg-[#E5A93C]/20'
                    : 'text-[#E5E7EB] hover:bg-white/10 hover:text-white'
                }`}
              >
                {playbackRate === 1 ? '倍速' : `${playbackRate.toFixed(playbackRate % 1 === 0 ? 1 : 2)}×`}
              </button>

              {openMenu === 'speed' && (
                <div className="absolute right-0 bottom-12 w-56 rounded-xl bg-[#14171D]/95 border border-white/10 p-3 shadow-2xl">
                  <div className="flex items-center justify-between text-xs mb-2">
                    <span className="text-[#9CA3AF]">播放速度</span>
                    <span className="font-mono-num font-medium text-[#E5A93C]">{playbackRate.toFixed(2)}×</span>
                  </div>
                  <div className="grid grid-cols-3 gap-1">
                    {SPEED_PRESETS.map((rate) => (
                      <button
                        key={rate}
                        type="button"
                        onClick={() => {
                          onChangeRate(rate);
                          setOpenMenu('none');
                        }}
                        className={`font-mono-num rounded-lg py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                          playbackRate === rate
                            ? 'bg-[#E5A93C] text-[#0A0B0D]'
                            : 'bg-white/[0.04] text-[#E5E7EB] hover:bg-white/12'
                        }`}
                      >
                        {rate}×
                      </button>
                    ))}
                  </div>
                  <div className="mt-3 pt-2.5 border-t border-white/8">
                    <input
                      type="range"
                      min={0.5}
                      max={3}
                      step={0.05}
                      value={playbackRate}
                      aria-label="自定义倍速滑块"
                      onChange={(e) => onChangeRate(Number(e.target.value))}
                      className="cinema-slider w-full"
                    />
                  </div>
                </div>
              )}
            </div>

            {/* Subtitles button */}
            <button
              type="button"
              onClick={onOpenSubtitles}
              aria-label="字幕管理"
              title="字幕设置与加载 (C)"
              className={`relative flex h-10 w-9 items-center justify-center rounded-lg transition-colors cursor-pointer ${
                activeSubtitleId
                  ? 'text-[#E5A93C] hover:bg-white/10'
                  : 'text-[#E5E7EB] hover:bg-white/10 hover:text-white'
              }`}
            >
              <Subtitles className="w-4 h-4" />
            </button>

            {/* Aspect Ratio / More Settings */}
            <div className="relative hidden sm:block">
              <button
                type="button"
                onClick={() => setOpenMenu(openMenu === 'settings' ? 'none' : 'settings')}
                aria-label="画幅比例"
                title="画幅比例"
                className="flex h-10 w-9 items-center justify-center rounded-lg text-[#E5E7EB] hover:bg-white/10 hover:text-white transition-colors cursor-pointer"
              >
                <SlidersHorizontal className="w-4 h-4" />
              </button>
              {openMenu === 'settings' && (
                <div className="absolute right-0 bottom-12 w-40 rounded-xl bg-[#14171D]/95 border border-white/10 p-1.5 shadow-2xl">
                  <div className="px-2.5 py-1.5 text-[11px] text-[#6B7280]">画面比例</div>
                  {ASPECT_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => {
                        onChangeAspectRatio(opt.value);
                        setOpenMenu('none');
                      }}
                      className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-xs transition-colors cursor-pointer ${
                        aspectRatio === opt.value
                          ? 'bg-[#E5A93C]/18 text-[#E5A93C]'
                          : 'text-[#E5E7EB] hover:bg-white/8'
                      }`}
                    >
                      <span>{opt.label}</span>
                      {aspectRatio === opt.value && <Check className="w-3.5 h-3.5" />}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* TV Cast */}
            <button
              type="button"
              onClick={onOpenCast}
              aria-label="投屏到电视"
              title="投屏到电视"
              className={`flex h-10 w-9 items-center justify-center rounded-lg transition-colors cursor-pointer ${
                castState === 'connected'
                  ? 'text-[#E5A93C] bg-[#E5A93C]/14'
                  : 'text-[#E5E7EB] hover:bg-white/10 hover:text-white'
              }`}
            >
              <Cast className="w-4 h-4" />
            </button>

            {/* Picture-in-Picture */}
            <button
              type="button"
              onClick={togglePiP}
              aria-label="画中画"
              title="画中画小窗 (P)"
              className="hidden sm:flex h-10 w-9 items-center justify-center rounded-lg text-[#E5E7EB] hover:bg-white/10 hover:text-white transition-colors cursor-pointer"
            >
              <PictureInPicture2 className="w-4 h-4" />
            </button>

            {/* Fullscreen */}
            <button
              type="button"
              onClick={toggleFullscreen}
              aria-label={isFullscreen ? '退出全屏' : '全屏'}
              title="全屏 (F)"
              className="flex h-10 w-9 items-center justify-center rounded-lg text-[#E5E7EB] hover:bg-white/10 hover:text-white transition-colors cursor-pointer"
            >
              {isFullscreen ? <Minimize className="w-4 h-4" /> : <Maximize className="w-4 h-4" />}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
