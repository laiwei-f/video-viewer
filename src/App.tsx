import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  Cast,
  Check,
  Download,
  Film,
  HardDrive,
  Headphones,
  Info,
  Loader2,
  Maximize2,
  Pause,
  Play,
  Plus,
  Repeat,
  Repeat1,
  Subtitles,
  WifiOff,
} from 'lucide-react';
import {AddMediaModal} from './components/AddMediaModal';
import {CastModal} from './components/CastModal';
import {FormatSupportView} from './components/FormatSupportView';
import {MediaLibrary} from './components/MediaLibrary';
import {OfflineCacheView} from './components/OfflineCacheView';
import {PWAInstallButton} from './components/PWAInstallButton';
import {SubtitlePanel} from './components/SubtitlePanel';
import {VideoPlayer} from './components/VideoPlayer';
import {useCastController} from './hooks/useCastController';
import {useMediaEngine} from './hooks/useMediaEngine';
import {useMediaSession} from './hooks/useMediaSession';
import {useOnlineStatus} from './hooks/useOnlineStatus';
import type {
  AppSection,
  AspectRatioMode,
  CacheProgress,
  PlaybackPreferences,
  SubtitleStyle,
  SubtitleTrack,
  VideoItem,
} from './types/media';
import {
  detectVideoFormat,
  formatBytes,
  formatTime,
  getDisplayTitleFromName,
  isStreamOnlyFormat,
} from './utils/format';
import {
  cacheLocalFile,
  cacheVideoFromUrl,
  clearAllCachedRecords,
  deleteCachedRecord,
  getCachedRecord,
  getStorageUsage,
  listCachedRecords,
} from './utils/offlineCache';
import {SAMPLE_VIDEOS} from './utils/sampleLibrary';
import {fetchSubtitleTrack, readSubtitleFile} from './utils/subtitleParser';

const PREFS_KEY = 'purereel_prefs_v1';
const POSITIONS_KEY = 'purereel_positions_v1';
const STREAMS_KEY = 'purereel_streams_v1';

const DEFAULT_PREFS: PlaybackPreferences = {
  playbackRate: 1,
  volume: 0.9,
  muted: false,
  aspectRatio: 'contain',
  autoPlayNext: true,
  loopMode: 'none',
  subtitleStyle: {
    fontSize: 20,
    bgOpacity: 0.55,
    offsetSeconds: 0,
    bottomOffset: 34,
  },
};

function loadJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

export default function App() {
  const isOnline = useOnlineStatus();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const blobUrlsRef = useRef<Map<string, string>>(new Map());
  const localFilesRef = useRef<Map<string, File>>(new Map());
  const lastSaveRef = useRef<number>(0);

  const [section, setSection] = useState<AppSection>('cinema');
  const [prefs, setPrefs] = useState<PlaybackPreferences>(() => ({
    ...DEFAULT_PREFS,
    ...loadJson<Partial<PlaybackPreferences>>(PREFS_KEY, {}),
    subtitleStyle: {
      ...DEFAULT_PREFS.subtitleStyle,
      ...(loadJson<Partial<PlaybackPreferences>>(PREFS_KEY, {}).subtitleStyle || {}),
    },
  }));
  const [positions, setPositions] = useState<Record<string, number>>(() =>
    loadJson<Record<string, number>>(POSITIONS_KEY, {})
  );

  // Media library state
  const [library, setLibrary] = useState<VideoItem[]>(() => {
    const savedStreams = loadJson<VideoItem[]>(STREAMS_KEY, []);
    return [...savedStreams, ...SAMPLE_VIDEOS];
  });
  const [activeId, setActiveId] = useState<string>(SAMPLE_VIDEOS[0].id);
  const [resolvedSrc, setResolvedSrc] = useState<string | null>(SAMPLE_VIDEOS[0].src);
  const [reloadSeed, setReloadSeed] = useState(0);

  // Offline cache state
  const [cachedIds, setCachedIds] = useState<Set<string>>(new Set());
  const [cacheProgressMap, setCacheProgressMap] = useState<Record<string, CacheProgress>>({});
  const [storageUsage, setStorageUsage] = useState<{usage: number; quota: number}>({usage: 0, quota: 0});

  // Playback runtime state
  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [bufferedEnd, setBufferedEnd] = useState(0);
  const [audioOnlyMode, setAudioOnlyMode] = useState(false);

  // Subtitles state
  const [activeSubtitles, setActiveSubtitles] = useState<SubtitleTrack[]>([]);
  const [activeSubtitleId, setActiveSubtitleId] = useState<string | null>(null);
  const [secondarySubtitleId, setSecondarySubtitleId] = useState<string | null>(null);

  // UI overlays
  const [subtitlePanelOpen, setSubtitlePanelOpen] = useState(false);
  const [castModalOpen, setCastModalOpen] = useState(false);
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 2600);
  }, []);

  const activeItem = useMemo(
    () => library.find((item) => item.id === activeId) || null,
    [library, activeId]
  );

  // Persist prefs & positions
  useEffect(() => {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch {
      // ignore quota errors
    }
  }, [prefs]);

  useEffect(() => {
    try {
      localStorage.setItem(POSITIONS_KEY, JSON.stringify(positions));
    } catch {
      // ignore quota errors
    }
  }, [positions]);

  // Persist added stream URLs
  useEffect(() => {
    try {
      const streams = library.filter((i) => i.sourceKind === 'stream');
      localStorage.setItem(STREAMS_KEY, JSON.stringify(streams));
    } catch {
      // ignore
    }
  }, [library]);

  // Cleanup Blob URLs on unmount
  useEffect(() => {
    const map = blobUrlsRef.current;
    return () => {
      map.forEach((url) => URL.revokeObjectURL(url));
      map.clear();
    };
  }, []);

  const refreshStorageUsage = useCallback(async () => {
    const usage = await getStorageUsage();
    setStorageUsage(usage);
  }, []);

  // Load IndexedDB cached records on startup
  useEffect(() => {
    let mounted = true;
    (async () => {
      const records = await listCachedRecords();
      if (!mounted) return;
      const ids = new Set<string>();
      const localItemsFromDB: VideoItem[] = [];

      for (const rec of records) {
        ids.add(rec.id);
        if (rec.sourceKind === 'local') {
          let blobUrl = blobUrlsRef.current.get(rec.id);
          if (!blobUrl) {
            blobUrl = URL.createObjectURL(rec.blob);
            blobUrlsRef.current.set(rec.id, blobUrl);
          }
          localItemsFromDB.push({
            id: rec.id,
            title: rec.title,
            subtitle: rec.subtitle,
            src: blobUrl,
            poster: rec.poster,
            format: rec.format,
            sourceKind: 'local',
            duration: rec.duration,
            sizeBytes: rec.sizeBytes,
            codecHint: rec.codecHint,
            subtitles: rec.subtitles || [],
            addedAt: rec.cachedAt,
            cached: true,
          });
        }
      }

      setCachedIds(ids);
      if (localItemsFromDB.length > 0) {
        setLibrary((prev) => {
          const existingIds = new Set(prev.map((i) => i.id));
          const fresh = localItemsFromDB.filter((i) => !existingIds.has(i.id));
          return fresh.length ? [...fresh, ...prev] : prev;
        });
      }
      refreshStorageUsage();
    })();
    return () => {
      mounted = false;
    };
  }, [refreshStorageUsage]);

  // Resolve playback URL (prefer IndexedDB offline Blob if cached)
  useEffect(() => {
    if (!activeItem) {
      setResolvedSrc(null);
      return;
    }
    let cancelled = false;

    (async () => {
      if (cachedIds.has(activeItem.id)) {
        const existingBlob = blobUrlsRef.current.get(activeItem.id);
        if (existingBlob) {
          if (!cancelled) setResolvedSrc(existingBlob);
          return;
        }
        const rec = await getCachedRecord(activeItem.id);
        if (rec && !cancelled) {
          const url = URL.createObjectURL(rec.blob);
          blobUrlsRef.current.set(activeItem.id, url);
          setResolvedSrc(url);
          return;
        }
      }
      if (!cancelled) {
        setResolvedSrc(activeItem.src);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [activeItem, cachedIds, reloadSeed]);

  // Load subtitle tracks for active video
  useEffect(() => {
    if (!activeItem) {
      setActiveSubtitles([]);
      setActiveSubtitleId(null);
      setSecondarySubtitleId(null);
      return;
    }
    let cancelled = false;

    (async () => {
      const resolvedTracks: SubtitleTrack[] = [];
      for (const track of activeItem.subtitles) {
        if (track.cues.length > 0) {
          resolvedTracks.push(track);
        } else if (track.url) {
          try {
            const loaded = await fetchSubtitleTrack(track.url, track.label, track.lang);
            resolvedTracks.push({...loaded, id: track.id});
          } catch {
            // keep metadata without cues if offline and uncached
            resolvedTracks.push(track);
          }
        }
      }
      if (!cancelled) {
        setActiveSubtitles(resolvedTracks);
        const firstWithCues = resolvedTracks.find((t) => t.cues.length > 0);
        setActiveSubtitleId(firstWithCues ? firstWithCues.id : null);
        setSecondarySubtitleId(null);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [activeItem]);

  // Media engine hook
  const resumeTime = activeItem ? positions[activeItem.id] : undefined;
  const {engineName, error, qualities, activeQuality, setQuality, clearError} = useMediaEngine(
    videoRef,
    activeItem,
    resolvedSrc,
    resumeTime
  );

  // Cast controller hook
  const cast = useCastController(videoRef);

  // Apply volume, muted, and playbackRate to <video>
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    v.playbackRate = prefs.playbackRate;
  }, [prefs.playbackRate, resolvedSrc]);

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    v.volume = prefs.volume;
    v.muted = prefs.muted;
  }, [prefs.volume, prefs.muted, resolvedSrc]);

  // Navigation helpers
  const selectVideo = useCallback(
    (item: VideoItem, autoPlay = true) => {
      setActiveId(item.id);
      setSection('cinema');
      setCurrentTime(0);
      setDuration(item.duration || 0);
      if (autoPlay) {
        window.setTimeout(() => {
          videoRef.current?.play().catch(() => {});
        }, 180);
      }
    },
    []
  );

  const playNext = useCallback(() => {
    if (library.length === 0) return;
    const idx = library.findIndex((i) => i.id === activeId);
    const nextIdx = (idx + 1) % library.length;
    selectVideo(library[nextIdx], true);
  }, [library, activeId, selectVideo]);

  const playPrev = useCallback(() => {
    if (library.length === 0) return;
    const idx = library.findIndex((i) => i.id === activeId);
    const prevIdx = (idx - 1 + library.length) % library.length;
    selectVideo(library[prevIdx], true);
  }, [library, activeId, selectVideo]);

  // Wire <video> events
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;

    const onPlay = () => setIsPlaying(true);
    const onPause = () => setIsPlaying(false);
    const onWaiting = () => setIsBuffering(true);
    const onPlaying = () => setIsBuffering(false);
    const onCanPlay = () => setIsBuffering(false);
    const onLoadedMeta = () => {
      if (Number.isFinite(v.duration) && v.duration > 0) {
        setDuration(v.duration);
        if (activeId) {
          setLibrary((prev) =>
            prev.map((item) =>
              item.id === activeId && !item.duration ? {...item, duration: v.duration} : item
            )
          );
        }
      }
      v.playbackRate = prefs.playbackRate;
      v.volume = prefs.volume;
      v.muted = prefs.muted;
    };
    const onTimeUpdate = () => {
      setCurrentTime(v.currentTime);
      if (v.buffered.length > 0) {
        setBufferedEnd(v.buffered.end(v.buffered.length - 1));
      }
      const now = Date.now();
      if (activeId && now - lastSaveRef.current > 2500) {
        lastSaveRef.current = now;
        setPositions((prev) => ({...prev, [activeId]: v.currentTime}));
      }
    };
    const onEnded = () => {
      setIsPlaying(false);
      if (activeId) {
        setPositions((prev) => ({...prev, [activeId]: 0}));
      }
      if (prefs.loopMode === 'one') {
        v.currentTime = 0;
        v.play().catch(() => {});
      } else if (prefs.loopMode === 'all' || prefs.autoPlayNext) {
        playNext();
      }
    };

    v.addEventListener('play', onPlay);
    v.addEventListener('pause', onPause);
    v.addEventListener('waiting', onWaiting);
    v.addEventListener('playing', onPlaying);
    v.addEventListener('canplay', onCanPlay);
    v.addEventListener('loadedmetadata', onLoadedMeta);
    v.addEventListener('timeupdate', onTimeUpdate);
    v.addEventListener('ended', onEnded);

    return () => {
      v.removeEventListener('play', onPlay);
      v.removeEventListener('pause', onPause);
      v.removeEventListener('waiting', onWaiting);
      v.removeEventListener('playing', onPlaying);
      v.removeEventListener('canplay', onCanPlay);
      v.removeEventListener('loadedmetadata', onLoadedMeta);
      v.removeEventListener('timeupdate', onTimeUpdate);
      v.removeEventListener('ended', onEnded);
    };
  }, [activeId, prefs.loopMode, prefs.autoPlayNext, prefs.playbackRate, prefs.volume, prefs.muted, playNext]);

  // Media Session API (lock-screen & background playback)
  useMediaSession({
    item: activeItem,
    videoRef,
    isPlaying,
    currentTime,
    duration,
    playbackRate: prefs.playbackRate,
    onPrev: playPrev,
    onNext: playNext,
  });

  // Actions
  const handleTogglePlay = useCallback(() => {
    const v = videoRef.current;
    if (!v || !activeItem) return;
    if (v.paused) {
      v.play().catch(() => {
        showToast('需要用户手动点击播放');
      });
    } else {
      v.pause();
    }
  }, [activeItem, showToast]);

  const handleSeek = useCallback((time: number) => {
    const v = videoRef.current;
    if (!v) return;
    const clamped = Math.max(0, Math.min(v.duration || Infinity, time));
    v.currentTime = clamped;
    setCurrentTime(clamped);
  }, []);

  const handleSkip = useCallback((delta: number) => {
    const v = videoRef.current;
    if (!v) return;
    const clamped = Math.max(0, Math.min(v.duration || Infinity, v.currentTime + delta));
    v.currentTime = clamped;
    setCurrentTime(clamped);
  }, []);

  const handleChangeRate = useCallback((rate: number) => {
    const clamped = Math.max(0.5, Math.min(3, rate));
    setPrefs((prev) => ({...prev, playbackRate: clamped}));
  }, []);

  const handleChangeVolume = useCallback((vol: number) => {
    const clamped = Math.max(0, Math.min(1, vol));
    setPrefs((prev) => ({...prev, volume: clamped, muted: clamped === 0}));
  }, []);

  const handleToggleMute = useCallback(() => {
    setPrefs((prev) => ({...prev, muted: !prev.muted}));
  }, []);

  const handleChangeAspectRatio = useCallback((mode: AspectRatioMode) => {
    setPrefs((prev) => ({...prev, aspectRatio: mode}));
  }, []);

  const handleChangeSubtitleStyle = useCallback((patch: Partial<SubtitleStyle>) => {
    setPrefs((prev) => ({
      ...prev,
      subtitleStyle: {...prev.subtitleStyle, ...patch},
    }));
  }, []);

  const handleToggleSubtitlesQuick = useCallback(() => {
    if (activeSubtitleId) {
      setActiveSubtitleId(null);
      showToast('已关闭字幕');
    } else {
      const first = activeSubtitles.find((t) => t.cues.length > 0);
      if (first) {
        setActiveSubtitleId(first.id);
        showToast(`已开启字幕：${first.label}`);
      } else {
        setSubtitlePanelOpen(true);
      }
    }
  }, [activeSubtitleId, activeSubtitles, showToast]);

  const handleUploadSubtitle = useCallback(
    async (file: File) => {
      try {
        const track = await readSubtitleFile(file);
        if (track.cues.length === 0) {
          showToast('未在该文件中识别到有效字幕时间轴');
          return;
        }
        setActiveSubtitles((prev) => [track, ...prev]);
        setActiveSubtitleId(track.id);
        if (activeId) {
          setLibrary((prev) =>
            prev.map((item) =>
              item.id === activeId ? {...item, subtitles: [track, ...item.subtitles]} : item
            )
          );
        }
        showToast(`已加载字幕：${track.label}（${track.cues.length} 行）`);
      } catch {
        showToast('字幕文件读取失败');
      }
    },
    [activeId, showToast]
  );

  const handleRemoveSubtitle = useCallback(
    (trackId: string) => {
      setActiveSubtitles((prev) => prev.filter((t) => t.id !== trackId));
      if (activeSubtitleId === trackId) setActiveSubtitleId(null);
      if (secondarySubtitleId === trackId) setSecondarySubtitleId(null);
      if (activeId) {
        setLibrary((prev) =>
          prev.map((item) =>
            item.id === activeId
              ? {...item, subtitles: item.subtitles.filter((t) => t.id !== trackId)}
              : item
          )
        );
      }
    },
    [activeId, activeSubtitleId, secondarySubtitleId]
  );

  // Offline Cache Toggle
  const handleCacheToggle = useCallback(
    async (item: VideoItem) => {
      if (isStreamOnlyFormat(item.format)) {
        showToast('HLS / DASH 流媒体不支持整片离线缓存');
        return;
      }

      if (cachedIds.has(item.id)) {
        await deleteCachedRecord(item.id);
        setCachedIds((prev) => {
          const next = new Set(prev);
          next.delete(item.id);
          return next;
        });
        if (item.sourceKind !== 'local') {
          const b = blobUrlsRef.current.get(item.id);
          if (b) {
            URL.revokeObjectURL(b);
            blobUrlsRef.current.delete(item.id);
          }
        }
        refreshStorageUsage();
        showToast(`已移除缓存：${item.title}`);
        return;
      }

      try {
        if (item.sourceKind === 'local') {
          const file = localFilesRef.current.get(item.id);
          if (!file) {
            showToast('请重新导入该本地文件以写入离线缓存');
            return;
          }
          await cacheLocalFile(item, file);
          setCachedIds((prev) => new Set(prev).add(item.id));
          refreshStorageUsage();
          showToast(`已离线保存：${item.title}`);
          return;
        }

        setCacheProgressMap((prev) => ({
          ...prev,
          [item.id]: {
            videoId: item.id,
            loadedBytes: 0,
            totalBytes: item.sizeBytes || 0,
            percent: 0,
            status: 'downloading',
          },
        }));

        // Ensure sample subtitles are hydrated before storing
        const hydratedSubs: SubtitleTrack[] = [];
        for (const sub of item.subtitles) {
          if (sub.cues.length > 0) {
            hydratedSubs.push(sub);
          } else if (sub.url) {
            try {
              hydratedSubs.push(await fetchSubtitleTrack(sub.url, sub.label, sub.lang));
            } catch {
              hydratedSubs.push(sub);
            }
          }
        }

        const record = await cacheVideoFromUrl({...item, subtitles: hydratedSubs}, (loaded, total, percent) => {
          setCacheProgressMap((prev) => ({
            ...prev,
            [item.id]: {videoId: item.id, loadedBytes: loaded, totalBytes: total, percent, status: 'downloading'},
          }));
        });

        const url = URL.createObjectURL(record.blob);
        blobUrlsRef.current.set(item.id, url);

        setCachedIds((prev) => new Set(prev).add(item.id));
        setCacheProgressMap((prev) => {
          const next = {...prev};
          delete next[item.id];
          return next;
        });
        refreshStorageUsage();
        showToast(`已离线缓存：${item.title}（${formatBytes(record.sizeBytes)}）`);
      } catch (err) {
        setCacheProgressMap((prev) => {
          const next = {...prev};
          delete next[item.id];
          return next;
        });
        showToast(err instanceof Error ? err.message : '离线缓存失败');
      }
    },
    [cachedIds, refreshStorageUsage, showToast]
  );

  const handleClearAllCache = useCallback(async () => {
    await clearAllCachedRecords();
    setCachedIds(new Set());
    blobUrlsRef.current.forEach((url, id) => {
      const item = library.find((i) => i.id === id);
      if (item?.sourceKind !== 'local') {
        URL.revokeObjectURL(url);
        blobUrlsRef.current.delete(id);
      }
    });
    refreshStorageUsage();
    showToast('已清空全部离线缓存');
  }, [library, refreshStorageUsage, showToast]);

  // Add local video files
  const handleAddLocalFiles = useCallback(
    async (files: File[], autoCacheOffline: boolean, subtitle?: SubtitleTrack) => {
      const newItems: VideoItem[] = [];
      for (const file of files) {
        const format = detectVideoFormat(file.name, file.type);
        const id = `local-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        const blobUrl = URL.createObjectURL(file);
        blobUrlsRef.current.set(id, blobUrl);
        localFilesRef.current.set(id, file);

        const item: VideoItem = {
          id,
          title: getDisplayTitleFromName(file.name),
          subtitle: `本地文件 · ${format}`,
          src: blobUrl,
          format: format === 'UNKNOWN' ? 'MP4' : format,
          sourceKind: 'local',
          sizeBytes: file.size,
          codecHint: file.type || format,
          subtitles: subtitle ? [subtitle] : [],
          addedAt: Date.now(),
        };
        newItems.push(item);

        if (autoCacheOffline) {
          cacheLocalFile(item, file)
            .then(() => {
              setCachedIds((prev) => new Set(prev).add(id));
              refreshStorageUsage();
            })
            .catch(() => {
              // likely larger than quota, still playable from memory blob
            });
        }
      }

      if (newItems.length > 0) {
        setLibrary((prev) => [...newItems, ...prev]);
        selectVideo(newItems[0], true);
        showToast(
          newItems.length === 1
            ? `已导入：${newItems[0].title}`
            : `已导入 ${newItems.length} 个本地视频`
        );
      }
    },
    [refreshStorageUsage, selectVideo, showToast]
  );

  // Add streaming URL
  const handleAddStreamUrl = useCallback(
    (url: string, title: string, subtitle?: SubtitleTrack) => {
      const format = detectVideoFormat(url);
      const id = `stream-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const item: VideoItem = {
        id,
        title,
        subtitle: `网络串流 · ${format}`,
        src: url,
        format: format === 'UNKNOWN' ? 'MP4' : format,
        sourceKind: 'stream',
        codecHint: format,
        subtitles: subtitle ? [subtitle] : [],
        addedAt: Date.now(),
      };
      setLibrary((prev) => [item, ...prev]);
      selectVideo(item, true);
      showToast(`已添加串流：${title}`);
    },
    [selectVideo, showToast]
  );

  // Remove library item
  const handleRemoveItem = useCallback(
    async (item: VideoItem) => {
      if (cachedIds.has(item.id)) {
        await deleteCachedRecord(item.id);
        setCachedIds((prev) => {
          const next = new Set(prev);
          next.delete(item.id);
          return next;
        });
        refreshStorageUsage();
      }
      const b = blobUrlsRef.current.get(item.id);
      if (b) {
        URL.revokeObjectURL(b);
        blobUrlsRef.current.delete(item.id);
      }
      localFilesRef.current.delete(item.id);

      setLibrary((prev) => {
        const next = prev.filter((i) => i.id !== item.id);
        if (activeId === item.id) {
          setActiveId(next[0]?.id || '');
        }
        return next;
      });
      showToast(`已移除：${item.title}`);
    },
    [activeId, cachedIds, refreshStorageUsage, showToast]
  );

  // Handle drag & drop onto player stage (supports video or subtitle files simultaneously)
  const handleStageDrop = useCallback(
    async (files: File[]) => {
      const subFiles = files.filter((f) => /\.(srt|vtt|ass|ssa)$/i.test(f.name));
      const videoFiles = files.filter((f) => !/\.(srt|vtt|ass|ssa)$/i.test(f.name));

      for (const sf of subFiles) {
        await handleUploadSubtitle(sf);
      }
      if (videoFiles.length > 0) {
        await handleAddLocalFiles(videoFiles, true);
      }
    },
    [handleAddLocalFiles, handleUploadSubtitle]
  );

  const cycleLoopMode = () => {
    setPrefs((prev) => ({
      ...prev,
      loopMode: prev.loopMode === 'none' ? 'all' : prev.loopMode === 'all' ? 'one' : 'none',
    }));
  };

  const navItems: {id: AppSection; label: string; icon: React.ReactNode}[] = [
    {id: 'cinema', label: '影院', icon: <Play className="w-4 h-4" />},
    {id: 'library', label: '媒体库', icon: <Film className="w-4 h-4" />},
    {id: 'offline', label: '离线缓存', icon: <HardDrive className="w-4 h-4" />},
    {id: 'formats', label: '格式支持', icon: <Info className="w-4 h-4" />},
  ];

  const isCinemaVisible = section === 'cinema';
  const activeCached = activeItem ? cachedIds.has(activeItem.id) : false;

  return (
    <div className="min-h-screen bg-[#0A0B0D] text-[#F1F2F4] flex flex-col">
      {/* Top Bar Contract: [Brand title, one line] — [4 nav links] — [1 primary action] */}
      <header className="sticky top-0 z-30 h-14 border-b border-white/8 bg-[#0A0B0D]/90 backdrop-blur-md">
        <div className="mx-auto flex h-full max-w-[1280px] items-center justify-between gap-8 px-4 sm:px-6 lg:px-8">
          {/* Zone 1: Single wordmark */}
          <button
            type="button"
            onClick={() => setSection('cinema')}
            className="font-display text-lg font-semibold tracking-tight text-[#F1F2F4] whitespace-nowrap shrink-0 cursor-pointer"
          >
            净影
          </button>

          {/* Zone 2: 4 single-line text nav links */}
          <nav className="hidden md:flex items-center gap-7 text-sm">
            {navItems.map((nav) => (
              <button
                key={nav.id}
                type="button"
                onClick={() => setSection(nav.id)}
                className={`relative py-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  section === nav.id
                    ? 'text-[#F1F2F4] font-medium'
                    : 'text-[#8C93A0] hover:text-[#F1F2F4]'
                }`}
              >
                {nav.label}
                {section === nav.id && (
                  <span className="absolute inset-x-0 -bottom-[17px] h-[2px] bg-[#E5A93C]" />
                )}
              </button>
            ))}
          </nav>

          {/* Zone 3: Primary action */}
          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => setAddModalOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#E5A93C] px-3.5 py-1.5 text-xs font-semibold text-[#0A0B0D] hover:bg-[#F0B951] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              <span>导入视频</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="mx-auto w-full max-w-[1280px] flex-1 px-4 pt-6 pb-24 sm:px-6 lg:px-8 md:pb-16">
        {/* Persistent Video Player wrapper (stays mounted during tab switches so background playback continues uninterrupted) */}
        <div className={isCinemaVisible ? 'block' : 'hidden'}>
          <VideoPlayer
            videoRef={videoRef}
            item={activeItem}
            engineName={engineName}
            error={error}
            isPlaying={isPlaying}
            isBuffering={isBuffering}
            currentTime={currentTime}
            duration={duration}
            bufferedEnd={bufferedEnd}
            playbackRate={prefs.playbackRate}
            volume={prefs.volume}
            muted={prefs.muted}
            aspectRatio={prefs.aspectRatio}
            audioOnlyMode={audioOnlyMode}
            subtitles={activeSubtitles}
            activeSubtitleId={activeSubtitleId}
            secondarySubtitleId={secondarySubtitleId}
            subtitleStyle={prefs.subtitleStyle}
            qualities={qualities}
            activeQuality={activeQuality}
            castState={cast.castState}
            cacheProgress={activeItem ? cacheProgressMap[activeItem.id] : undefined}
            isCached={activeCached}
            onTogglePlay={handleTogglePlay}
            onSeek={handleSeek}
            onSkip={handleSkip}
            onPrev={playPrev}
            onNext={playNext}
            onChangeRate={handleChangeRate}
            onChangeVolume={handleChangeVolume}
            onToggleMute={handleToggleMute}
            onChangeAspectRatio={handleChangeAspectRatio}
            onToggleAudioOnly={() => setAudioOnlyMode((prev) => !prev)}
            onOpenSubtitles={() => setSubtitlePanelOpen(true)}
            onToggleSubtitlesQuick={handleToggleSubtitlesQuick}
            onOpenCast={() => setCastModalOpen(true)}
            onSelectQuality={setQuality}
            onCacheToggle={() => activeItem && handleCacheToggle(activeItem)}
            onDropFiles={handleStageDrop}
            onRetry={() => {
              clearError();
              setReloadSeed((n) => n + 1);
            }}
            onOpenAddModal={() => setAddModalOpen(true)}
          />

          {/* Clean Now-Playing Metadata & Quiet Utility Strip */}
          {activeItem && (
            <div className="mt-5 flex flex-col gap-5 border-b border-white/8 pb-7 lg:flex-row lg:items-start lg:justify-between">
              <div className="min-w-0">
                <h1 className="font-display text-xl font-semibold tracking-tight text-[#F1F2F4] sm:text-2xl text-balance">
                  {activeItem.title}
                </h1>
                <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#9CA3AF]">
                  <span>{activeItem.format}</span>
                  {activeItem.resolution && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono-num">{activeItem.resolution}</span>
                    </>
                  )}
                  {activeItem.codecHint && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>{activeItem.codecHint}</span>
                    </>
                  )}
                  {activeItem.sizeBytes ? (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono-num">{formatBytes(activeItem.sizeBytes)}</span>
                    </>
                  ) : null}
                  {activeCached && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="text-[#E5A93C]">已离线缓存</span>
                    </>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setSubtitlePanelOpen(true)}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] px-3 text-xs font-medium text-[#E5E7EB] hover:bg-white/8 hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Subtitles className="w-3.5 h-3.5 text-[#E5A93C]" aria-hidden="true" />
                  <span>{activeSubtitleId ? '字幕已开启' : '加载字幕'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => setAudioOnlyMode((v) => !v)}
                  className={`inline-flex h-9 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    audioOnlyMode
                      ? 'border-[#E5A93C]/50 bg-[#E5A93C]/12 text-[#E5A93C]'
                      : 'border-white/10 bg-white/[0.03] text-[#E5E7EB] hover:bg-white/8 hover:text-white'
                  }`}
                >
                  <Headphones className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{audioOnlyMode ? '恢复画面' : '后台听音'}</span>
                </button>

                {!isStreamOnlyFormat(activeItem.format) && (
                  <button
                    type="button"
                    onClick={() => handleCacheToggle(activeItem)}
                    className={`inline-flex h-9 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      activeCached
                        ? 'border-[#E5A93C]/40 bg-[#E5A93C]/10 text-[#E5A93C]'
                        : 'border-white/10 bg-white/[0.03] text-[#E5E7EB] hover:bg-white/8 hover:text-white'
                    }`}
                  >
                    {cacheProgressMap[activeItem.id]?.status === 'downloading' ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span className="font-mono-num">{cacheProgressMap[activeItem.id].percent}%</span>
                      </>
                    ) : activeCached ? (
                      <>
                        <Check className="w-3.5 h-3.5" />
                        <span>已缓存</span>
                      </>
                    ) : (
                      <>
                        <Download className="w-3.5 h-3.5" />
                        <span>离线缓存</span>
                      </>
                    )}
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => setCastModalOpen(true)}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] px-3 text-xs font-medium text-[#E5E7EB] hover:bg-white/8 hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Cast className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>投屏电视</span>
                </button>

                <button
                  type="button"
                  onClick={cycleLoopMode}
                  title="切换循环播放模式"
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] px-3 text-xs font-medium text-[#D1D5DB] hover:bg-white/8 hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {prefs.loopMode === 'one' ? (
                    <Repeat1 className="w-3.5 h-3.5 text-[#E5A93C]" />
                  ) : (
                    <Repeat className={`w-3.5 h-3.5 ${prefs.loopMode === 'all' ? 'text-[#E5A93C]' : ''}`} />
                  )}
                  <span>
                    {prefs.loopMode === 'one' ? '单曲循环' : prefs.loopMode === 'all' ? '列表循环' : '顺序播放'}
                  </span>
                </button>
              </div>
            </div>
          )}

          {/* Playlist / Library immediately below player */}
          <div className="mt-8">
            <div className="flex items-center justify-between gap-4 mb-4">
              <h2 className="text-sm font-medium text-[#D1D5DB]">播放列表</h2>
              <PWAInstallButton />
            </div>
            <MediaLibrary
              items={library}
              activeId={activeId}
              cachedIds={cachedIds}
              cacheProgressMap={cacheProgressMap}
              positions={positions}
              onSelectVideo={(item) => selectVideo(item, true)}
              onCacheToggle={handleCacheToggle}
              onRemoveItem={handleRemoveItem}
              onOpenAddModal={() => setAddModalOpen(true)}
              compact
            />
          </div>
        </div>

        {/* Dedicated Library View */}
        {section === 'library' && (
          <div className="space-y-6">
            <div className="flex flex-wrap items-end justify-between gap-4 border-b border-white/8 pb-6">
              <div>
                <h1 className="font-display text-2xl font-semibold tracking-tight text-[#F1F2F4]">
                  媒体库
                </h1>
                <p className="mt-1.5 text-sm text-[#9CA3AF]">
                  管理本地导入视频、网络串流与已离线保存的影片，纯净无广告。
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAddModalOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#E5A93C] px-4 py-2 text-xs font-semibold text-[#0A0B0D] hover:bg-[#F0B951] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                <span>导入视频或串流</span>
              </button>
            </div>
            <MediaLibrary
              items={library}
              activeId={activeId}
              cachedIds={cachedIds}
              cacheProgressMap={cacheProgressMap}
              positions={positions}
              onSelectVideo={(item) => selectVideo(item, true)}
              onCacheToggle={handleCacheToggle}
              onRemoveItem={handleRemoveItem}
              onOpenAddModal={() => setAddModalOpen(true)}
            />
          </div>
        )}

        {/* Dedicated Offline Cache View */}
        {section === 'offline' && (
          <OfflineCacheView
            items={library}
            cachedIds={cachedIds}
            cacheProgressMap={cacheProgressMap}
            storageUsage={storageUsage}
            onPlay={(item) => selectVideo(item, true)}
            onCacheToggle={handleCacheToggle}
            onClearAll={handleClearAllCache}
          />
        )}

        {/* Dedicated Format Support View */}
        {section === 'formats' && <FormatSupportView />}
      </main>

      {/* Quiet footer */}
      <footer className="hidden md:block border-t border-white/6 py-6">
        <div className="mx-auto flex max-w-[1280px] items-center justify-between gap-4 px-8 text-xs text-[#6B7280]">
          <span>净影 · 纯净无广告本地与串流视频播放器</span>
          <span>所有视频与缓存仅保存在您的本地设备中</span>
        </div>
      </footer>

      {/* Mini Background Playback Dock (when browsing Library / Offline / Formats while playing) */}
      {!isCinemaVisible && activeItem && (
        <div className="fixed inset-x-0 bottom-14 md:bottom-0 z-30 border-t border-white/10 bg-[#121418]/95 backdrop-blur-md">
          <div className="h-[2px] w-full bg-white/10">
            <div
              className="h-full bg-[#E5A93C]"
              style={{width: `${duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0}%`}}
            />
          </div>
          <div className="mx-auto flex max-w-[1280px] items-center justify-between gap-4 px-4 py-2.5 sm:px-6 lg:px-8">
            <button
              type="button"
              onClick={() => setSection('cinema')}
              className="flex items-center gap-3 min-w-0 text-left cursor-pointer"
            >
              {activeItem.poster && (
                <img
                  src={activeItem.poster}
                  alt={activeItem.title}
                  referrerPolicy="no-referrer"
                  className="h-10 w-16 rounded-md object-cover shrink-0 border border-white/8"
                />
              )}
              <div className="min-w-0">
                <div className="truncate text-sm font-medium text-[#F1F2F4]">{activeItem.title}</div>
                <div className="font-mono-num text-xs text-[#8C93A0]">
                  {isPlaying ? '后台播放中' : '已暂停'} · {formatTime(currentTime)} / {formatTime(duration)} · {prefs.playbackRate}×
                </div>
              </div>
            </button>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={handleTogglePlay}
                aria-label={isPlaying ? '暂停' : '播放'}
                className="flex h-9 w-9 items-center justify-center rounded-lg bg-[#E5A93C] text-[#0A0B0D] hover:bg-[#F0B951] transition-colors cursor-pointer"
              >
                {isPlaying ? <Pause className="w-4 h-4 fill-current" /> : <Play className="w-4 h-4 fill-current ml-0.5" />}
              </button>
              <button
                type="button"
                onClick={() => setSection('cinema')}
                aria-label="返回播放器"
                className="flex h-9 w-9 items-center justify-center rounded-lg text-[#D1D5DB] hover:bg-white/10 hover:text-white transition-colors cursor-pointer"
              >
                <Maximize2 className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Mobile Bottom Tab Bar */}
      <nav
        className="fixed inset-x-0 bottom-0 z-40 grid h-14 grid-cols-4 border-t border-white/8 bg-[#0A0B0D]/95 backdrop-blur-md md:hidden pb-safe"
        aria-label="主导航"
      >
        {navItems.map((nav) => (
          <button
            key={nav.id}
            type="button"
            onClick={() => setSection(nav.id)}
            className={`flex flex-col items-center justify-center gap-1 text-[10px] font-medium transition-colors cursor-pointer ${
              section === nav.id ? 'text-[#E5A93C]' : 'text-[#8C93A0]'
            }`}
          >
            {nav.icon}
            <span>{nav.label}</span>
          </button>
        ))}
      </nav>

      {/* Non-intrusive Offline Banner */}
      {!isOnline && (
        <div className="fixed bottom-20 left-4 md:bottom-6 z-50 inline-flex items-center gap-2 rounded-lg bg-[#1A1D24] border border-amber-500/40 px-3.5 py-2 text-xs font-medium text-amber-200 shadow-xl">
          <WifiOff className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>离线模式 · 正在使用本地缓存</span>
        </div>
      )}

      {/* Subtle Toast */}
      {toast && (
        <div
          role="status"
          className="fixed top-20 left-1/2 z-50 -translate-x-1/2 rounded-xl bg-[#181B21]/95 border border-white/12 px-4 py-2 text-xs font-medium text-[#F1F2F4] shadow-2xl backdrop-blur-md whitespace-nowrap"
        >
          {toast}
        </div>
      )}

      {/* Overlays & Modals */}
      <SubtitlePanel
        open={subtitlePanelOpen}
        onClose={() => setSubtitlePanelOpen(false)}
        tracks={activeSubtitles}
        activeTrackId={activeSubtitleId}
        secondaryTrackId={secondarySubtitleId}
        style={prefs.subtitleStyle}
        currentTime={currentTime}
        onSelectTrack={setActiveSubtitleId}
        onSelectSecondaryTrack={setSecondarySubtitleId}
        onUploadFile={handleUploadSubtitle}
        onRemoveTrack={handleRemoveSubtitle}
        onChangeStyle={handleChangeSubtitleStyle}
        onSeekToCue={(sec) => {
          handleSeek(sec);
          setSubtitlePanelOpen(false);
        }}
      />

      <CastModal
        open={castModalOpen}
        onClose={() => setCastModalOpen(false)}
        item={activeItem}
        cast={cast}
      />

      <AddMediaModal
        open={addModalOpen}
        onClose={() => setAddModalOpen(false)}
        onAddLocalFiles={handleAddLocalFiles}
        onAddStreamUrl={handleAddStreamUrl}
      />
    </div>
  );
}
