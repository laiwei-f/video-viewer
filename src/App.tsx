import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  AudioLines,
  Bookmark,
  Cast,
  Check,
  Download,
  Film,
  Flag,
  Headphones,
  Info,
  Loader2,
  Maximize2,
  Moon,
  PanelRightOpen,
  Pause,
  Play,
  Plus,
  Repeat,
  Repeat1,
  Subtitles,
  Sun,
  Tag,
  Upload,
  WifiOff,
  X,
} from 'lucide-react';
import {AddMediaModal} from './components/AddMediaModal';
import {CastModal} from './components/CastModal';
import {DownloadsPopover} from './components/DownloadsPopover';
import {ExtractAudioModal, type ExtractAudioRange} from './components/ExtractAudioModal';
import {FormatSupportView} from './components/FormatSupportView';
import {MarkersView} from './components/MarkersView';
import {MediaLibrary} from './components/MediaLibrary';
import {PlaylistSidebar} from './components/PlaylistSidebar';
import {PWAInstallButton} from './components/PWAInstallButton';
import {SubtitlePanel} from './components/SubtitlePanel';
import {VideoMetaModal} from './components/VideoMetaModal';
import {VideoPlayer} from './components/VideoPlayer';
import {useCastController} from './hooks/useCastController';
import {useMediaEngine} from './hooks/useMediaEngine';
import {useMediaSession} from './hooks/useMediaSession';
import {useOnlineStatus} from './hooks/useOnlineStatus';
import type {
  AppSection,
  AspectRatioMode,
  CacheProgress,
  DownloadTask,
  LibrarySortMode,
  MediaFolder,
  PlaybackPreferences,
  SavedProgressEntry,
  SubtitleStyle,
  SubtitleTrack,
  VideoItem,
  VideoMarker,
} from './types/media';
import {resolveVideoAudioHeatmap} from './utils/audioHeatmap';
import {
  deleteFileHandle,
  getFileHandle,
  type PickedDirectoryEntry,
  pickLocalDirectoryWithHandles,
  pickLocalFilesWithHandles,
  readDroppedItems,
  readFileFromStoredHandle,
  saveFileHandle,
  supportsDirectoryPicker,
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
import {cacheBilibiliCoverToDisk} from './utils/coverCache';
import {SAMPLE_VIDEOS} from './utils/sampleLibrary';
import {fetchSubtitleTrack, readSubtitleFile} from './utils/subtitleParser';
import {
  convertLocalPathToUrl,
  deleteCoverFromDisk,
  getBaseNameFromPath,
  getFileSignatureKey,
  getLocalFileSize,
  isLocalDirectory,
  isTauriEnv,
  listenBilibiliDownloadProgress,
  listenExternalAdd,
  listenTauriDragDrop,
  loadDesktopAppData,
  normalizePathKey,
  openLocalFolder,
  parseBilibiliVideo,
  pickDirectoryDialog,
  readLocalSubtitleFromPath,
  registerLocalStreamUrl,
  resolveCoverAssetUrl,
  saveDesktopAppData,
  scanLocalFolder,
  startBilibiliDownload,
} from './utils/tauriBridge';
import {queueVideoCoverExtraction} from './utils/thumbnailExtractor';

const PREFS_KEY = 'purereel_prefs_v2';
const PROGRESS_KEY = 'purereel_progress_v2';
const LIBRARY_REFS_KEY = 'purereel_library_refs_v2';
const FOLDERS_KEY = 'purereel_folders_v1';
const DELETED_SAMPLES_KEY = 'purereel_deleted_samples_v1';
const MARKERS_KEY = 'purereel_markers_v1';
const BILI_TOOLS_KEY = 'purereel_bili_tools_v1';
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
  libraryCardWidth: 280,
  librarySort: 'addedDesc',
  theme: 'dark',
  subtitleStyle: {
    fontSize: 20,
    bgOpacity: 0.55,
    offsetSeconds: 0,
    bottomOffset: 34,
  },
};

function isEphemeralBiliProxyUrl(url: string): boolean {
  return (
    url.includes('://127.0.0.1:') &&
    (url.includes('/stream/') || url.includes('/mpd/'))
  );
}

function isLocalhostProxyUrl(url?: string): boolean {
  return Boolean(url && url.includes('://127.0.0.1:'));
}

function isEphemeralAssetUrl(url?: string): boolean {
  if (!url) return false;
  return (
    url.includes('://127.0.0.1:') ||
    url.startsWith('asset:') ||
    url.includes('asset.localhost')
  );
}

function buildSerializableRefs(list: VideoItem[], stripDataPosters = false): VideoItem[] {
  return list
    .filter((i) => {
      if (i.sourceKind === 'sample') return false;
      // Keep Bilibili entries that carry a permanent sourceUrl; drop only orphaned ephemeral proxy URLs
      if (i.sourceKind === 'stream' && isEphemeralBiliProxyUrl(i.src) && !(i.isBilibili && i.sourceUrl)) {
        return false;
      }
      return true;
    })
    .map((i) => {
      const isBili = Boolean(i.isBilibili && i.sourceUrl);
      const hasDiskCover = Boolean(i.localCoverPath);
      const rawPoster = hasDiskCover
        ? undefined
        : isBili
          ? i.remoteCoverUrl || (!isEphemeralAssetUrl(i.poster) ? i.poster : undefined)
          : !isEphemeralAssetUrl(i.poster)
            ? i.poster
            : undefined;
      const safePoster =
        stripDataPosters && rawPoster?.startsWith('data:') ? undefined : rawPoster;
      return {
        id: i.id,
        title: i.title,
        subtitle: i.subtitle,
        src: i.sourceKind === 'stream' && !isBili && !isEphemeralBiliProxyUrl(i.src) ? i.src : '',
        sourceUrl: isBili ? i.sourceUrl : i.sourceUrl,
        isBilibili: isBili || undefined,
        remoteCoverUrl: isBili ? i.remoteCoverUrl : undefined,
        localCoverPath: i.localCoverPath,
        localPath: i.localPath,
        progressKey: i.progressKey || i.id,
        hasFileHandle: i.hasFileHandle,
        fileName: i.fileName,
        poster: safePoster,
        format: i.format,
        sourceKind: i.sourceKind,
        duration: i.duration,
        sizeBytes: i.sizeBytes,
        resolution: i.resolution,
        codecHint: i.codecHint,
        addedAt: i.addedAt,
        cached: i.cached,
        folderId: i.folderId,
        tags: i.tags && i.tags.length > 0 ? i.tags : undefined,
        note: i.note && i.note.trim() ? i.note : undefined,
        subtitles: (i.subtitles || [])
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
      };
    });
}

function restoreLibraryRefs(savedRefs: VideoItem[], deletedSampleIds: string[]): VideoItem[] {
  const tauri = isTauriEnv();
  const deletedSet = new Set(deletedSampleIds);

  const restoredRefs: VideoItem[] = savedRefs
    .filter((item) => {
      if (item.sourceKind === 'stream' && isEphemeralBiliProxyUrl(item.src || '') && !(item.isBilibili && item.sourceUrl)) {
        return false;
      }
      return true;
    })
    .map((item) => {
      if (item.sourceKind === 'local') {
        if (item.localPath && tauri) {
          return {...item, needsRebind: false, src: ''};
        }
        return {...item, src: '', needsRebind: !item.cached};
      }
      if (item.isBilibili || (item.sourceKind === 'stream' && item.sourceUrl)) {
        const stableCover =
          item.remoteCoverUrl || (!isEphemeralAssetUrl(item.poster) ? item.poster : undefined);
        return {
          ...item,
          src: '',
          isBilibili: true,
          poster: stableCover,
          remoteCoverUrl: item.remoteCoverUrl || stableCover,
          localCoverPath: item.localCoverPath,
          needsRebind: false,
        };
      }
      return item;
    });

  const seenIds = new Set(restoredRefs.map((i) => i.id));
  const samples = SAMPLE_VIDEOS.filter((s) => !seenIds.has(s.id) && !deletedSet.has(s.id)).map((s) => ({
    ...s,
    progressKey: s.id,
  }));
  return [...restoredRefs, ...samples];
}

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

function loadInitialLibrary(deletedSampleIds: string[]): VideoItem[] {
  const savedRefs = loadJson<VideoItem[]>(LIBRARY_REFS_KEY, []);
  const legacyStreams = savedRefs.length === 0 ? loadJson<VideoItem[]>(LEGACY_STREAMS_KEY, []) : [];
  return restoreLibraryRefs([...savedRefs, ...legacyStreams], deletedSampleIds);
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
  const pendingMarkerSeekRef = useRef<{videoId: string; time: number} | null>(null);
  const activeLoopRangeRef = useRef<{start: number; end: number} | null>(null);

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

  const [deletedSampleIds, setDeletedSampleIds] = useState<string[]>(() =>
    loadJson<string[]>(DELETED_SAMPLES_KEY, [])
  );
  const [markers, setMarkers] = useState<VideoMarker[]>(() =>
    loadJson<VideoMarker[]>(MARKERS_KEY, [])
  );
  const [pendingRangeStart, setPendingRangeStart] = useState<number | null>(null);
  const [activeLoopRange, setActiveLoopRange] = useState<{start: number; end: number} | null>(null);
  activeLoopRangeRef.current = activeLoopRange;

  // Media library state (initialized once without double-calling loader)
  const initialLibraryRef = useRef<VideoItem[] | null>(null);
  if (!initialLibraryRef.current) {
    initialLibraryRef.current = loadInitialLibrary(loadJson<string[]>(DELETED_SAMPLES_KEY, []));
  }
  const [library, setLibrary] = useState<VideoItem[]>(initialLibraryRef.current);
  const libraryRef = useRef<VideoItem[]>(library);
  libraryRef.current = library;
  const [folders, setFolders] = useState<MediaFolder[]>(() =>
    loadJson<MediaFolder[]>(FOLDERS_KEY, [])
  );
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const [activeId, setActiveId] = useState<string>(() => initialLibraryRef.current?.[0]?.id || '');
  const [resolvedSrc, setResolvedSrc] = useState<string | null>(null);
  const [reloadSeed, setReloadSeed] = useState(0);
  const [activeHeatmap, setActiveHeatmap] = useState<number[] | null>(null);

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
  const [downloadsOpen, setDownloadsOpen] = useState(false);
  const [downloadTasks, setDownloadTasks] = useState<DownloadTask[]>([]);
  const [extractModalOpen, setExtractModalOpen] = useState(false);
  const [extractTargetItem, setExtractTargetItem] = useState<VideoItem | null>(null);
  const [extractInitialRange, setExtractInitialRange] = useState<ExtractAudioRange | null>(null);
  const [metaModalItem, setMetaModalItem] = useState<VideoItem | null>(null);
  const [biliToolsState, setBiliToolsState] = useState<Record<string, unknown>>(() =>
    loadJson<Record<string, unknown>>(BILI_TOOLS_KEY, {})
  );
  const desktopDataHydratedRef = useRef(false);
  const desktopSaveTimerRef = useRef<number | null>(null);
  const progressDesktopTimerRef = useRef<number | null>(null);
  const resolvedSrcItemIdRef = useRef<string | null>(null);
  const biliRefreshingRef = useRef<Set<string>>(new Set());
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

  const allLibraryTags = useMemo(() => {
    const tagSet = new Set<string>();
    for (const item of library) {
      if (item.tags) {
        for (const t of item.tags) {
          if (t.trim()) tagSet.add(t.trim());
        }
      }
    }
    return Array.from(tagSet).sort((a, b) => a.localeCompare(b, 'zh-CN'));
  }, [library]);

  const progressUpdatedMap = useMemo(() => {
    const map: Record<string, number> = {};
    for (const [k, entry] of Object.entries(progressMap)) {
      if (entry?.updatedAt) map[k] = entry.updatedAt;
    }
    return map;
  }, [progressMap]);

  const latestDesktopStateRef = useRef({
    prefs,
    library,
    folders,
    deletedSampleIds,
    markers,
    biliToolsState,
  });
  latestDesktopStateRef.current = {
    prefs,
    library,
    folders,
    deletedSampleIds,
    markers,
    biliToolsState,
  };

  const flushDesktopDataToDisk = useCallback(() => {
    if (!isTauriEnv() || !desktopDataHydratedRef.current) return;
    if (desktopSaveTimerRef.current) {
      window.clearTimeout(desktopSaveTimerRef.current);
      desktopSaveTimerRef.current = null;
    }
    const snap = latestDesktopStateRef.current;
    saveDesktopAppData({
      version: 1,
      updatedAt: Date.now(),
      prefs: snap.prefs,
      progressMap: progressMapRef.current,
      libraryRefs: buildSerializableRefs(snap.library, true),
      folders: snap.folders,
      deletedSampleIds: snap.deletedSampleIds,
      markers: snap.markers,
      biliTools: snap.biliToolsState,
    });
  }, []);

  const flushProgressToStorage = useCallback(
    (persistDesktop = true) => {
      if (progressPersistTimerRef.current) {
        window.clearTimeout(progressPersistTimerRef.current);
        progressPersistTimerRef.current = null;
      }
      try {
        localStorage.setItem(PROGRESS_KEY, JSON.stringify(progressMapRef.current));
      } catch {
        // ignore quota errors
      }
      if (persistDesktop) {
        flushDesktopDataToDisk();
      }
    },
    [flushDesktopDataToDisk]
  );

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
      if (syncImmediate || now - lastUiSyncRef.current > 5000) {
        lastUiSyncRef.current = now;
        setProgressMap(progressMapRef.current);
      }

      if (syncImmediate) {
        flushProgressToStorage(true);
      } else if (!progressPersistTimerRef.current) {
        progressPersistTimerRef.current = window.setTimeout(() => flushProgressToStorage(false), 8000);
      }
    },
    [flushProgressToStorage]
  );

  // Persist prefs, sync theme (暖纸白 / 暗夜黑), deleted sample ids, markers & cleanup timer
  useEffect(() => {
    const activeTheme = prefs.theme === 'paper' ? 'paper' : 'dark';
    document.documentElement.dataset.theme = activeTheme;
    document.documentElement.classList.toggle('dark', activeTheme === 'dark');
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', activeTheme === 'paper' ? '#F5F0E6' : '#0A0B0D');
    }
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch {
      // ignore quota errors
    }
  }, [prefs]);

  useEffect(() => {
    try {
      localStorage.setItem(DELETED_SAMPLES_KEY, JSON.stringify(deletedSampleIds));
    } catch {
      // ignore
    }
  }, [deletedSampleIds]);

  useEffect(() => {
    try {
      localStorage.setItem(MARKERS_KEY, JSON.stringify(markers));
    } catch {
      // ignore
    }
  }, [markers]);

  useEffect(() => {
    try {
      localStorage.setItem(FOLDERS_KEY, JSON.stringify(folders));
    } catch {
      // ignore
    }
  }, [folders]);

  useEffect(() => {
    return () => {
      flushProgressToStorage();
    };
  }, [flushProgressToStorage]);

  // Listen for Bilibili external tool preference updates from modals
  useEffect(() => {
    const onBiliPrefsChanged = (evt: Event) => {
      const detail = (evt as CustomEvent<Record<string, unknown>>).detail;
      if (detail && typeof detail === 'object') {
        setBiliToolsState(detail);
      } else {
        setBiliToolsState(loadJson<Record<string, unknown>>(BILI_TOOLS_KEY, {}));
      }
    };
    window.addEventListener('purereel:bili-prefs-changed', onBiliPrefsChanged);
    return () => window.removeEventListener('purereel:bili-prefs-changed', onBiliPrefsChanged);
  }, []);

  // Hydrate portable <exe_dir>/data/purereel_data.json on desktop startup (or migrate existing localStorage once)
  useEffect(() => {
    if (!isTauriEnv()) return;
    let cancelled = false;
    (async () => {
      const data = await loadDesktopAppData();
      if (cancelled) return;
      if (data) {
        if (data.prefs && typeof data.prefs === 'object') {
          const savedPrefs = data.prefs as Partial<PlaybackPreferences>;
          setPrefs({
            ...DEFAULT_PREFS,
            ...savedPrefs,
            subtitleStyle: {
              ...DEFAULT_PREFS.subtitleStyle,
              ...(savedPrefs.subtitleStyle || {}),
            },
          });
        }
        if (data.progressMap && typeof data.progressMap === 'object') {
          const nextProg = data.progressMap as Record<string, SavedProgressEntry>;
          progressMapRef.current = nextProg;
          setProgressMap(nextProg);
        }
        const nextDeleted = Array.isArray(data.deletedSampleIds) ? data.deletedSampleIds : [];
        setDeletedSampleIds(nextDeleted);
        if (Array.isArray(data.markers)) {
          setMarkers(data.markers as VideoMarker[]);
        }
        if (Array.isArray(data.folders)) {
          setFolders(data.folders as MediaFolder[]);
        }
        if (Array.isArray(data.libraryRefs)) {
          const restored = restoreLibraryRefs(data.libraryRefs as VideoItem[], nextDeleted);
          const withLocalCovers = await Promise.all(
            restored.map(async (it) => {
              if (!it.localCoverPath) return it;
              const assetUrl = await resolveCoverAssetUrl(it.localCoverPath);
              return assetUrl
                ? {...it, poster: assetUrl}
                : {...it, localCoverPath: undefined};
            })
          );
          if (cancelled) return;
          setLibrary(withLocalCovers);
          setActiveId((prev) =>
            withLocalCovers.some((i) => i.id === prev) ? prev : withLocalCovers[0]?.id || ''
          );
        }
        if (data.biliTools && typeof data.biliTools === 'object') {
          setBiliToolsState(data.biliTools);
          try {
            localStorage.setItem(BILI_TOOLS_KEY, JSON.stringify(data.biliTools));
          } catch {
            // ignore
          }
        }
        desktopDataHydratedRef.current = true;
      } else {
        desktopDataHydratedRef.current = true;
        flushDesktopDataToDisk();
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [flushDesktopDataToDisk]);

  // Debounced persist of structural app data to <exe_dir>/data/purereel_data.json on desktop
  useEffect(() => {
    if (!isTauriEnv() || !desktopDataHydratedRef.current) return;
    if (desktopSaveTimerRef.current) window.clearTimeout(desktopSaveTimerRef.current);
    desktopSaveTimerRef.current = window.setTimeout(() => {
      flushDesktopDataToDisk();
    }, 1200);
    return () => {
      if (desktopSaveTimerRef.current) {
        window.clearTimeout(desktopSaveTimerRef.current);
        desktopSaveTimerRef.current = null;
      }
    };
  }, [prefs, library, folders, deletedSampleIds, markers, biliToolsState, flushDesktopDataToDisk]);

  // Non-resetting desktop checkpoint every 15s during continuous playback (immediate flush happens on pause/exit)
  useEffect(() => {
    if (!isTauriEnv() || !desktopDataHydratedRef.current) return;
    if (progressDesktopTimerRef.current) return;
    progressDesktopTimerRef.current = window.setTimeout(() => {
      progressDesktopTimerRef.current = null;
      flushDesktopDataToDisk();
    }, 15000);
  }, [progressMap, flushDesktopDataToDisk]);

  useEffect(() => {
    return () => {
      if (progressDesktopTimerRef.current) {
        window.clearTimeout(progressDesktopTimerRef.current);
        progressDesktopTimerRef.current = null;
      }
    };
  }, []);

  // Persist ONLY lightweight references (real local paths, file signatures, permanent stream/B站 URLs) — ZERO video bytes!
  useEffect(() => {
    try {
      const refs = buildSerializableRefs(library, false);
      localStorage.setItem(LIBRARY_REFS_KEY, JSON.stringify(refs));
    } catch {
      // QuotaExceededError fallback: retry without inline base64 data-URL posters so paths/folders still persist
      try {
        const slimRefs = buildSerializableRefs(library, true);
        localStorage.setItem(LIBRARY_REFS_KEY, JSON.stringify(slimRefs));
      } catch {
        // ignore if storage is completely unavailable
      }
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
  const activeItemIsBilibili = Boolean(activeItem?.isBilibili);
  const activeItemSourceUrl = activeItem?.sourceUrl;
  const activeSubtitleSignature = useMemo(
    () =>
      (activeItem?.subtitles || [])
        .map((s) => `${s.id}:${s.url || ''}:${s.localPath || ''}:${s.cues.length}`)
        .join('|'),
    [activeItem?.subtitles]
  );

  const activeItemRef = useRef<VideoItem | null>(activeItem);
  activeItemRef.current = activeItem;

  // Auto-generate audio energy heatmap in the background for both local and online videos
  useEffect(() => {
    const item = activeItemRef.current;
    if (
      !item ||
      !activeItemId ||
      activeItemNeedsRebind ||
      !resolvedSrc ||
      resolvedSrcItemIdRef.current !== activeItemId
    ) {
      setActiveHeatmap(null);
      return;
    }
    setActiveHeatmap(null);
    const controller = new AbortController();
    const customFfmpeg =
      typeof biliToolsState.customFfmpeg === 'string' && biliToolsState.customFfmpeg.trim()
        ? biliToolsState.customFfmpeg.trim()
        : undefined;
    // Slight delay so initial video startup and seek take top I/O priority
    const timer = window.setTimeout(() => {
      void resolveVideoAudioHeatmap({
        item,
        resolvedSrc,
        customFfmpeg,
        signal: controller.signal,
      }).then((bins) => {
        if (!controller.signal.aborted && bins) {
          setActiveHeatmap(bins);
        }
      });
    }, 500);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [activeItemId, activeItemLocalPath, activeItemNeedsRebind, resolvedSrc, biliToolsState.customFfmpeg]);

  // Resolve playback URL using stable primitive deps so updating duration never re-triggers URL resolution!
  useEffect(() => {
    if (!activeItemId) {
      resolvedSrcItemIdRef.current = null;
      setResolvedSrc(null);
      return;
    }
    // Synchronously drop stale previous-video URL so neither player nor heatmap can see the wrong item's source
    if (resolvedSrcItemIdRef.current !== activeItemId) {
      resolvedSrcItemIdRef.current = null;
      setResolvedSrc(null);
    }
    let cancelled = false;

    const commitSrc = (url: string | null) => {
      if (cancelled) return;
      resolvedSrcItemIdRef.current = url ? activeItemId : null;
      setResolvedSrc(url);
    };

    (async () => {
      let forceOnlineRefresh = false;
      if (activeItemLocalPath && isTauriEnv()) {
        try {
          const streamUrl = await registerLocalStreamUrl(activeItemLocalPath);
          commitSrc(streamUrl);
          return;
        } catch {
          if (activeItemIsBilibili && activeItemSourceUrl) {
            forceOnlineRefresh = true;
            if (!cancelled) {
              showToast('本地下载文件已失效，正在切回在线片源');
              setLibrary((prev) =>
                prev.map((it) =>
                  it.id === activeItemId
                    ? {...it, localPath: undefined, fileName: undefined, src: '', subtitle: 'B站 · 在线串流'}
                    : it
                )
              );
            }
          } else {
            commitSrc(null);
            return;
          }
        }
      }

      if (activeItemNeedsRebind && !blobUrlsRef.current.has(activeItemId) && !cachedIds.has(activeItemId)) {
        commitSrc(null);
        return;
      }

      const memBlob = blobUrlsRef.current.get(activeItemId);
      if (memBlob) {
        commitSrc(memBlob);
        return;
      }

      if (cachedIds.has(activeItemId)) {
        const rec = await getCachedRecord(activeItemId);
        if (rec && !cancelled) {
          const url = URL.createObjectURL(rec.blob);
          blobUrlsRef.current.set(activeItemId, url);
          commitSrc(url);
          return;
        }
      }

      // Auto re-parse persisted Bilibili videos whose ephemeral localhost proxy URL expired after restart
      // (or when a merged local download file was moved/deleted)
      if (activeItemIsBilibili && activeItemSourceUrl && (!activeItemSrc || forceOnlineRefresh)) {
        if (!isTauriEnv()) {
          if (!cancelled) {
            commitSrc(null);
            showToast('B站视频需在桌面版中重新解析播放');
          }
          return;
        }
        if (biliRefreshingRef.current.has(activeItemId)) return;
        biliRefreshingRef.current.add(activeItemId);
        showToast('正在重新连接 B 站片源…');
        try {
          const toolPrefs = loadJson<{
            customYtDlp?: string;
            customFfmpeg?: string;
            cookiesSource?: string;
            cookiesFile?: string;
          }>(BILI_TOOLS_KEY, {});
          const cookiesBrowser =
            toolPrefs.cookiesSource === 'firefox' ||
            toolPrefs.cookiesSource === 'edge' ||
            toolPrefs.cookiesSource === 'chrome'
              ? toolPrefs.cookiesSource
              : undefined;
          const cookiesFile =
            toolPrefs.cookiesSource === 'cookies_file' && toolPrefs.cookiesFile?.trim()
              ? toolPrefs.cookiesFile.trim()
              : undefined;
          const info = await parseBilibiliVideo(
            activeItemSourceUrl,
            toolPrefs.customYtDlp,
            toolPrefs.customFfmpeg,
            cookiesBrowser,
            cookiesFile
          );
          const freshUrl = info.streamUrl || '';
          const isDash = freshUrl.includes('/mpd/');
          setLibrary((prev) =>
            prev.map((it) =>
              it.id === activeItemId
                ? {
                    ...it,
                    title: it.title || info.title,
                    src: freshUrl,
                    poster: it.localCoverPath
                      ? it.poster
                      : info.coverUrl || info.rawCoverUrl || it.poster,
                    remoteCoverUrl: info.rawCoverUrl || it.remoteCoverUrl,
                    duration: info.duration || it.duration,
                    format: isDash ? 'DASH' : 'MP4',
                    codecHint: isDash ? 'B站 · DASH' : 'B站 · MP4',
                    subtitle: info.streamLabel
                      ? `B站直连播放 · ${info.streamLabel}`
                      : it.subtitle,
                  }
                : it
            )
          );
          const existingRef = libraryRef.current.find((it) => it.id === activeItemId);
          if (!existingRef?.localCoverPath && (info.coverUrl || info.rawCoverUrl)) {
            cacheBilibiliCoverToDisk(activeItemId, info.coverUrl, info.rawCoverUrl).then(
              (saved) => {
                if (!saved) return;
                setLibrary((prev) =>
                  prev.map((it) =>
                    it.id === activeItemId
                      ? {
                          ...it,
                          localCoverPath: saved.localCoverPath,
                          poster: saved.assetUrl,
                        }
                      : it
                  )
                );
              }
            );
          }
          commitSrc(freshUrl || null);
        } catch (err) {
          if (!cancelled) {
            const msg = err instanceof Error ? err.message : String(err);
            showToast(`B 站片源连接失败：${msg}`);
            commitSrc(null);
          }
        } finally {
          biliRefreshingRef.current.delete(activeItemId);
        }
        return;
      }

      commitSrc(activeItemSrc || null);
    })();

    return () => {
      cancelled = true;
    };
  }, [
    activeItemId,
    activeItemLocalPath,
    activeItemNeedsRebind,
    activeItemSrc,
    activeItemIsBilibili,
    activeItemSourceUrl,
    cachedIds,
    reloadSeed,
    showToast,
  ]);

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
    (item: VideoItem, autoPlay = true, preserveLoopRange = false) => {
      const v = videoRef.current;
      const currentActive = activeItemRef.current;
      if (v && currentActive && !v.ended && v.currentTime > 1) {
        saveProgress(currentActive, v.currentTime, v.duration, true);
      }
      if (!preserveLoopRange) {
        setActiveLoopRange(null);
      }
      setPendingRangeStart(null);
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
    const current = library.find((i) => i.id === activeId);
    const scope =
      current?.folderId
        ? library.filter((i) => i.folderId === current.folderId)
        : library;
    const pool = scope.length > 0 ? scope : library;
    const idx = pool.findIndex((i) => i.id === activeId);
    const nextIdx = (idx + 1) % pool.length;
    selectVideo(pool[nextIdx], true);
  }, [library, activeId, selectVideo]);

  const playPrev = useCallback(() => {
    if (library.length === 0) return;
    const current = library.find((i) => i.id === activeId);
    const scope =
      current?.folderId
        ? library.filter((i) => i.folderId === current.folderId)
        : library;
    const pool = scope.length > 0 ? scope : library;
    const idx = pool.findIndex((i) => i.id === activeId);
    const prevIdx = (idx - 1 + pool.length) % pool.length;
    selectVideo(pool[prevIdx], true);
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
      const cur = activeItemRef.current;
      if (cur && Number.isFinite(v.currentTime) && v.currentTime >= 1) {
        saveProgressRef.current(cur, v.currentTime, v.duration, false);
      }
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
      const pendingSeek = pendingMarkerSeekRef.current;
      const cur = activeItemRef.current;
      if (pendingSeek && cur && pendingSeek.videoId === cur.id) {
        pendingMarkerSeekRef.current = null;
        try {
          v.currentTime = Math.max(0, Math.min(v.duration || Infinity, pendingSeek.time));
          setCurrentTime(v.currentTime);
        } catch {
          // ignore
        }
      }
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
      const loop = activeLoopRangeRef.current;
      if (loop && loop.end > loop.start + 0.2 && v.currentTime >= loop.end) {
        v.currentTime = loop.start;
        setCurrentTime(loop.start);
        return;
      }
      setCurrentTime(v.currentTime);
      if (v.buffered.length > 0) {
        let end = v.buffered.end(v.buffered.length - 1);
        for (let i = 0; i < v.buffered.length; i += 1) {
          if (v.currentTime >= v.buffered.start(i) - 0.1 && v.currentTime <= v.buffered.end(i) + 0.1) {
            end = v.buffered.end(i);
            break;
          }
        }
        setBufferedEnd((prev) => (Math.abs(prev - end) > 0.35 ? end : prev));
      }
      const now = Date.now();
      const cur = activeItemRef.current;
      if (cur && now - lastSaveRef.current > 1500 && v.currentTime >= 1) {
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
      } else if (prefsRef.current.loopMode === 'pause') {
        // Stay paused after current video finishes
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

  const handleChangeCardWidth = useCallback((width: number) => {
    const clamped = Math.max(180, Math.min(480, Math.round(width)));
    setPrefs((prev) => ({...prev, libraryCardWidth: clamped}));
  }, []);

  const handleChangeSortMode = useCallback((mode: LibrarySortMode) => {
    setPrefs((prev) => ({...prev, librarySort: mode}));
  }, []);

  const handleSaveVideoMeta = useCallback(
    (itemId: string, patch: {tags: string[]; note: string}) => {
      setLibrary((prev) =>
        prev.map((it) =>
          it.id === itemId
            ? {
                ...it,
                tags: patch.tags,
                note: patch.note.trim() || undefined,
              }
            : it
        )
      );
      showToast('已保存标签与备注');
    },
    [showToast]
  );

  // Extract real video thumbnail covers in memory only (local videos do NOT write cover files to data/covers/)
  const scheduleCoverExtraction = useCallback((itemId: string, src: string) => {
    if (!src) return;
    queueVideoCoverExtraction(src, (meta) => {
      if (!meta.poster && !meta.duration && !meta.resolution) return;
      const posterDataUrl = meta.poster;
      setLibrary((prev) =>
        prev.map((it) => {
          if (it.id !== itemId) return it;
          return {
            ...it,
            poster: it.localCoverPath ? it.poster : posterDataUrl || it.poster,
            duration: meta.duration || it.duration,
            resolution: meta.resolution || it.resolution,
          };
        })
      );
    });
  }, []);

  // Backfill covers on startup (and after desktop data hydration):
  // - local videos missing a poster -> extract thumbnail into memory only (no file in data/covers/)
  // - Bilibili videos missing localCoverPath -> download, compress to tiny WebP, save to data/covers/
  const coverBackfillAttemptedRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!isTauriEnv() || !desktopDataHydratedRef.current) return;
    const localMissing = library.filter(
      (i) =>
        i.sourceKind === 'local' &&
        i.localPath &&
        !i.localCoverPath &&
        !i.poster &&
        !coverBackfillAttemptedRef.current.has(i.id)
    );
    const biliMissingCover = library.filter(
      (i) =>
        i.isBilibili &&
        !i.localCoverPath &&
        Boolean(i.remoteCoverUrl || (i.poster && isLocalhostProxyUrl(i.poster))) &&
        !coverBackfillAttemptedRef.current.has(`bili:${i.id}`)
    );

    if (localMissing.length === 0 && biliMissingCover.length === 0) {
      return;
    }

    for (const item of localMissing) coverBackfillAttemptedRef.current.add(item.id);
    for (const item of biliMissingCover) coverBackfillAttemptedRef.current.add(`bili:${item.id}`);

    (async () => {
      for (const item of biliMissingCover) {
        const proxyUrl = item.poster && isLocalhostProxyUrl(item.poster) ? item.poster : undefined;
        const saved = await cacheBilibiliCoverToDisk(item.id, proxyUrl, item.remoteCoverUrl);
        if (saved) {
          setLibrary((prev) =>
            prev.map((it) =>
              it.id === item.id
                ? {...it, localCoverPath: saved.localCoverPath, poster: saved.assetUrl}
                : it
            )
          );
        }
      }
      for (const item of localMissing) {
        if (!item.localPath) continue;
        try {
          const url = await convertLocalPathToUrl(item.localPath);
          scheduleCoverExtraction(item.id, url);
        } catch {
          // ignore
        }
      }
    })();
  }, [library, scheduleCoverExtraction]);

  // Markers for current video
  const activeVideoKey = activeItem ? activeItem.progressKey || activeItem.id : null;
  const activeMarkers = useMemo(
    () => (activeVideoKey ? markers.filter((m) => m.videoKey === activeVideoKey) : []),
    [markers, activeVideoKey]
  );

  const handleAddPointMarker = useCallback(
    (customLabel?: string) => {
      const cur = activeItemRef.current;
      if (!cur) return;
      const t = videoRef.current?.currentTime ?? 0;
      const key = cur.progressKey || cur.id;
      const newMarker: VideoMarker = {
        id: `mk-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        videoKey: key,
        videoTitle: cur.title,
        type: 'point',
        startTime: Math.max(0, t),
        label: customLabel?.trim() || `时间点 ${formatTime(t)}`,
        createdAt: Date.now(),
      };
      setMarkers((prev) => [newMarker, ...prev]);
      showToast(`已标记时间点 ${formatTime(t)}`);
    },
    [showToast]
  );

  const handleToggleRangeMarker = useCallback(
    (customLabel?: string) => {
      const cur = activeItemRef.current;
      if (!cur) return;
      const t = Math.max(0, videoRef.current?.currentTime ?? 0);
      if (pendingRangeStart === null) {
        setPendingRangeStart(t);
        showToast(`已设起点 ${formatTime(t)}，播放到结束处再点一次完成标记`);
        return;
      }
      const start = Math.min(pendingRangeStart, t);
      const end = Math.max(pendingRangeStart, t);
      if (end - start < 0.5) {
        showToast('时间段太短，请继续播放后再设终点');
        return;
      }
      const key = cur.progressKey || cur.id;
      const newMarker: VideoMarker = {
        id: `mk-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        videoKey: key,
        videoTitle: cur.title,
        type: 'range',
        startTime: start,
        endTime: end,
        label: customLabel?.trim() || `片段 ${formatTime(start)} – ${formatTime(end)}`,
        createdAt: Date.now(),
      };
      setMarkers((prev) => [newMarker, ...prev]);
      setPendingRangeStart(null);
      showToast(`已标记时间段 ${formatTime(start)} – ${formatTime(end)}`);
    },
    [pendingRangeStart, showToast]
  );

  const handleAddPointMarkerQuick = useCallback(() => {
    handleAddPointMarker();
  }, [handleAddPointMarker]);

  const handleClearLoopRange = useCallback(() => {
    setActiveLoopRange(null);
  }, []);

  const handleCancelPendingRange = useCallback(() => {
    setPendingRangeStart(null);
  }, []);

  const handleOpenRecordsView = useCallback(() => {
    setSection('records');
  }, []);

  const handleUpdateMarker = useCallback((id: string, patch: Partial<Pick<VideoMarker, 'label'>>) => {
    setMarkers((prev) => prev.map((m) => (m.id === id ? {...m, ...patch} : m)));
  }, []);

  const handleDeleteMarker = useCallback(
    (id: string) => {
      setMarkers((prev) => prev.filter((m) => m.id !== id));
      showToast('已删除标记');
    },
    [showToast]
  );

  const handleClearMarkers = useCallback(
    (ids: string[]) => {
      const removeSet = new Set(ids);
      setMarkers((prev) => prev.filter((m) => !removeSet.has(m.id)));
      showToast(`已清空 ${ids.length} 条记录`);
    },
    [showToast]
  );

  const handleJumpToMarker = useCallback(
    (marker: VideoMarker, loopRange = false) => {
      const target = library.find(
        (i) => (i.progressKey || i.id) === marker.videoKey || i.id === marker.videoKey
      );
      if (!target) {
        showToast('原视频已不在播放列表中');
        return;
      }
      if (loopRange && marker.type === 'range' && marker.endTime !== undefined && marker.endTime > marker.startTime) {
        setActiveLoopRange({start: marker.startTime, end: marker.endTime});
        showToast(`已开启区间循环 ${formatTime(marker.startTime)} – ${formatTime(marker.endTime)}`);
      } else {
        setActiveLoopRange(null);
      }

      if (target.id === activeId && !target.needsRebind) {
        handleSeek(marker.startTime);
        setSection('cinema');
        videoRef.current?.play().catch(() => {});
      } else {
        pendingMarkerSeekRef.current = {videoId: target.id, time: marker.startTime};
        selectVideo(target, true, loopRange);
      }
    },
    [library, activeId, handleSeek, selectVideo, showToast]
  );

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

  // Import a local directory in Tauri desktop app, keeping videos neatly inside folder/subfolders
  const importDesktopFolder = useCallback(
    async (dirPath: string, switchToLibrary = true, isRefresh = false) => {
      try {
        const scanned = await scanLocalFolder(dirPath);
        const now = Date.now();
        const rootNorm = normalizePathKey(scanned.rootPath).replace(/^path:/, '');
        const rootFolderId = `folder:${rootNorm}`;

        const nextFoldersMap = new Map<string, MediaFolder>();
        nextFoldersMap.set(rootFolderId, {
          id: rootFolderId,
          name: scanned.rootName || getBaseNameFromPath(scanned.rootPath),
          localPath: scanned.rootPath,
          addedAt: now,
        });

        const sortedFiles = [...scanned.files].sort((a, b) => {
          const dirCmp = a.relativeDir.localeCompare(b.relativeDir, 'zh-CN', {numeric: true});
          if (dirCmp !== 0) return dirCmp;
          return a.fileName.localeCompare(b.fileName, 'zh-CN', {numeric: true});
        });

        const folderItems: VideoItem[] = [];
        for (const f of sortedFiles) {
          let targetFolderId = rootFolderId;
          if (f.relativeDir) {
            const parts = f.relativeDir.split('/').filter(Boolean);
            let accRel = '';
            let parentId = rootFolderId;
            for (const seg of parts) {
              accRel = accRel ? `${accRel}/${seg}` : seg;
              const subId = `folder:${rootNorm}/${accRel.toLowerCase()}`;
              if (!nextFoldersMap.has(subId)) {
                const subLocalPath = `${scanned.rootPath.replace(/[\\/]+$/, '')}${
                  scanned.rootPath.includes('\\') ? '\\' : '/'
                }${accRel.replace(/\//g, scanned.rootPath.includes('\\') ? '\\' : '/')}`;
                nextFoldersMap.set(subId, {
                  id: subId,
                  name: seg,
                  localPath: subLocalPath,
                  parentId,
                  addedAt: now,
                });
              }
              parentId = subId;
            }
            targetFolderId = parentId;
          }

          const format = detectVideoFormat(f.fileName);
          const sigKey = normalizePathKey(f.path);
          const savedPos = progressMapRef.current[sigKey];
          folderItems.push({
            id: sigKey,
            progressKey: sigKey,
            title: getDisplayTitleFromName(f.fileName),
            subtitle: `本地路径 · ${format}`,
            src: '',
            localPath: f.path,
            fileName: f.fileName,
            format: format === 'UNKNOWN' ? 'MP4' : format,
            sourceKind: 'local',
            sizeBytes: f.sizeBytes || undefined,
            duration: savedPos?.duration,
            codecHint: format,
            subtitles: [],
            addedAt: now,
            needsRebind: false,
            folderId: targetFolderId,
          });
        }

        const newFolders = Array.from(nextFoldersMap.values());
        setFolders((prev) => {
          const map = new Map(prev.map((fd) => [fd.id, fd]));
          for (const fd of newFolders) {
            const existing = map.get(fd.id);
            map.set(fd.id, existing ? {...existing, name: fd.name, localPath: fd.localPath, parentId: fd.parentId} : fd);
          }
          return Array.from(map.values());
        });

        setLibrary((prev) => {
          const byId = new Map(prev.map((i) => [i.id, i]));
          for (const item of folderItems) {
            const existing = byId.get(item.id);
            byId.set(
              item.id,
              existing
                ? {
                    ...existing,
                    ...item,
                    poster: existing.poster,
                    duration: existing.duration || item.duration,
                    resolution: existing.resolution,
                    subtitles: existing.subtitles,
                  }
                : item
            );
          }
          return Array.from(byId.values());
        });

        if (switchToLibrary) {
          setSection('library');
        }

        // Extract thumbnails in background (cap immediate batch so very large folders stay snappy)
        const previewBatch = folderItems.slice(0, 24);
        for (const item of previewBatch) {
          if (item.localPath) {
            convertLocalPathToUrl(item.localPath)
              .then((url) => scheduleCoverExtraction(item.id, url))
              .catch(() => {});
          }
        }

        const truncatedNote = scanned.truncated ? '（已达单次扫描上限 1000 个）' : '';
        showToast(
          isRefresh
            ? `已刷新「${scanned.rootName}」，共 ${folderItems.length} 个视频${truncatedNote}`
            : `已添加文件夹「${scanned.rootName}」（${folderItems.length} 个视频）${truncatedNote}`
        );
      } catch (err) {
        showToast(err instanceof Error ? err.message : '扫描文件夹失败');
      }
    },
    [scheduleCoverExtraction, showToast]
  );

  // Import a directory in Web browser (via showDirectoryPicker or <input webkitdirectory>)
  const importWebFolderEntries = useCallback(
    async (rootName: string, entries: PickedDirectoryEntry[], truncated = false) => {
      if (entries.length === 0) {
        showToast('该文件夹内未找到支持的视频文件');
        return;
      }
      const now = Date.now();
      const rootSlug = rootName.trim().toLowerCase().replace(/\s+/g, '-') || `dir-${now}`;
      const rootFolderId = `folder:web:${rootSlug}`;

      const nextFoldersMap = new Map<string, MediaFolder>();
      nextFoldersMap.set(rootFolderId, {
        id: rootFolderId,
        name: rootName,
        addedAt: now,
      });

      const sortedEntries = [...entries].sort((a, b) => {
        const dirCmp = a.relativeDir.localeCompare(b.relativeDir, 'zh-CN', {numeric: true});
        if (dirCmp !== 0) return dirCmp;
        return a.file.name.localeCompare(b.file.name, 'zh-CN', {numeric: true});
      });

      const newItems: VideoItem[] = [];
      for (const entry of sortedEntries) {
        let targetFolderId = rootFolderId;
        if (entry.relativeDir) {
          const parts = entry.relativeDir.split('/').filter(Boolean);
          let accRel = '';
          let parentId = rootFolderId;
          for (const seg of parts) {
            accRel = accRel ? `${accRel}/${seg}` : seg;
            const subId = `folder:web:${rootSlug}/${accRel.toLowerCase()}`;
            if (!nextFoldersMap.has(subId)) {
              nextFoldersMap.set(subId, {
                id: subId,
                name: seg,
                parentId,
                addedAt: now,
              });
            }
            parentId = subId;
          }
          targetFolderId = parentId;
        }

        const file = entry.file;
        const format = detectVideoFormat(file.name, file.type);
        const sigKey = getFileSignatureKey(file);
        const existingBlob = blobUrlsRef.current.get(sigKey);
        if (existingBlob) URL.revokeObjectURL(existingBlob);
        const blobUrl = URL.createObjectURL(file);
        blobUrlsRef.current.set(sigKey, blobUrl);
        localFilesRef.current.set(sigKey, file);

        if (entry.handle) {
          saveFileHandle(sigKey, entry.handle);
        }

        const savedPos = progressMapRef.current[sigKey];
        newItems.push({
          id: sigKey,
          progressKey: sigKey,
          title: getDisplayTitleFromName(file.name),
          subtitle: `本地引用 · ${format}`,
          src: blobUrl,
          fileName: file.name,
          hasFileHandle: Boolean(entry.handle),
          needsRebind: false,
          format: format === 'UNKNOWN' ? 'MP4' : format,
          sourceKind: 'local',
          sizeBytes: file.size,
          duration: savedPos?.duration,
          codecHint: file.type || format,
          subtitles: [],
          addedAt: now,
          folderId: targetFolderId,
        });
      }

      const newFolders = Array.from(nextFoldersMap.values());
      setFolders((prev) => {
        const map = new Map(prev.map((fd) => [fd.id, fd]));
        for (const fd of newFolders) {
          const existing = map.get(fd.id);
          map.set(fd.id, existing ? {...existing, name: fd.name, parentId: fd.parentId} : fd);
        }
        return Array.from(map.values());
      });

      setLibrary((prev) => {
        const byId = new Map(prev.map((i) => [i.id, i]));
        for (const item of newItems) {
          const existing = byId.get(item.id);
          byId.set(
            item.id,
            existing
              ? {
                  ...existing,
                  ...item,
                  poster: existing.poster,
                  duration: existing.duration || item.duration,
                  subtitles: existing.subtitles,
                }
              : item
          );
        }
        return Array.from(byId.values());
      });

      setSection('library');
      for (const item of newItems.slice(0, 24)) {
        if (item.src) scheduleCoverExtraction(item.id, item.src);
      }

      const truncatedNote = truncated ? '（已达单次扫描上限 1000 个）' : '';
      showToast(`已添加文件夹「${rootName}」（${newItems.length} 个视频）${truncatedNote}`);
    },
    [scheduleCoverExtraction, showToast]
  );

  const handleAddFolder = useCallback(async () => {
    if (isTauriEnv()) {
      try {
        const dirPath = await pickDirectoryDialog('选择要添加到媒体库的视频文件夹');
        if (dirPath) {
          await importDesktopFolder(dirPath, true);
        }
      } catch {
        showToast('无法打开系统文件夹选择对话框');
      }
      return;
    }

    if (supportsDirectoryPicker()) {
      try {
        const result = await pickLocalDirectoryWithHandles();
        if (result) {
          await importWebFolderEntries(result.rootName, result.entries, result.truncated);
        }
        return;
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
      }
    }

    folderInputRef.current?.click();
  }, [importDesktopFolder, importWebFolderEntries, showToast]);

  const handleWebFolderInputChange = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const allFiles = Array.from(e.target.files || []);
      e.target.value = '';
      if (allFiles.length === 0) return;

      const videoExtRe = /\.(mp4|mkv|webm|mov|m4v|flv|ts|m2ts|mts|ogv|ogg|avi)$/i;
      const firstRel = (allFiles[0] as File & {webkitRelativePath?: string}).webkitRelativePath || '';
      const rootName = firstRel.split('/')[0] || '导入文件夹';

      const entries: PickedDirectoryEntry[] = [];
      let truncated = false;
      for (const file of allFiles) {
        if (!videoExtRe.test(file.name)) continue;
        if (entries.length >= 1000) {
          truncated = true;
          break;
        }
        const rel = (file as File & {webkitRelativePath?: string}).webkitRelativePath || '';
        const parts = rel.split('/').filter(Boolean);
        // Drop root folder name (parts[0]) and filename (parts[last])
        const relativeDir = parts.length > 2 ? parts.slice(1, -1).join('/') : '';
        entries.push({file, relativeDir});
      }

      await importWebFolderEntries(rootName, entries, truncated);
    },
    [importWebFolderEntries]
  );

  const handleRefreshFolder = useCallback(
    async (folder: MediaFolder) => {
      if (!folder.localPath || !isTauriEnv()) return;
      await importDesktopFolder(folder.localPath, false, true);
    },
    [importDesktopFolder]
  );

  const handleRemoveFolder = useCallback(
    (folder: MediaFolder) => {
      // Collect folder and all nested subfolders
      const idsToRemove = new Set<string>([folder.id]);
      let changed = true;
      while (changed) {
        changed = false;
        for (const f of folders) {
          if (f.parentId && idsToRemove.has(f.parentId) && !idsToRemove.has(f.id)) {
            idsToRemove.add(f.id);
            changed = true;
          }
        }
      }

      const currentLibrary = libraryRef.current;
      const removedItems = currentLibrary.filter((i) => i.folderId && idsToRemove.has(i.folderId));
      for (const it of removedItems) {
        deleteFileHandle(it.id);
        const b = blobUrlsRef.current.get(it.id);
        if (b) {
          URL.revokeObjectURL(b);
          blobUrlsRef.current.delete(it.id);
        }
        localFilesRef.current.delete(it.id);
      }
      const nextLibrary = currentLibrary.filter((i) => !i.folderId || !idsToRemove.has(i.folderId));
      if (isTauriEnv()) {
        const stillUsed = new Set(
          nextLibrary.map((i) => i.localCoverPath).filter((p): p is string => Boolean(p))
        );
        for (const it of removedItems) {
          if (it.localCoverPath && !stillUsed.has(it.localCoverPath)) {
            deleteCoverFromDisk(it.localCoverPath);
          }
        }
      }

      setFolders((prev) => prev.filter((f) => !idsToRemove.has(f.id)));
      setLibrary(nextLibrary);
      if (removedItems.some((i) => i.id === activeId)) {
        setActiveId(nextLibrary[0]?.id || '');
      }

      showToast(`已从媒体库移除文件夹「${folder.name}」（未删除磁盘文件）`);
    },
    [activeId, folders, showToast]
  );

  const handlePlayFolder = useCallback(
    (folderVideos: VideoItem[]) => {
      if (folderVideos.length === 0) return;
      selectVideo(folderVideos[0], true);
    },
    [selectVideo]
  );

  // Add local filesystem paths in Tauri Windows EXE — ZERO COPY, persistent across restarts!
  const handleAddLocalPaths = useCallback(
    async (paths: string[], subtitle?: SubtitleTrack) => {
      const dirPaths: string[] = [];
      const filePaths: string[] = [];
      if (isTauriEnv()) {
        for (const p of paths) {
          if (await isLocalDirectory(p)) dirPaths.push(p);
          else filePaths.push(p);
        }
      } else {
        filePaths.push(...paths);
      }

      for (const dir of dirPaths) {
        await importDesktopFolder(dir, filePaths.length === 0);
      }

      const subPaths = filePaths.filter((p) => /\.(srt|vtt|ass|ssa)$/i.test(p));
      const videoPaths = filePaths.filter((p) => !/\.(srt|vtt|ass|ssa)$/i.test(p));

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
      // Extract covers in background for imported local paths
      for (const added of addedItems) {
        if (added.localPath && !added.poster) {
          convertLocalPathToUrl(added.localPath)
            .then((url) => scheduleCoverExtraction(added.id, url))
            .catch(() => {});
        }
      }
      const saved = progressMap[first.progressKey || first.id];
      showToast(
        addedItems.length === 1
          ? saved && saved.position >= 2
            ? `已打开：${first.title}（将从 ${formatTime(saved.position)} 续播）`
            : `已记录路径并打开：${first.title}`
          : `已加入 ${addedItems.length} 个本地视频（仅记录路径）`
      );
    },
    [handleUploadSubtitlePath, importDesktopFolder, progressMap, scheduleCoverExtraction, selectVideo, showToast]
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
      // Extract real thumbnail covers from imported local files (zero video bytes copied)
      for (const added of newItems) {
        if (added.src) {
          scheduleCoverExtraction(added.id, added.src);
        }
      }
      const saved = progressMap[first.progressKey || first.id];
      showToast(
        newItems.length === 1
          ? saved && saved.position >= 2
            ? `已打开：${first.title}（将从 ${formatTime(saved.position)} 续播）`
            : `已添加：${first.title}（不复制原文件）`
          : `已添加 ${newItems.length} 个视频（不复制原文件）`
      );
    },
    [handleUploadSubtitle, progressMap, refreshStorageUsage, scheduleCoverExtraction, selectVideo, showToast]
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

  // Add streaming URL (also supports persistent Bilibili references with auto re-parse)
  const handleAddStreamUrl = useCallback(
    (
      url: string,
      title: string,
      subtitle?: SubtitleTrack,
      poster?: string,
      duration?: number,
      meta?: {sourceUrl?: string; isBilibili?: boolean; remoteCoverUrl?: string}
    ) => {
      const isBiliDash = url.includes('://127.0.0.1:') && url.includes('/mpd/');
      const isBiliMp4 = url.includes('://127.0.0.1:') && url.includes('/stream/');
      const isBili = Boolean(meta?.isBilibili && meta.sourceUrl) || isBiliDash || isBiliMp4;
      const permanentUrl = meta?.sourceUrl?.trim();
      const format = isBiliDash ? 'DASH' : isBiliMp4 ? 'MP4' : detectVideoFormat(url);
      const key =
        meta?.isBilibili && permanentUrl ? `bili:${permanentUrl}` : `url:${url.trim()}`;
      const saved = progressMap[key];
      const existing = libraryRef.current.find((i) => i.id === key);
      const stableCover = meta?.remoteCoverUrl || (!isLocalhostProxyUrl(poster) ? poster : undefined);
      const item: VideoItem = {
        id: key,
        progressKey: key,
        title,
        subtitle: isBiliDash
          ? 'B站直连播放 · DASH 高清'
          : isBiliMp4
            ? 'B站直连播放 · 临时流'
            : isBili
              ? 'B站视频'
              : `网络串流 · ${format}`,
        src: url,
        sourceUrl: permanentUrl || existing?.sourceUrl,
        isBilibili: isBili || undefined,
        remoteCoverUrl: stableCover || existing?.remoteCoverUrl,
        localCoverPath: existing?.localCoverPath,
        poster: existing?.localCoverPath && existing.poster
          ? existing.poster
          : poster || stableCover || existing?.poster,
        format: format === 'UNKNOWN' ? 'MP4' : format,
        sourceKind: 'stream',
        duration: duration ?? existing?.duration ?? saved?.duration,
        codecHint: isBiliDash ? 'B站 · DASH' : isBiliMp4 ? 'B站 · MP4' : isBili ? 'B站' : format,
        subtitles: subtitle
          ? [subtitle, ...(existing?.subtitles || []).filter((s) => s.id !== subtitle.id)]
          : existing?.subtitles || [],
        tags: existing?.tags,
        note: existing?.note,
        folderId: existing?.folderId,
        addedAt: existing?.addedAt || Date.now(),
      };
      setLibrary((prev) => [item, ...prev.filter((i) => i.id !== key)]);
      if (isBili && isTauriEnv() && !existing?.localCoverPath && (poster || stableCover)) {
        cacheBilibiliCoverToDisk(
          key,
          poster && isLocalhostProxyUrl(poster) ? poster : undefined,
          stableCover
        ).then((savedCover) => {
          if (!savedCover) return;
          setLibrary((prev) =>
            prev.map((it) =>
              it.id === key
                ? {
                    ...it,
                    localCoverPath: savedCover.localCoverPath,
                    poster: savedCover.assetUrl,
                  }
                : it
            )
          );
        });
      }
      selectVideo(item, true);
      showToast(isBili ? `正在播放 B 站视频：${title}` : `已添加串流：${title}`);
    },
    [progressMap, selectVideo, showToast]
  );

  // Remove library item (supports deleting sample videos too; never deletes user's real file on disk!)
  const handleRemoveItem = useCallback(
    async (item: VideoItem) => {
      if (item.sourceKind === 'sample') {
        setDeletedSampleIds((prev) => (prev.includes(item.id) ? prev : [...prev, item.id]));
      }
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

      const nextLibrary = libraryRef.current.filter((i) => i.id !== item.id);
      if (
        isTauriEnv() &&
        item.localCoverPath &&
        !nextLibrary.some((i) => i.localCoverPath === item.localCoverPath)
      ) {
        deleteCoverFromDisk(item.localCoverPath);
      }
      setLibrary(nextLibrary);
      if (activeId === item.id) {
        setActiveId(nextLibrary[0]?.id || '');
      }
      showToast(
        item.sourceKind === 'sample'
          ? `已删除示例视频：${item.title}（可在媒体库恢复）`
          : `已从列表移除：${item.title}`
      );
    },
    [activeId, cachedIds, refreshStorageUsage, showToast]
  );

  const handleRestoreSamples = useCallback(() => {
    setDeletedSampleIds([]);
    const current = libraryRef.current;
    const existing = new Set(current.map((i) => i.id));
    const missing = SAMPLE_VIDEOS.filter((s) => !existing.has(s.id)).map((s) => ({
      ...s,
      progressKey: s.id,
    }));
    const merged = [...current, ...missing];
    setLibrary(merged);
    if (!activeId && merged.length > 0) {
      setActiveId(merged[0].id);
    }
    showToast('已恢复示例视频');
  }, [activeId, showToast]);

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
      const dt = e.dataTransfer;
      if (!dt || (!dt.files?.length && !dt.items?.length)) return;
      e.preventDefault();
      dragDepthRef.current = 0;
      setIsGlobalDragging(false);
      // Capture entries synchronously inside drop handler before traversing folders asynchronously
      const dropPromise = readDroppedItems(dt);
      dropPromise.then(async ({files, folders: droppedFolders}) => {
        for (const df of droppedFolders) {
          await importWebFolderEntries(df.rootName, df.entries, df.truncated);
        }
        if (files.length > 0) {
          await handleAddLocalFiles(files, false);
        }
      });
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
  }, [handleAddLocalFiles, handleAddLocalPaths, importWebFolderEntries]);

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
    setPrefs((prev) => {
      const next =
        prev.loopMode === 'none'
          ? 'all'
          : prev.loopMode === 'all'
            ? 'one'
            : prev.loopMode === 'one'
              ? 'pause'
              : 'none';
      return {...prev, loopMode: next};
    });
  };

  const navItems: {id: AppSection; label: string; icon: React.ReactNode}[] = [
    {id: 'cinema', label: '影院', icon: <Play className="w-4 h-4" />},
    {id: 'library', label: '媒体库', icon: <Film className="w-4 h-4" />},
    {id: 'records', label: '记录', icon: <Bookmark className="w-4 h-4" />},
    {id: 'formats', label: '格式支持', icon: <Info className="w-4 h-4" />},
  ];

  const isCinemaVisible = section === 'cinema';

  const isPaperTheme = prefs.theme === 'paper';
  const toggleTheme = useCallback(() => {
    setPrefs((prev) => ({
      ...prev,
      theme: prev.theme === 'paper' ? 'dark' : 'paper',
    }));
  }, []);

  // Quietly register a finished desktop download into the library without interrupting current playback.
  // If it matches an existing Bilibili card by sourceUrl, merge the local file directly into that card.
  const registerDownloadedVideoQuietly = useCallback(
    async (
      filePath: string,
      subtitle?: SubtitleTrack,
      sourceUrl?: string
    ): Promise<'merged' | 'added' | 'skipped'> => {
      const baseName = getBaseNameFromPath(filePath);
      if (/\.(m4a|mp3|flac|wav|ogg|aac)$/i.test(baseName)) return 'skipped';
      const format = detectVideoFormat(baseName);
      const resolvedFormat = format === 'UNKNOWN' ? 'MP4' : format;
      const sigKey = normalizePathKey(filePath);
      const sizeBytes = await getLocalFileSize(filePath);

      const normalizeSourceKey = (raw?: string) =>
        (raw || '').trim().split('#')[0].replace(/\/+$/, '').toLowerCase();
      const targetSourceKey = normalizeSourceKey(sourceUrl);
      const matchedBili = targetSourceKey
        ? libraryRef.current.find(
            (i) => i.isBilibili && normalizeSourceKey(i.sourceUrl) === targetSourceKey
          )
        : undefined;

      if (matchedBili) {
        // If this card is currently playing, save its exact timestamp so switching to local resumes seamlessly
        if (activeItemRef.current?.id === matchedBili.id && videoRef.current) {
          const curTime = videoRef.current.currentTime;
          const dur = videoRef.current.duration;
          if (Number.isFinite(curTime) && curTime > 0) {
            const pKey = matchedBili.progressKey || matchedBili.id;
            progressMapRef.current[pKey] = {
              position: curTime,
              duration:
                Number.isFinite(dur) && dur > 0
                  ? dur
                  : matchedBili.duration || progressMapRef.current[pKey]?.duration || 0,
              updatedAt: Date.now(),
            };
          }
        }
        setLibrary((prev) =>
          prev
            .filter((i) => i.id !== sigKey || i.id === matchedBili.id)
            .map((i) =>
              i.id === matchedBili.id
                ? {
                    ...i,
                    localPath: filePath,
                    fileName: baseName,
                    format: resolvedFormat,
                    codecHint: format,
                    sizeBytes: sizeBytes ?? i.sizeBytes,
                    src: '',
                    subtitle: 'B站 · 已下载本地',
                    needsRebind: false,
                    subtitles: subtitle
                      ? [subtitle, ...i.subtitles.filter((s) => s.id !== subtitle.id)]
                      : i.subtitles,
                  }
                : i
            )
        );
        if (!matchedBili.poster && !matchedBili.localCoverPath) {
          convertLocalPathToUrl(filePath)
            .then((url) => scheduleCoverExtraction(matchedBili.id, url))
            .catch(() => {});
        }
        return 'merged';
      }

      const savedPos = progressMapRef.current[sigKey];
      const item: VideoItem = {
        id: sigKey,
        progressKey: sigKey,
        title: getDisplayTitleFromName(baseName),
        subtitle: `本地路径 · ${format}`,
        src: '',
        localPath: filePath,
        fileName: baseName,
        format: resolvedFormat,
        sourceKind: 'local',
        sizeBytes,
        duration: savedPos?.duration,
        codecHint: format,
        subtitles: subtitle ? [subtitle] : [],
        addedAt: Date.now(),
        needsRebind: false,
      };
      setLibrary((prev) => {
        const exists = prev.find((i) => i.id === sigKey);
        if (exists) {
          return prev.map((i) =>
            i.id === sigKey
              ? {
                  ...i,
                  ...item,
                  poster: i.poster,
                  duration: i.duration || item.duration,
                  subtitles: subtitle
                    ? [subtitle, ...i.subtitles.filter((s) => s.id !== subtitle.id)]
                    : i.subtitles,
                }
              : i
          );
        }
        return [item, ...prev];
      });
      convertLocalPathToUrl(filePath)
        .then((url) => scheduleCoverExtraction(sigKey, url))
        .catch(() => {});
      return 'added';
    },
    [scheduleCoverExtraction]
  );

  // Always-mounted listener for Tampermonkey browser companion (127.0.0.1:47821)
  const externalAddBusyRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!isTauriEnv()) return;
    let unlisten: (() => void) | undefined;

    const isBiliUrl = (raw: string) =>
      /(^|\/\/|\.)bilibili\.com\//i.test(raw) ||
      /(^|\/\/|\.)b23\.tv\//i.test(raw) ||
      /^(BV[0-9A-Za-z]{10}|av\d+)$/i.test(raw.trim());

    listenExternalAdd(async ({url, title, autoPlay}) => {
      const cleaned = url.trim();
      if (!cleaned || externalAddBusyRef.current.has(cleaned)) return;
      externalAddBusyRef.current.add(cleaned);
      try {
        if (isBiliUrl(cleaned)) {
          showToast(autoPlay ? '正在从浏览器接收并播放 B 站视频…' : '正在从浏览器接收 B 站视频…');
          const toolPrefs = loadJson<{
            customYtDlp?: string;
            customFfmpeg?: string;
            cookiesSource?: string;
            cookiesFile?: string;
          }>(BILI_TOOLS_KEY, {});
          const cookiesBrowser =
            toolPrefs.cookiesSource === 'firefox' ||
            toolPrefs.cookiesSource === 'edge' ||
            toolPrefs.cookiesSource === 'chrome'
              ? toolPrefs.cookiesSource
              : undefined;
          const cookiesFile =
            toolPrefs.cookiesSource === 'cookies_file' && toolPrefs.cookiesFile?.trim()
              ? toolPrefs.cookiesFile.trim()
              : undefined;
          const info = await parseBilibiliVideo(
            cleaned,
            toolPrefs.customYtDlp,
            toolPrefs.customFfmpeg,
            cookiesBrowser,
            cookiesFile
          );
          const freshUrl = info.streamUrl || '';
          const permanentUrl = info.inputUrl || cleaned;
          const isDash = freshUrl.includes('/mpd/');
          const key = `bili:${permanentUrl}`;
          const existing = libraryRef.current.find((i) => i.id === key);
          const stableCover = info.rawCoverUrl || existing?.remoteCoverUrl;
          const resolvedTitle = info.title || title?.trim() || existing?.title || 'B 站视频';
          const item: VideoItem = {
            id: key,
            progressKey: key,
            title: resolvedTitle,
            subtitle: info.streamLabel
              ? `B站直连播放 · ${info.streamLabel}`
              : 'B站视频',
            src: freshUrl,
            sourceUrl: permanentUrl,
            isBilibili: true,
            remoteCoverUrl: stableCover,
            localCoverPath: existing?.localCoverPath,
            poster:
              existing?.localCoverPath && existing.poster
                ? existing.poster
                : info.coverUrl || stableCover || existing?.poster,
            format: isDash ? 'DASH' : 'MP4',
            sourceKind: 'stream',
            duration: info.duration ?? existing?.duration,
            codecHint: isDash ? 'B站 · DASH' : 'B站 · MP4',
            subtitles: existing?.subtitles || [],
            tags: existing?.tags,
            note: existing?.note,
            folderId: existing?.folderId,
            addedAt: existing?.addedAt || Date.now(),
          };
          setLibrary((prev) => [item, ...prev.filter((i) => i.id !== key)]);
          if (!existing?.localCoverPath && (info.coverUrl || stableCover)) {
            cacheBilibiliCoverToDisk(key, info.coverUrl, stableCover).then((savedCover) => {
              if (!savedCover) return;
              setLibrary((prev) =>
                prev.map((it) =>
                  it.id === key
                    ? {
                        ...it,
                        localCoverPath: savedCover.localCoverPath,
                        poster: savedCover.assetUrl,
                      }
                    : it
                )
              );
            });
          }
          if (autoPlay && freshUrl) {
            selectVideo(item, true);
            showToast(`正在播放来自浏览器的视频：${resolvedTitle}`);
          } else {
            showToast(`已添加到媒体库：${resolvedTitle}`);
          }
        } else {
          const format = detectVideoFormat(cleaned);
          const key = `url:${cleaned}`;
          const existing = libraryRef.current.find((i) => i.id === key);
          const resolvedTitle = title?.trim() || existing?.title || '网页视频';
          const item: VideoItem = {
            id: key,
            progressKey: key,
            title: resolvedTitle,
            subtitle: `网络串流 · ${format}`,
            src: cleaned,
            sourceUrl: cleaned,
            format: format === 'UNKNOWN' ? 'MP4' : format,
            sourceKind: 'stream',
            codecHint: format,
            subtitles: existing?.subtitles || [],
            tags: existing?.tags,
            note: existing?.note,
            folderId: existing?.folderId,
            addedAt: existing?.addedAt || Date.now(),
          };
          setLibrary((prev) => [item, ...prev.filter((i) => i.id !== key)]);
          if (autoPlay) {
            selectVideo(item, true);
            showToast(`正在播放来自浏览器的视频：${resolvedTitle}`);
          } else {
            showToast(`已添加到媒体库：${resolvedTitle}`);
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        showToast(`接收浏览器视频失败：${msg}`);
      } finally {
        externalAddBusyRef.current.delete(cleaned);
      }
    }).then((fn) => {
      unlisten = fn;
    });

    return () => {
      if (unlisten) unlisten();
    };
  }, [selectVideo, showToast]);

  // Always-mounted global listener so Bilibili downloads keep reporting even after closing the modal!
  const downloadMetaRef = useRef<Map<string, DownloadTask>>(new Map());
  useEffect(() => {
    if (!isTauriEnv()) return;
    let unlisten: (() => void) | undefined;
    listenBilibiliDownloadProgress((prog) => {
      const prevTask = downloadMetaRef.current.get(prog.taskId);
      setDownloadTasks((prev) => {
        const exists = prev.some((t) => t.taskId === prog.taskId);
        if (!exists && prevTask) {
          return [
            {
              ...prevTask,
              status: prog.status,
              percent: prog.status === 'done' ? 100 : prog.percent,
              speed: prog.speed,
              eta: prog.eta,
              filePath: prog.filePath ?? prevTask.filePath,
              message: prog.message ?? prevTask.message,
            },
            ...prev,
          ];
        }
        return prev.map((task) =>
          task.taskId === prog.taskId
            ? {
                ...task,
                status: prog.status,
                percent: prog.status === 'done' ? 100 : prog.percent,
                speed: prog.speed,
                eta: prog.eta,
                filePath: prog.filePath ?? task.filePath,
                message: prog.message ?? task.message,
              }
            : task
        );
      });
      if (prog.status === 'done') {
        if (prog.filePath && !prevTask?.isAudioOnly) {
          registerDownloadedVideoQuietly(
            prog.filePath,
            prevTask?.subtitle,
            prevTask?.inputUrl
          ).then((outcome) => {
            if (outcome === 'merged') {
              showToast(`下载完成：${prevTask?.title || '视频'}（已合并到原卡片）`);
            } else {
              showToast(`下载完成：${prevTask?.title || '视频'}（已加入媒体库）`);
            }
          });
        } else {
          showToast(`下载完成：${prevTask?.title || '文件'}`);
        }
      } else if (prog.status === 'error') {
        showToast(prog.message || '下载失败，请在右上角「下载」查看详情');
      }
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
    };
  }, [registerDownloadedVideoQuietly, showToast]);

  const handleStartBiliDownload = useCallback(
    async (params: {
      inputUrl: string;
      title: string;
      coverUrl?: string;
      formatId?: string;
      qualityLabel?: string;
      isAudioOnly?: boolean;
      outputDir?: string;
      customYtDlp?: string;
      customFfmpeg?: string;
      cookiesBrowser?: string;
      cookiesFile?: string;
      subtitle?: SubtitleTrack;
    }): Promise<string> => {
      const taskId = `bili-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const newTask: DownloadTask = {
        taskId,
        inputUrl: params.inputUrl,
        title: params.title,
        coverUrl: params.coverUrl,
        qualityLabel: params.qualityLabel,
        outputDir: params.outputDir,
        isAudioOnly: params.isAudioOnly,
        status: 'starting',
        percent: 0,
        message: '正在准备下载…',
        createdAt: Date.now(),
        subtitle: params.subtitle,
      };
      // Populate synchronous metadata map BEFORE invoking Rust so fast progress events never miss title/flags
      downloadMetaRef.current.set(taskId, newTask);
      setDownloadTasks((prev) => [newTask, ...prev]);
      try {
        await startBilibiliDownload({
          taskId,
          input: params.inputUrl,
          formatId: params.formatId,
          outputDir: params.outputDir,
          customYtDlp: params.customYtDlp,
          customFfmpeg: params.customFfmpeg,
          cookiesBrowser: params.cookiesBrowser,
          cookiesFile: params.cookiesFile,
        });
        return taskId;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setDownloadTasks((prev) =>
          prev.map((t) => (t.taskId === taskId ? {...t, status: 'error', message: msg} : t))
        );
        throw err;
      }
    },
    []
  );

  const handlePlayDownloadedTask = useCallback(
    async (task: DownloadTask) => {
      if (!task.filePath) return;
      setDownloadsOpen(false);
      const targetNorm = normalizePathKey(task.filePath);
      const existing = libraryRef.current.find(
        (i) => i.id === targetNorm || (i.localPath && normalizePathKey(i.localPath) === targetNorm)
      );
      if (existing) {
        selectVideo(existing, true);
        return;
      }
      await handleAddLocalPaths([task.filePath], task.subtitle);
    },
    [handleAddLocalPaths, selectVideo]
  );

  const handleOpenDownloadFolder = useCallback(
    (task: DownloadTask) => {
      const dir =
        task.outputDir ||
        (task.filePath ? task.filePath.replace(/[/\\][^/\\]+$/, '') : '');
      if (!dir) return;
      openLocalFolder(dir).catch(() => showToast('无法打开下载目录'));
    },
    [showToast]
  );

  const handleRemoveDownloadTask = useCallback((taskId: string) => {
    downloadMetaRef.current.delete(taskId);
    setDownloadTasks((prev) => prev.filter((t) => t.taskId !== taskId));
  }, []);

  const handleClearFinishedDownloads = useCallback(() => {
    setDownloadTasks((prev) => {
      const remaining = prev.filter(
        (t) => t.status === 'starting' || t.status === 'downloading' || t.status === 'merging'
      );
      const keepIds = new Set(remaining.map((t) => t.taskId));
      for (const id of Array.from(downloadMetaRef.current.keys())) {
        if (!keepIds.has(id)) downloadMetaRef.current.delete(id);
      }
      return remaining;
    });
  }, []);

  const activeDownloadCount = useMemo(
    () =>
      downloadTasks.filter(
        (t) => t.status === 'starting' || t.status === 'downloading' || t.status === 'merging'
      ).length,
    [downloadTasks]
  );

  const handleDownloadVideo = useCallback(
    async (item: VideoItem) => {
      if (item.isBilibili && item.sourceUrl) {
        if (!isTauriEnv()) {
          showToast('B 站视频下载需在 Windows 桌面版中使用');
          return;
        }
        const activeTask = downloadTasks.find(
          (t) =>
            t.inputUrl === item.sourceUrl &&
            !t.isAudioOnly &&
            (t.status === 'starting' || t.status === 'downloading' || t.status === 'merging')
        );
        if (activeTask) {
          setDownloadsOpen(true);
          return;
        }
        const toolPrefs = loadJson<{
          customYtDlp?: string;
          customFfmpeg?: string;
          downloadDir?: string;
          cookiesSource?: string;
          cookiesFile?: string;
        }>(BILI_TOOLS_KEY, {});
        const cookiesBrowser =
          toolPrefs.cookiesSource === 'firefox' ||
          toolPrefs.cookiesSource === 'edge' ||
          toolPrefs.cookiesSource === 'chrome'
            ? toolPrefs.cookiesSource
            : undefined;
        const cookiesFile =
          toolPrefs.cookiesSource === 'cookies_file' && toolPrefs.cookiesFile?.trim()
            ? toolPrefs.cookiesFile.trim()
            : undefined;
        try {
          await handleStartBiliDownload({
            inputUrl: item.sourceUrl,
            title: item.title,
            coverUrl: item.poster || item.remoteCoverUrl,
            qualityLabel: '最佳画质（自动合并 MP4）',
            outputDir: toolPrefs.downloadDir,
            customYtDlp: toolPrefs.customYtDlp,
            customFfmpeg: toolPrefs.customFfmpeg,
            cookiesBrowser,
            cookiesFile,
            subtitle: item.subtitles[0],
          });
          showToast(`已加入后台下载：${item.title}（右上角「下载」查看）`);
        } catch (err) {
          showToast(err instanceof Error ? err.message : '启动下载失败');
        }
        return;
      }

      showToast('仅支持解析网址导入的视频下载');
    },
    [downloadTasks, handleStartBiliDownload, showToast]
  );

  const activeItemDownloadTask = useMemo(() => {
    if (!activeItem?.sourceUrl) return null;
    return (
      downloadTasks.find(
        (t) =>
          t.inputUrl === activeItem.sourceUrl &&
          !t.isAudioOnly &&
          (t.status === 'starting' || t.status === 'downloading' || t.status === 'merging')
      ) || null
    );
  }, [activeItem?.sourceUrl, downloadTasks]);

  const activeItemCanDownload = useMemo(() => {
    return Boolean(activeItem?.isBilibili && activeItem.sourceUrl);
  }, [activeItem]);

  const handleSelectPlaylistVideo = useCallback(
    (item: VideoItem) => selectVideo(item, true),
    [selectVideo]
  );

  const handleOpenAddModal = useCallback(() => {
    setAddModalOpen(true);
  }, []);

  const currentSecond = Math.floor(currentTime);

  return (
    <div className="theme-shell min-h-screen bg-[#0A0B0D] text-[#F1F2F4] flex flex-col">
      {/* Top Bar Contract: [Brand wordmark, one line] — [5 nav links] — [theme switch + 1 primary action] */}
      <header className="sticky top-0 z-30 h-14 border-b border-white/8 bg-[#0A0B0D]/90 backdrop-blur-md">
        <div
          className={`mx-auto flex h-full items-center justify-between gap-6 px-4 sm:px-6 lg:px-8 ${
            isCinemaVisible ? 'max-w-none' : 'max-w-[1480px]'
          }`}
        >
          <button
            type="button"
            onClick={() => setSection('cinema')}
            className="font-brand text-[21px] font-semibold text-[#F1F2F4] whitespace-nowrap shrink-0 cursor-pointer"
          >
            映月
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

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={toggleTheme}
              aria-label={isPaperTheme ? '切换为暗夜黑主题' : '切换为暖纸白主题'}
              title={isPaperTheme ? '切换为暗夜黑' : '切换为暖纸白'}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] px-2.5 text-xs font-medium text-[#D1D5DB] hover:bg-white/8 hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {isPaperTheme ? (
                <>
                  <Moon className="w-3.5 h-3.5 text-[#E5A93C]" aria-hidden="true" />
                  <span className="hidden sm:inline">暗夜黑</span>
                </>
              ) : (
                <>
                  <Sun className="w-3.5 h-3.5 text-[#E5A93C]" aria-hidden="true" />
                  <span className="hidden sm:inline">暖纸白</span>
                </>
              )}
            </button>

            <button
              type="button"
              data-downloads-trigger="true"
              onClick={() => setDownloadsOpen((prev) => !prev)}
              aria-label="下载任务"
              title="查看下载进度"
              className={`relative inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                downloadsOpen || activeDownloadCount > 0
                  ? 'border-[#E5A93C]/50 bg-[#E5A93C]/10 text-[#E5A93C]'
                  : 'border-white/10 bg-white/[0.03] text-[#D1D5DB] hover:bg-white/8 hover:text-white'
              }`}
            >
              {activeDownloadCount > 0 ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[#E5A93C]" aria-hidden="true" />
              ) : (
                <Download className="w-3.5 h-3.5 text-[#E5A93C]" aria-hidden="true" />
              )}
              <span className="hidden sm:inline">下载</span>
              {activeDownloadCount > 0 && (
                <span className="font-mono-num text-[11px] font-semibold">
                  {activeDownloadCount}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setAddModalOpen(true)}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#E5A93C] px-3.5 text-xs font-semibold text-[#0A0B0D] hover:bg-[#F0B951] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              <span>导入视频</span>
            </button>
          </div>
        </div>
      </header>

      <DownloadsPopover
        open={downloadsOpen}
        tasks={downloadTasks}
        onClose={() => setDownloadsOpen(false)}
        onPlayTask={handlePlayDownloadedTask}
        onOpenFolder={handleOpenDownloadFolder}
        onRemoveTask={handleRemoveDownloadTask}
        onClearFinished={handleClearFinishedDownloads}
      />

      {/* Main Content */}
      <main
        className={`mx-auto w-full flex-1 px-4 pt-5 pb-24 sm:px-6 lg:px-8 md:pb-10 ${
          isCinemaVisible ? 'max-w-none' : 'max-w-[1480px]'
        }`}
      >
        {/* Persistent Cinema View (Player + collapsible Right-Side Playlist) */}
        <div className={isCinemaVisible ? 'block' : 'hidden'}>
          <div
            className={`grid grid-cols-1 gap-5 items-start ${
              prefs.playlistOpen
                ? 'lg:grid-cols-[minmax(0,1fr)_336px] 2xl:grid-cols-[minmax(0,1fr)_360px]'
                : 'lg:grid-cols-1'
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
                onDropFiles={handleDirectDropFiles}
                onRetry={() => {
                  clearError();
                  if (activeItem?.isBilibili && activeItem.sourceUrl) {
                    setLibrary((prev) =>
                      prev.map((it) => (it.id === activeItem.id ? {...it, src: ''} : it))
                    );
                  }
                  setReloadSeed((n) => n + 1);
                }}
                onOpenAddModal={() => setAddModalOpen(true)}
                onRequestRebind={handleRequestRebind}
                playlistOpen={prefs.playlistOpen}
                onTogglePlaylist={handleTogglePlaylist}
                savedResumeTime={activeSavedProgress?.position ?? 0}
                markers={activeMarkers}
                pendingRangeStart={pendingRangeStart}
                activeLoopRange={activeLoopRange}
                onAddPointMarker={handleAddPointMarkerQuick}
                onClearLoopRange={handleClearLoopRange}
                audioHeatmap={activeHeatmap}
                heatmapMode={prefs.heatmapMode ?? 'heatmap'}
                onChangeHeatmapMode={(mode) => setPrefs((prev) => ({...prev, heatmapMode: mode}))}
                shortcutsEnabled={
                  isCinemaVisible &&
                  !subtitlePanelOpen &&
                  !castModalOpen &&
                  !addModalOpen &&
                  !extractModalOpen &&
                  !metaModalItem &&
                  !downloadsOpen
                }
              />

              {/* Clean Now-Playing Metadata & Quiet Utility Strip */}
              {activeItem && (
                <div className="mt-4 flex flex-col gap-3.5 border-b border-white/8 pb-5">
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
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleAddPointMarker()}
                      title="快捷键 B"
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] px-3 text-xs font-medium text-[#E5E7EB] hover:bg-white/8 hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Flag className="w-3.5 h-3.5 text-[#E5A93C]" aria-hidden="true" />
                      <span>记时间点</span>
                    </button>

                    <div className="inline-flex items-center">
                      <button
                        type="button"
                        onClick={() => handleToggleRangeMarker()}
                        className={`inline-flex h-9 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                          pendingRangeStart !== null
                            ? 'border-[#E5A93C]/60 bg-[#E5A93C]/12 text-[#E5A93C] rounded-r-none border-r-0'
                            : 'border-white/10 bg-white/[0.03] text-[#E5E7EB] hover:bg-white/8 hover:text-white'
                        }`}
                      >
                        <Bookmark className="w-3.5 h-3.5" aria-hidden="true" />
                        <span className={pendingRangeStart !== null ? 'font-mono-num' : ''}>
                          {pendingRangeStart !== null
                            ? `设终点 (${formatTime(pendingRangeStart)}→)`
                            : '记时间段'}
                        </span>
                      </button>
                      {pendingRangeStart !== null && (
                        <button
                          type="button"
                          onClick={() => setPendingRangeStart(null)}
                          aria-label="取消起点"
                          title="取消起点"
                          className="inline-flex h-9 w-8 items-center justify-center rounded-r-lg border border-[#E5A93C]/60 bg-[#E5A93C]/12 text-[#E5A93C] hover:bg-[#E5A93C]/25 cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>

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

                    <button
                      type="button"
                      onClick={() => {
                        setExtractTargetItem(activeItem);
                        setExtractInitialRange(null);
                        setExtractModalOpen(true);
                      }}
                      title="提取视频中的音频轨"
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] px-3 text-xs font-medium text-[#E5E7EB] hover:bg-white/8 hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <AudioLines className="w-3.5 h-3.5 text-[#E5A93C]" aria-hidden="true" />
                      <span>提取音频</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setMetaModalItem(activeItem)}
                      title="编辑视频标签与备注"
                      className={`inline-flex h-9 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        (activeItem.tags && activeItem.tags.length > 0) || activeItem.note
                          ? 'border-[#E5A93C]/45 bg-[#E5A93C]/10 text-[#E5A93C]'
                          : 'border-white/10 bg-white/[0.03] text-[#E5E7EB] hover:bg-white/8 hover:text-white'
                      }`}
                    >
                      <Tag className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>
                        {activeItem.tags && activeItem.tags.length > 0
                          ? `标签 (${activeItem.tags.length})`
                          : '标签/备注'}
                      </span>
                    </button>

                    {activeItemCanDownload && (
                      <button
                        type="button"
                        onClick={() => handleDownloadVideo(activeItem)}
                        title={
                          activeItemDownloadTask
                            ? '点击查看下载进度'
                            : activeItem.localPath
                              ? '已下载到本地（优先播放本地），点击可重新下载'
                              : '下载此解析视频到本地'
                        }
                        className={`inline-flex h-9 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                          activeItemDownloadTask
                            ? 'border-[#E5A93C]/50 bg-[#E5A93C]/12 text-[#E5A93C]'
                            : activeItem.localPath
                              ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-400 hover:bg-emerald-500/18'
                              : 'border-white/10 bg-white/[0.03] text-[#E5E7EB] hover:bg-white/8 hover:text-white'
                        }`}
                      >
                        {activeItemDownloadTask ? (
                          <>
                            <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                            <span className="font-mono-num">
                              下载中 {Math.round(activeItemDownloadTask.percent || 0)}%
                            </span>
                          </>
                        ) : activeItem.localPath ? (
                          <>
                            <Check className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>已下载</span>
                          </>
                        ) : (
                          <>
                            <Download className="w-3.5 h-3.5 text-[#E5A93C]" aria-hidden="true" />
                            <span>下载视频</span>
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
                      title="切换播放模式（顺序播放 / 列表循环 / 单曲循环 / 播完暂停）"
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] px-3 text-xs font-medium text-[#D1D5DB] hover:bg-white/8 hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      {prefs.loopMode === 'one' ? (
                        <Repeat1 className="w-3.5 h-3.5 text-[#E5A93C]" />
                      ) : prefs.loopMode === 'pause' ? (
                        <Pause className="w-3.5 h-3.5 text-[#E5A93C]" />
                      ) : (
                        <Repeat className={`w-3.5 h-3.5 ${prefs.loopMode === 'all' ? 'text-[#E5A93C]' : ''}`} />
                      )}
                      <span>
                        {prefs.loopMode === 'one'
                          ? '单曲循环'
                          : prefs.loopMode === 'all'
                            ? '列表循环'
                            : prefs.loopMode === 'pause'
                              ? '播完暂停'
                              : '顺序播放'}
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

            {/* Right-Side Collapsible Playlist & Markers Sidebar */}
            {prefs.playlistOpen && (
              <PlaylistSidebar
                items={library}
                activeId={activeId}
                progressMap={progressMap}
                markers={activeMarkers}
                currentTime={currentSecond}
                pendingRangeStart={pendingRangeStart}
                deletedSampleCount={deletedSampleIds.length}
                onRestoreSamples={handleRestoreSamples}
                onSelectVideo={handleSelectPlaylistVideo}
                onRemoveItem={handleRemoveItem}
                onOpenAddModal={handleOpenAddModal}
                onCollapse={handleTogglePlaylist}
                onDropFiles={handleDirectDropFiles}
                onAddPointMarker={handleAddPointMarker}
                onToggleRangeMarker={handleToggleRangeMarker}
                onCancelPendingRange={handleCancelPendingRange}
                onJumpToMarker={handleJumpToMarker}
                onUpdateMarker={handleUpdateMarker}
                onDeleteMarker={handleDeleteMarker}
                onOpenRecordsView={handleOpenRecordsView}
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
                  导入本地视频或文件夹时仅记录地址、封面与播放进度，不复制原文件；文件夹内视频将保持收纳。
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
              folders={folders}
              activeId={activeId}
              positions={positions}
              progressUpdatedMap={progressUpdatedMap}
              downloadTasks={downloadTasks}
              cardWidth={prefs.libraryCardWidth ?? 280}
              onChangeCardWidth={handleChangeCardWidth}
              sortMode={prefs.librarySort ?? 'addedDesc'}
              onChangeSortMode={handleChangeSortMode}
              deletedSampleCount={deletedSampleIds.length}
              onRestoreSamples={handleRestoreSamples}
              onSelectVideo={(item) => selectVideo(item, true)}
              onPlayFolder={handlePlayFolder}
              onDownloadVideo={handleDownloadVideo}
              onEditMeta={setMetaModalItem}
              onRemoveItem={handleRemoveItem}
              onAddFolder={handleAddFolder}
              onRefreshFolder={handleRefreshFolder}
              onRemoveFolder={handleRemoveFolder}
              onOpenAddModal={() => setAddModalOpen(true)}
            />
          </div>
        )}

        {/* Dedicated Records / Markers View */}
        {section === 'records' && (
          <MarkersView
            markers={markers}
            activeVideoKey={activeVideoKey}
            activeVideoTitle={activeItem?.title ?? null}
            library={library}
            onJumpToMarker={handleJumpToMarker}
            onUpdateMarker={handleUpdateMarker}
            onDeleteMarker={handleDeleteMarker}
            onClearMarkers={handleClearMarkers}
            onQuickAddPoint={() => handleAddPointMarker()}
            onExtractRangeAudio={(marker) => {
              const target = library.find(
                (i) => (i.progressKey || i.id) === marker.videoKey || i.id === marker.videoKey
              );
              if (!target || marker.endTime === undefined) return;
              setExtractTargetItem(target);
              setExtractInitialRange({start: marker.startTime, end: marker.endTime, label: marker.label});
              setExtractModalOpen(true);
            }}
            onNotify={showToast}
          />
        )}

        {/* Dedicated Format Support View */}
        {section === 'formats' && <FormatSupportView />}
      </main>

      {/* Quiet footer */}
      <footer className="hidden md:block border-t border-white/6 py-5">
        <div
          className={`mx-auto flex items-center justify-between gap-4 px-8 text-xs text-[#6B7280] ${
            isCinemaVisible ? 'max-w-none' : 'max-w-[1480px]'
          }`}
        >
          <span>映月 · 纯净无广告本地与串流视频播放器</span>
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
              {(activeItem.poster || activeItem.remoteCoverUrl) && (
                <img
                  src={activeItem.poster || activeItem.remoteCoverUrl}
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
            <p className="mt-4 text-lg font-semibold text-[#F1F2F4]">松开即可导入播放或收纳</p>
            <p className="mt-1.5 text-sm text-[#9CA3AF]">
              支持视频、整个文件夹（自动保持目录结构）与字幕文件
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
        onAddFolder={handleAddFolder}
        downloadTasks={downloadTasks}
        onStartBiliDownload={handleStartBiliDownload}
        onOpenDownloads={() => setDownloadsOpen(true)}
        onNotify={showToast}
      />

      {/* Hidden fallback directory picker for browsers without showDirectoryPicker */}
      <input
        ref={folderInputRef}
        type="file"
        multiple
        onChange={handleWebFolderInputChange}
        className="hidden"
        {...({webkitdirectory: '', directory: ''} as React.InputHTMLAttributes<HTMLInputElement>)}
      />

      <ExtractAudioModal
        open={extractModalOpen}
        item={extractTargetItem}
        resolvedSrc={extractTargetItem?.id === activeItem?.id ? resolvedSrc : extractTargetItem?.src || null}
        localFile={extractTargetItem ? localFilesRef.current.get(extractTargetItem.id) || null : null}
        duration={
          extractTargetItem?.id === activeItem?.id && duration > 0
            ? duration
            : extractTargetItem?.duration || 0
        }
        initialRange={extractInitialRange}
        onClose={() => setExtractModalOpen(false)}
        onNotify={showToast}
      />

      <VideoMetaModal
        open={Boolean(metaModalItem)}
        item={metaModalItem}
        allTags={allLibraryTags}
        onClose={() => setMetaModalItem(null)}
        onSave={handleSaveVideoMeta}
      />
    </div>
  );
}
