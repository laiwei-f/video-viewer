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
  PanelRightOpen,
  Pause,
  Play,
  Plus,
  Repeat,
  Repeat1,
  Subtitles,
  Upload,
  WifiOff,
} from 'lucide-react';
import {AddMediaModal} from './components/AddMediaModal';
import {CastModal} from './components/CastModal';
import {FormatSupportView} from './components/FormatSupportView';
import {MediaLibrary} from './components/MediaLibrary';
import {OfflineCacheView} from './components/OfflineCacheView';
import {PlaylistSidebar} from './components/PlaylistSidebar';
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
  SavedProgressEntry,
  SubtitleStyle,
  SubtitleTrack,
  VideoItem,
} from './types/media';
import {
  deleteFileHandle,
  getFileHandle,
  pickLocalFilesWithHandles,
  readFileFromStoredHandle,
  saveFileHandle,
  supportsFileSystemAccess,
} from './utils/fileHandleStore';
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
import {
  convertLocalPathToUrl,
  getBaseNameFromPath,
  getFileSignatureKey,
  getLocalFileSize,
  isTauriEnv,
  listenTauriDragDrop,
  normalizePathKey,
  readLocalSubtitleFromPath,
} from './utils/tauriBridge';

const PREFS_KEY = 'purereel_prefs_v2';
const PROGRESS_KEY = 'purereel_progress_v2';
const LIBRARY_REFS_KEY = 'purereel_library_refs_v2';
const LEGACY_POSITIONS_KEY = 'purereel_positions_v1';
const LEGACY_STREAMS_KEY = 'purereel_streams_v1';

const DEFAULT_PREFS: PlaybackPreferences = {
  playbackRate: 1,
  volume: 0.9,
  muted: false,
  aspectRatio: 'contain',
  autoPlayNext: true,
  loopMode: 'none',
  playlistOpen: true,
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

function loadInitialProgress(): Record<string, SavedProgressEntry> {
  const current = loadJson<Record<string, SavedProgressEntry>>(PROGRESS_KEY, {});
  if (Object.keys(current).length > 0) return current;
  // Migrate v1 flat positions if present
  const legacy = loadJson<Record<string, number>>(LEGACY_POSITIONS_KEY, {});
  const migrated: Record<string, SavedProgressEntry> = {};
  for (const [k, pos] of Object.entries(legacy)) {
    if (typeof pos === 'number' && pos > 0) {
      migrated[k] = {position: pos, updatedAt: Date.now()};
    }
  }
  return migrated;
}

function loadInitialLibrary(): VideoItem[] {
  const savedRefs = loadJson<VideoItem[]>(LIBRARY_REFS_KEY, []);
  const legacyStreams = savedRefs.length === 0 ? loadJson<VideoItem[]>(LEGACY_STREAMS_KEY, []) : [];
  const tauri = isTauriEnv();

  const restoredRefs: VideoItem[] = [...savedRefs, ...legacyStreams].map((item) => {
    if (item.sourceKind === 'local') {
      if (item.localPath && tauri) {
        return {...item, needsRebind: false, src: ''};
      }
      // Browser-only reference from previous session: keep progress & require permission/re-drop
      return {...item, src: '', needsRebind: !item.cached};
    }
    return item;
  });

  const seenIds = new Set(restoredRefs.map((i) => i.id));
  const samples = SAMPLE_VIDEOS.filter((s) => !seenIds.has(s.id)).map((s) => ({
    ...s,
    progressKey: s.id,
  }));
  return [...restoredRefs, ...samples];
}

export default function App() {
  const isOnline = useOnlineStatus();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const blobUrlsRef = useRef<Map<string, string>>(new Map());
  const localFilesRef = useRef<Map<string, File>>(new Map());
  const lastSaveRef = useRef<number>(0);
  const lastUiSyncRef = useRef<number>(0);
  const dragDepthRef = useRef<number>(0);
  const progressMapRef = useRef<Record<string, SavedProgressEntry>>({});
  const progressPersistTimerRef = useRef<number | null>(null);
  const autoplayPendingRef = useRef<boolean>(false);

  const [section, setSection] = useState<AppSection>('cinema');
  const [prefs, setPrefs] = useState<PlaybackPreferences>(() => {
    const saved = loadJson<Partial<PlaybackPreferences>>(PREFS_KEY, {});
    return {
      ...DEFAULT_PREFS,
      ...saved,
      subtitleStyle: {
        ...DEFAULT_PREFS.subtitleStyle,
        ...(saved.subtitleStyle || {}),
      },
    };
  });
  const [progressMap, setProgressMap] = useState<Record<string, SavedProgressEntry>>(() => {
    const init = loadInitialProgress();
    progressMapRef.current = init;
    return init;
  });

  // Media library state
  const [library, setLibrary] = useState<VideoItem[]>(loadInitialLibrary);
  const [activeId, setActiveId] = useState<string>(() => {
    const init = loadInitialLibrary();
    return init[0]?.id || SAMPLE_VIDEOS[0].id;
  });
  const [resolvedSrc, setResolvedSrc] = useState<string | null>(null);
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
  const [isGlobalDragging, setIsGlobalDragging] = useState(false);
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

  // Flat position map (backward compatible with MediaLibrary prop)
  const positions = useMemo(() => {
    const map: Record<string, number> = {};
    for (const item of library) {
      const key = item.progressKey || item.id;
      const entry = progressMap[key];
      if (entry && entry.position > 0) {
        map[item.id] = entry.position;
      }
    }
    return map;
  }, [library, progressMap]);

  const activeSavedProgress = activeItem
    ? progressMap[activeItem.progressKey || activeItem.id]
    : undefined;

  const flushProgressToStorage = useCallback(() => {
    if (progressPersistTimerRef.current) {
      window.clearTimeout(progressPersistTimerRef.current);
      progressPersistTimerRef.current = null;
    }
    try {
      localStorage.setItem(PROGRESS_KEY, JSON.stringify(progressMapRef.current));
    } catch {
      // ignore quota errors
    }
  }, []);

  const saveProgress = useCallback(
    (item: VideoItem | null | undefined, pos: number, dur?: number, syncImmediate = false) => {
      if (!item || !Number.isFinite(pos) || pos < 0) return;
      const key = item.progressKey || item.id;
      const validDur = dur && Number.isFinite(dur) && dur > 0 ? dur : item.duration;
      progressMapRef.current = {
        ...progressMapRef.current,
        [key]: {
          position: pos,
          duration: validDur ?? progressMapRef.current[key]?.duration,
          updatedAt: Date.now(),
        },
      };

      const now = Date.now();
      if (syncImmediate || now - lastUiSyncRef.current > 3000) {
        lastUiSyncRef.current = now;
        setProgressMap(progressMapRef.current);
      }

      if (syncImmediate) {
        flushProgressToStorage();
      } else if (!progressPersistTimerRef.current) {
        progressPersistTimerRef.current = window.setTimeout(flushProgressToStorage, 4000);
      }
    },
    [flushProgressToStorage]
  );

  // Persist prefs & cleanup timer
  useEffect(() => {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch {
      // ignore quota errors
    }
  }, [prefs]);

  useEffect(() => {
    return () => {
      flushProgressToStorage();
    };
  }, [flushProgressToStorage]);

  // Persist ONLY lightweight references (real local paths, file signatures, stream URLs) — ZERO video bytes!
  useEffect(() => {
    try {
      const refs = library
        .filter((i) => i.sourceKind !== 'sample')
        .map((i) => ({
          id: i.id,
          title: i.title,
          subtitle: i.subtitle,
          src: i.sourceKind === 'stream' ? i.src : '',
          localPath: i.localPath,
          progressKey: i.progressKey || i.id,
          hasFileHandle: i.hasFileHandle,
          fileName: i.fileName,
          poster: i.poster,
          format: i.format,
          sourceKind: i.sourceKind,
          duration: i.duration,
          sizeBytes: i.sizeBytes,
          resolution: i.resolution,
          codecHint: i.codecHint,
          addedAt: i.addedAt,
          cached: i.cached,
          subtitles: i.subtitles
            .filter((s) => s.localPath || s.url)
            .map((s) => ({
              id: s.id,
              label: s.label,
              lang: s.lang,
              format: s.format,
              url: s.url,
              localPath: s.localPath,
              cues: [],
            })),
        }));
      localStorage.setItem(LIBRARY_REFS_KEY, JSON.stringify(refs));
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

  // Load IndexedDB cached records on startup (only for items explicitly cached offline)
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
            progressKey: rec.id,
            format: rec.format,
            sourceKind: 'local',
            duration: rec.duration,
            sizeBytes: rec.sizeBytes,
            codecHint: rec.codecHint,
            subtitles: rec.subtitles || [],
            addedAt: rec.cachedAt,
            cached: true,
            needsRebind: false,
          });
        }
      }

      setCachedIds(ids);
      if (localItemsFromDB.length > 0) {
        setLibrary((prev) => {
          const map = new Map(prev.map((i) => [i.id, i]));
          for (const recItem of localItemsFromDB) {
            const existing = map.get(recItem.id);
            if (existing) {
              map.set(recItem.id, {...existing, src: recItem.src, cached: true, needsRebind: false});
            } else {
              map.set(recItem.id, recItem);
            }
          }
          return Array.from(map.values()).sort((a, b) => {
            if (a.sourceKind !== 'sample' && b.sourceKind === 'sample') return -1;
            if (a.sourceKind === 'sample' && b.sourceKind !== 'sample') return 1;
            return b.addedAt - a.addedAt;
          });
        });
      }
      refreshStorageUsage();
    })();
    return () => {
      mounted = false;
    };
  }, [refreshStorageUsage]);

  const activeItemId = activeItem?.id ?? null;
  const activeItemLocalPath = activeItem?.localPath;
  const activeItemNeedsRebind = Boolean(activeItem?.needsRebind);
  const activeItemSrc = activeItem?.src ?? '';
  const activeSubtitleSignature = useMemo(
    () =>
      (activeItem?.subtitles || [])
        .map((s) => `${s.id}:${s.url || ''}:${s.localPath || ''}:${s.cues.length}`)
        .join('|'),
    [activeItem?.subtitles]
  );

  const activeItemRef = useRef<VideoItem | null>(activeItem);
  activeItemRef.current = activeItem;

  // Resolve playback URL using stable primitive deps so updating duration never re-triggers URL resolution!
  useEffect(() => {
    if (!activeItemId) {
      setResolvedSrc(null);
      return;
    }
    let cancelled = false;

    (async () => {
      if (activeItemLocalPath && isTauriEnv()) {
        try {
          const assetUrl = await convertLocalPathToUrl(activeItemLocalPath);
          if (!cancelled) setResolvedSrc(assetUrl);
          return;
        } catch {
          if (!cancelled) setResolvedSrc(null);
          return;
        }
      }

      if (activeItemNeedsRebind && !blobUrlsRef.current.has(activeItemId) && !cachedIds.has(activeItemId)) {
        if (!cancelled) setResolvedSrc(null);
        return;
      }

      const memBlob = blobUrlsRef.current.get(activeItemId);
      if (memBlob) {
        if (!cancelled) setResolvedSrc(memBlob);
        return;
      }

      if (cachedIds.has(activeItemId)) {
        const rec = await getCachedRecord(activeItemId);
        if (rec && !cancelled) {
          const url = URL.createObjectURL(rec.blob);
          blobUrlsRef.current.set(activeItemId, url);
          setResolvedSrc(url);
          return;
        }
      }

      if (!cancelled) {
        setResolvedSrc(activeItemSrc || null);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [activeItemId, activeItemLocalPath, activeItemNeedsRebind, activeItemSrc, cachedIds, reloadSeed]);

  // Load subtitle tracks ONLY when active video ID or subtitle signature actually changes
  useEffect(() => {
    const current = activeItemRef.current;
    if (!activeItemId || !current) {
      setActiveSubtitles([]);
      setActiveSubtitleId(null);
      setSecondarySubtitleId(null);
      return;
    }
    let cancelled = false;

    (async () => {
      const resolvedTracks: SubtitleTrack[] = [];
      for (const track of current.subtitles) {
        if (track.cues.length > 0) {
          resolvedTracks.push(track);
        } else if (track.localPath && isTauriEnv()) {
          try {
            const loaded = await readLocalSubtitleFromPath(track.localPath);
            resolvedTracks.push({...loaded, id: track.id});
          } catch {
            resolvedTracks.push(track);
          }
        } else if (track.url) {
          try {
            const loaded = await fetchSubtitleTrack(track.url, track.label, track.lang);
            resolvedTracks.push({...loaded, id: track.id});
          } catch {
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
  }, [activeItemId, activeSubtitleSignature]);

  // Media engine hook with automatic progress resume
  const handleResumed = useCallback(
    (seconds: number) => {
      showToast(`已从上次位置 ${formatTime(seconds)} 继续播放`);
    },
    [showToast]
  );

  const {engineName, error, qualities, activeQuality, setQuality, clearError} = useMediaEngine(
    videoRef,
    activeItem,
    resolvedSrc,
    activeSavedProgress?.position,
    handleResumed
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

  // Navigation helpers (save current video progress immediately before switching!)
  const selectVideo = useCallback(
    (item: VideoItem, autoPlay = true) => {
      const v = videoRef.current;
      const currentActive = activeItemRef.current;
      if (v && currentActive && !v.ended && v.currentTime > 1) {
        saveProgress(currentActive, v.currentTime, v.duration, true);
      }
      autoplayPendingRef.current = autoPlay && !item.needsRebind;
      setActiveId(item.id);
      setSection('cinema');
      setCurrentTime(0);
      setDuration(item.duration || progressMapRef.current[item.progressKey || item.id]?.duration || 0);
    },
    [saveProgress]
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

  // Stable refs so <video> event listeners attach EXACTLY ONCE on mount (zero teardown churn!)
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const playNextRef = useRef(playNext);
  playNextRef.current = playNext;
  const saveProgressRef = useRef(saveProgress);
  saveProgressRef.current = saveProgress;

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;

    const persistNow = () => {
      const cur = activeItemRef.current;
      if (cur && Number.isFinite(v.currentTime) && v.currentTime >= 1) {
        saveProgressRef.current(cur, v.currentTime, v.duration, true);
      }
    };

    const onPlay = () => {
      autoplayPendingRef.current = false;
      setIsPlaying(true);
    };
    const onPause = () => {
      setIsPlaying(false);
      persistNow();
    };
    const onSeeked = () => {
      setCurrentTime(v.currentTime);
      persistNow();
      if (autoplayPendingRef.current) {
        autoplayPendingRef.current = false;
        v.play().catch(() => {});
      }
    };
    const onWaiting = () => setIsBuffering(true);
    const onPlaying = () => {
      autoplayPendingRef.current = false;
      setIsBuffering(false);
    };
    const onCanPlay = () => {
      setIsBuffering(false);
      if (autoplayPendingRef.current && v.paused) {
        autoplayPendingRef.current = false;
        v.play().catch(() => {});
      }
    };
    const onLoadedMeta = () => {
      const cur = activeItemRef.current;
      if (Number.isFinite(v.duration) && v.duration > 0) {
        setDuration(v.duration);
        if (cur && Math.abs((cur.duration || 0) - v.duration) > 0.25) {
          setLibrary((prev) =>
            prev.map((item) =>
              item.id === cur.id ? {...item, duration: v.duration} : item
            )
          );
          const key = cur.progressKey || cur.id;
          if (progressMapRef.current[key]) {
            progressMapRef.current = {
              ...progressMapRef.current,
              [key]: {...progressMapRef.current[key], duration: v.duration},
            };
          }
        }
      }
      v.playbackRate = prefsRef.current.playbackRate;
      v.volume = prefsRef.current.volume;
      v.muted = prefsRef.current.muted;
    };
    const onTimeUpdate = () => {
      setCurrentTime(v.currentTime);
      if (v.buffered.length > 0) {
        const end = v.buffered.end(v.buffered.length - 1);
        setBufferedEnd((prev) => (Math.abs(prev - end) > 0.35 ? end : prev));
      }
      const now = Date.now();
      const cur = activeItemRef.current;
      if (cur && now - lastSaveRef.current > 1000 && v.currentTime >= 1) {
        lastSaveRef.current = now;
        saveProgressRef.current(cur, v.currentTime, v.duration, false);
      }
    };
    const onEnded = () => {
      setIsPlaying(false);
      const cur = activeItemRef.current;
      if (cur) {
        saveProgressRef.current(cur, 0, v.duration, true);
      }
      if (prefsRef.current.loopMode === 'one') {
        v.currentTime = 0;
        v.play().catch(() => {});
      } else if (prefsRef.current.loopMode === 'all' || prefsRef.current.autoPlayNext) {
        playNextRef.current();
      }
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') persistNow();
    };

    v.addEventListener('play', onPlay);
    v.addEventListener('pause', onPause);
    v.addEventListener('seeked', onSeeked);
    v.addEventListener('waiting', onWaiting);
    v.addEventListener('playing', onPlaying);
    v.addEventListener('canplay', onCanPlay);
    v.addEventListener('loadedmetadata', onLoadedMeta);
    v.addEventListener('timeupdate', onTimeUpdate);
    v.addEventListener('ended', onEnded);
    window.addEventListener('beforeunload', persistNow);
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      v.removeEventListener('play', onPlay);
      v.removeEventListener('pause', onPause);
      v.removeEventListener('seeked', onSeeked);
      v.removeEventListener('waiting', onWaiting);
      v.removeEventListener('playing', onPlaying);
      v.removeEventListener('canplay', onCanPlay);
      v.removeEventListener('loadedmetadata', onLoadedMeta);
      v.removeEventListener('timeupdate', onTimeUpdate);
      v.removeEventListener('ended', onEnded);
      window.removeEventListener('beforeunload', persistNow);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, []);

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
    if (!v || !activeItem || activeItem.needsRebind) return;
    if (v.paused) {
      v.play().catch(() => {
        showToast('请点击播放按钮开始');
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

  const handleTogglePlaylist = useCallback(() => {
    setPrefs((prev) => ({...prev, playlistOpen: !prev.playlistOpen}));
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

  const handleUploadSubtitlePath = useCallback(
    async (subPath: string) => {
      try {
        const track = await readLocalSubtitleFromPath(subPath);
        if (track.cues.length === 0) {
          showToast('未在该字幕文件中识别到有效时间轴');
          return;
        }
        setActiveSubtitles((prev) => [track, ...prev.filter((t) => t.id !== track.id)]);
        setActiveSubtitleId(track.id);
        if (activeId) {
          setLibrary((prev) =>
            prev.map((item) =>
              item.id === activeId
                ? {...item, subtitles: [track, ...item.subtitles.filter((t) => t.id !== track.id)]}
                : item
            )
          );
        }
        showToast(`已加载字幕：${track.label}（${track.cues.length} 行）`);
      } catch {
        showToast('读取本地字幕文件失败');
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
      if (item.localPath) {
        showToast('该视频已直接引用本地磁盘路径，无需缓存复制');
        return;
      }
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
            showToast('请先重新选择该本地文件以写入离线缓存');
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

  // Add local filesystem paths in Tauri Windows EXE — ZERO COPY, persistent across restarts!
  const handleAddLocalPaths = useCallback(
    async (paths: string[], subtitle?: SubtitleTrack) => {
      const subPaths = paths.filter((p) => /\.(srt|vtt|ass|ssa)$/i.test(p));
      const videoPaths = paths.filter((p) => !/\.(srt|vtt|ass|ssa)$/i.test(p));

      for (const sp of subPaths) {
        await handleUploadSubtitlePath(sp);
      }
      if (videoPaths.length === 0) return;

      const addedItems: VideoItem[] = [];
      for (const filePath of videoPaths) {
        const baseName = getBaseNameFromPath(filePath);
        const format = detectVideoFormat(baseName);
        const sigKey = normalizePathKey(filePath);
        const sizeBytes = await getLocalFileSize(filePath);
        const savedPos = progressMap[sigKey];

        const item: VideoItem = {
          id: sigKey,
          progressKey: sigKey,
          title: getDisplayTitleFromName(baseName),
          subtitle: `本地路径 · ${format}`,
          src: '',
          localPath: filePath,
          fileName: baseName,
          format: format === 'UNKNOWN' ? 'MP4' : format,
          sourceKind: 'local',
          sizeBytes,
          duration: savedPos?.duration,
          codecHint: format,
          subtitles: subtitle ? [subtitle] : [],
          addedAt: Date.now(),
          needsRebind: false,
        };
        addedItems.push(item);
      }

      setLibrary((prev) => {
        const byId = new Map(prev.map((i) => [i.id, i]));
        for (const nextItem of addedItems) {
          const existing = byId.get(nextItem.id);
          byId.set(
            nextItem.id,
            existing
              ? {
                  ...existing,
                  ...nextItem,
                  subtitles: subtitle
                    ? [subtitle, ...existing.subtitles.filter((s) => s.id !== subtitle.id)]
                    : existing.subtitles,
                }
              : nextItem
          );
        }
        return [
          ...addedItems.map((i) => byId.get(i.id)!),
          ...Array.from(byId.values()).filter((i) => !addedItems.some((a) => a.id === i.id)),
        ];
      });

      const first = addedItems[0];
      selectVideo(first, true);
      const saved = progressMap[first.progressKey || first.id];
      showToast(
        addedItems.length === 1
          ? saved && saved.position >= 2
            ? `已打开：${first.title}（将从 ${formatTime(saved.position)} 续播）`
            : `已记录路径并打开：${first.title}`
          : `已加入 ${addedItems.length} 个本地视频（仅记录路径）`
      );
    },
    [handleUploadSubtitlePath, progressMap, selectVideo, showToast]
  );

  // Add local files in Web browser — ZERO COPY by default! Uses deterministic signature to resume progress next time
  const handleAddLocalFiles = useCallback(
    async (
      files: File[],
      autoCacheOffline = false,
      subtitle?: SubtitleTrack,
      handles?: Array<FileSystemFileHandle | undefined>
    ) => {
      const subFiles = files.filter((f) => /\.(srt|vtt|ass|ssa)$/i.test(f.name));
      const videoFiles = files.filter((f) => !/\.(srt|vtt|ass|ssa)$/i.test(f.name));

      for (const sf of subFiles) {
        await handleUploadSubtitle(sf);
      }
      if (videoFiles.length === 0) return;

      const newItems: VideoItem[] = [];
      for (let i = 0; i < videoFiles.length; i++) {
        const file = videoFiles[i];
        const handle = handles?.[i];
        const format = detectVideoFormat(file.name, file.type);
        const sigKey = getFileSignatureKey(file);
        const existingBlob = blobUrlsRef.current.get(sigKey);
        if (existingBlob) URL.revokeObjectURL(existingBlob);
        const blobUrl = URL.createObjectURL(file);
        blobUrlsRef.current.set(sigKey, blobUrl);
        localFilesRef.current.set(sigKey, file);

        if (handle) {
          saveFileHandle(sigKey, handle);
        }

        const savedPos = progressMap[sigKey];
        const item: VideoItem = {
          id: sigKey,
          progressKey: sigKey,
          title: getDisplayTitleFromName(file.name),
          subtitle: `本地引用 · ${format}`,
          src: blobUrl,
          fileName: file.name,
          hasFileHandle: Boolean(handle),
          needsRebind: false,
          format: format === 'UNKNOWN' ? 'MP4' : format,
          sourceKind: 'local',
          sizeBytes: file.size,
          duration: savedPos?.duration,
          codecHint: file.type || format,
          subtitles: subtitle ? [subtitle] : [],
          addedAt: Date.now(),
        };
        newItems.push(item);

        if (autoCacheOffline) {
          cacheLocalFile(item, file)
            .then(() => {
              setCachedIds((prev) => new Set(prev).add(sigKey));
              refreshStorageUsage();
            })
            .catch(() => {
              // skip silently if over browser quota
            });
        }
      }

      setLibrary((prev) => {
        const byId = new Map(prev.map((i) => [i.id, i]));
        for (const nextItem of newItems) {
          const existing = byId.get(nextItem.id);
          byId.set(
            nextItem.id,
            existing
              ? {
                  ...existing,
                  ...nextItem,
                  subtitles: subtitle
                    ? [subtitle, ...existing.subtitles.filter((s) => s.id !== subtitle.id)]
                    : existing.subtitles,
                }
              : nextItem
          );
        }
        return [
          ...newItems.map((i) => byId.get(i.id)!),
          ...Array.from(byId.values()).filter((i) => !newItems.some((a) => a.id === i.id)),
        ];
      });

      const first = newItems[0];
      selectVideo(first, true);
      const saved = progressMap[first.progressKey || first.id];
      showToast(
        newItems.length === 1
          ? saved && saved.position >= 2
            ? `已打开：${first.title}（将从 ${formatTime(saved.position)} 续播）`
            : `已添加：${first.title}（不复制原文件）`
          : `已添加 ${newItems.length} 个视频（不复制原文件）`
      );
    },
    [handleUploadSubtitle, progressMap, refreshStorageUsage, selectVideo, showToast]
  );

  // Restore permission / rebind a browser-only local reference across sessions
  const handleRequestRebind = useCallback(
    async (item: VideoItem) => {
      if (item.hasFileHandle) {
        const handle = await getFileHandle(item.id);
        if (handle) {
          const file = await readFileFromStoredHandle(handle);
          if (file) {
            await handleAddLocalFiles([file], false, undefined, [handle]);
            return;
          }
        }
      }
      if (supportsFileSystemAccess()) {
        try {
          const picked = await pickLocalFilesWithHandles();
          if (picked.length > 0) {
            await handleAddLocalFiles(
              picked.map((p) => p.file),
              false,
              undefined,
              picked.map((p) => p.handle)
            );
          }
          return;
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') return;
        }
      }
      setAddModalOpen(true);
    },
    [handleAddLocalFiles]
  );

  // Add streaming URL
  const handleAddStreamUrl = useCallback(
    (url: string, title: string, subtitle?: SubtitleTrack) => {
      const format = detectVideoFormat(url);
      const key = `url:${url.trim()}`;
      const saved = progressMap[key];
      const item: VideoItem = {
        id: key,
        progressKey: key,
        title,
        subtitle: `网络串流 · ${format}`,
        src: url,
        format: format === 'UNKNOWN' ? 'MP4' : format,
        sourceKind: 'stream',
        duration: saved?.duration,
        codecHint: format,
        subtitles: subtitle ? [subtitle] : [],
        addedAt: Date.now(),
      };
      setLibrary((prev) => [item, ...prev.filter((i) => i.id !== key)]);
      selectVideo(item, true);
      showToast(`已添加串流：${title}`);
    },
    [progressMap, selectVideo, showToast]
  );

  // Remove library item (never deletes the user's real file on disk!)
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
      deleteFileHandle(item.id);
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
      showToast(`已从列表移除：${item.title}`);
    },
    [activeId, cachedIds, refreshStorageUsage, showToast]
  );

  // Whole-window drag & drop (Web HTML5 + Tauri native disk paths)
  useEffect(() => {
    // 1. Tauri v2 native window drag-drop (gives exact Windows file paths, zero-copy!)
    let unlisten: (() => void) | undefined;
    if (isTauriEnv()) {
      listenTauriDragDrop((evt) => {
        if (evt.type === 'enter' || evt.type === 'over') {
          setIsGlobalDragging(true);
        } else if (evt.type === 'leave') {
          setIsGlobalDragging(false);
        } else if (evt.type === 'drop') {
          setIsGlobalDragging(false);
          if (evt.paths && evt.paths.length > 0) {
            handleAddLocalPaths(evt.paths);
          }
        }
      }).then((fn) => {
        unlisten = fn;
      });
    }

    // 2. Web browser global drag-drop
    const onDragEnter = (e: DragEvent) => {
      if (isTauriEnv()) return;
      if (!e.dataTransfer?.types?.includes('Files')) return;
      e.preventDefault();
      dragDepthRef.current += 1;
      setIsGlobalDragging(true);
    };
    const onDragOver = (e: DragEvent) => {
      if (isTauriEnv()) return;
      if (!e.dataTransfer?.types?.includes('Files')) return;
      e.preventDefault();
    };
    const onDragLeave = (e: DragEvent) => {
      if (isTauriEnv()) return;
      if (!e.dataTransfer?.types?.includes('Files')) return;
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) setIsGlobalDragging(false);
    };
    const onDrop = (e: DragEvent) => {
      if (isTauriEnv()) return;
      if (!e.dataTransfer?.files?.length) return;
      e.preventDefault();
      dragDepthRef.current = 0;
      setIsGlobalDragging(false);
      const files = Array.from(e.dataTransfer.files);
      handleAddLocalFiles(files, false);
    };

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);

    return () => {
      unlisten?.();
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, [handleAddLocalFiles, handleAddLocalPaths]);

  // Component-level drop handler (player stage & sidebar)
  const handleDirectDropFiles = useCallback(
    async (files: File[]) => {
      setIsGlobalDragging(false);
      dragDepthRef.current = 0;
      if (files.length > 0) {
        await handleAddLocalFiles(files, false);
      }
    },
    [handleAddLocalFiles]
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
        <div className="mx-auto flex h-full max-w-[1480px] items-center justify-between gap-8 px-4 sm:px-6 lg:px-8">
          <button
            type="button"
            onClick={() => setSection('cinema')}
            className="font-display text-lg font-semibold tracking-tight text-[#F1F2F4] whitespace-nowrap shrink-0 cursor-pointer"
          >
            净影
          </button>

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
      <main className="mx-auto w-full max-w-[1480px] flex-1 px-4 pt-5 pb-24 sm:px-6 lg:px-8 md:pb-12">
        {/* Persistent Cinema View (Player + collapsible Right-Side Playlist) */}
        <div className={isCinemaVisible ? 'block' : 'hidden'}>
          <div
            className={`grid grid-cols-1 gap-5 items-start ${
              prefs.playlistOpen ? 'lg:grid-cols-[minmax(0,1fr)_336px]' : 'lg:grid-cols-1'
            }`}
          >
            {/* Left / Primary Column: Video Player + Now Playing Strip */}
            <div className="min-w-0">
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
                onDropFiles={handleDirectDropFiles}
                onRetry={() => {
                  clearError();
                  setReloadSeed((n) => n + 1);
                }}
                onOpenAddModal={() => setAddModalOpen(true)}
                onRequestRebind={handleRequestRebind}
                playlistOpen={prefs.playlistOpen}
                onTogglePlaylist={handleTogglePlaylist}
                savedResumeTime={activeSavedProgress?.position ?? 0}
              />

              {/* Clean Now-Playing Metadata & Quiet Utility Strip */}
              {activeItem && (
                <div className="mt-4 flex flex-col gap-4 border-b border-white/8 pb-6 xl:flex-row xl:items-start xl:justify-between">
                  <div className="min-w-0">
                    <h1 className="font-display text-lg font-semibold tracking-tight text-[#F1F2F4] sm:text-xl text-balance">
                      {activeItem.title}
                    </h1>
                    <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#9CA3AF]">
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
                      {activeItem.localPath && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="truncate max-w-[260px]" title={activeItem.localPath}>
                            直接读取原文件
                          </span>
                        </>
                      )}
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

                    {!isStreamOnlyFormat(activeItem.format) && !activeItem.localPath && !activeItem.needsRebind && (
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

                    {!prefs.playlistOpen && (
                      <button
                        type="button"
                        onClick={handleTogglePlaylist}
                        className="hidden lg:inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] px-3 text-xs font-medium text-[#E5E7EB] hover:bg-white/8 hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <PanelRightOpen className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>播放列表</span>
                      </button>
                    )}

                    <PWAInstallButton />
                  </div>
                </div>
              )}
            </div>

            {/* Right-Side Collapsible Playlist Sidebar */}
            {prefs.playlistOpen && (
              <PlaylistSidebar
                items={library}
                activeId={activeId}
                progressMap={progressMap}
                cachedIds={cachedIds}
                onSelectVideo={(item) => selectVideo(item, true)}
                onRemoveItem={handleRemoveItem}
                onOpenAddModal={() => setAddModalOpen(true)}
                onCollapse={handleTogglePlaylist}
                onDropFiles={handleDirectDropFiles}
              />
            )}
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
                  导入本地视频时仅记录地址与播放进度，不复制原文件；也可随时拖入窗口播放。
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
      <footer className="hidden md:block border-t border-white/6 py-5">
        <div className="mx-auto flex max-w-[1480px] items-center justify-between gap-4 px-8 text-xs text-[#6B7280]">
          <span>净影 · 纯净无广告本地与串流视频播放器</span>
          <span>支持直接拖入视频与字幕 · 仅记录位置与播放进度</span>
        </div>
      </footer>

      {/* Mini Background Playback Dock (when browsing other views while playing) */}
      {!isCinemaVisible && activeItem && (
        <div className="fixed inset-x-0 bottom-14 md:bottom-0 z-30 border-t border-white/10 bg-[#121418]/95 backdrop-blur-md">
          <div className="h-[2px] w-full bg-white/10">
            <div
              className="h-full bg-[#E5A93C]"
              style={{width: `${duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0}%`}}
            />
          </div>
          <div className="mx-auto flex max-w-[1480px] items-center justify-between gap-4 px-4 py-2.5 sm:px-6 lg:px-8">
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

      {/* Full-Window Drag & Drop Overlay */}
      {isGlobalDragging && (
        <div className="pointer-events-none fixed inset-0 z-50 flex flex-col items-center justify-center bg-[#0A0B0D]/82 backdrop-blur-sm p-6">
          <div className="flex flex-col items-center justify-center rounded-2xl border-2 border-dashed border-[#E5A93C] bg-[#121418]/90 px-10 py-12 text-center shadow-2xl">
            <Upload className="w-10 h-10 text-[#E5A93C]" aria-hidden="true" />
            <p className="mt-4 text-lg font-semibold text-[#F1F2F4]">松开即可导入播放</p>
            <p className="mt-1.5 text-sm text-[#9CA3AF]">
              支持视频（MP4 / MKV / WebM / MOV / FLV）与字幕（SRT / VTT / ASS）
            </p>
            <p className="mt-1 text-xs text-[#6B7280]">
              仅记录文件地址与播放进度，不会复制原文件
            </p>
          </div>
        </div>
      )}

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
        onUploadLocalPath={handleUploadSubtitlePath}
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
        onAddLocalPaths={handleAddLocalPaths}
        onAddStreamUrl={handleAddStreamUrl}
      />
    </div>
  );
}
