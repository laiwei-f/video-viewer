import React, {useEffect, useMemo, useState} from 'react';
import {
  ArrowLeft,
  ArrowUpDown,
  Check,
  ChevronRight,
  Download,
  Film,
  Folder,
  FolderPlus,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  StickyNote,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import type {
  DownloadTask,
  LibrarySortMode,
  MediaFolder,
  VideoItem,
} from '../types/media';
import {formatBytes, formatTime} from '../utils/format';

type FilterMode = 'all' | 'local' | 'stream';

interface MediaLibraryProps {
  items: VideoItem[];
  folders?: MediaFolder[];
  activeId: string | null;
  positions: Record<string, number>;
  progressUpdatedMap?: Record<string, number>;
  downloadTasks?: DownloadTask[];
  cardWidth?: number;
  sortMode?: LibrarySortMode;
  onChangeCardWidth?: (width: number) => void;
  onChangeSortMode?: (mode: LibrarySortMode) => void;
  deletedSampleCount?: number;
  onRestoreSamples?: () => void;
  onSelectVideo: (item: VideoItem) => void;
  onPlayFolder?: (items: VideoItem[]) => void;
  onDownloadVideo?: (item: VideoItem) => void;
  onEditMeta?: (item: VideoItem) => void;
  onRemoveItem: (item: VideoItem) => void;
  onAddFolder?: () => void;
  onRefreshFolder?: (folder: MediaFolder) => void;
  onRemoveFolder?: (folder: MediaFolder) => void;
  onOpenAddModal: () => void;
  compact?: boolean;
}

const FILTER_TABS: {value: FilterMode; label: string}[] = [
  {value: 'all', label: '全部影片'},
  {value: 'local', label: '本地导入'},
  {value: 'stream', label: '网络串流'},
];

const SIZE_PRESETS: {label: string; width: number}[] = [
  {label: '小', width: 200},
  {label: '中', width: 280},
  {label: '大', width: 380},
];

const SORT_OPTIONS: {value: LibrarySortMode; label: string}[] = [
  {value: 'addedDesc', label: '最近添加'},
  {value: 'addedAsc', label: '最早添加'},
  {value: 'titleAsc', label: '标题 A–Z'},
  {value: 'titleDesc', label: '标题 Z–A'},
  {value: 'durationDesc', label: '时长由长到短'},
  {value: 'durationAsc', label: '时长由短到长'},
  {value: 'sizeDesc', label: '体积由大到小'},
  {value: 'progressDesc', label: '最近观看'},
];

const ROOT_KEY = '__root__';

function isDownloadableItem(item: VideoItem): boolean {
  return Boolean(item.isBilibili && item.sourceUrl);
}

export const MediaLibrary: React.FC<MediaLibraryProps> = ({
  items,
  folders = [],
  activeId,
  positions,
  progressUpdatedMap = {},
  downloadTasks = [],
  cardWidth = 280,
  sortMode = 'addedDesc',
  onChangeCardWidth,
  onChangeSortMode,
  deletedSampleCount = 0,
  onRestoreSamples,
  onSelectVideo,
  onPlayFolder,
  onDownloadVideo,
  onEditMeta,
  onRemoveItem,
  onAddFolder,
  onRefreshFolder,
  onRemoveFolder,
  onOpenAddModal,
  compact = false,
}) => {
  const [filter, setFilter] = useState<FilterMode>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [tagMatchMode, setTagMatchMode] = useState<'and' | 'or'>('and');
  const [brokenPosters, setBrokenPosters] = useState<Record<string, boolean>>({});
  const [currentFolderId, setCurrentFolderId] = useState<string | null>(null);

  const folderById = useMemo(() => {
    const map = new Map<string, MediaFolder>();
    for (const f of folders) map.set(f.id, f);
    return map;
  }, [folders]);

  // Reset back to root if the currently open folder is removed
  useEffect(() => {
    if (currentFolderId && !folderById.has(currentFolderId)) {
      setCurrentFolderId(null);
    }
  }, [currentFolderId, folderById]);

  // Collect all unique tags across the library with video counts
  const tagCounts = useMemo(() => {
    const map = new Map<string, {label: string; count: number}>();
    for (const item of items) {
      if (!item.tags || item.tags.length === 0) continue;
      const seenInItem = new Set<string>();
      for (const raw of item.tags) {
        const tag = raw.trim();
        if (!tag) continue;
        const key = tag.toLowerCase();
        if (seenInItem.has(key)) continue;
        seenInItem.add(key);
        const existing = map.get(key);
        if (existing) existing.count += 1;
        else map.set(key, {label: tag, count: 1});
      }
    }
    return Array.from(map.values()).sort(
      (a, b) => b.count - a.count || a.label.localeCompare(b.label, 'zh-CN')
    );
  }, [items]);

  // Drop selected tags that no longer exist on any video
  useEffect(() => {
    if (selectedTags.length === 0) return;
    const validKeys = new Set(tagCounts.map((t) => t.label.toLowerCase()));
    setSelectedTags((prev) => {
      const next = prev.filter((t) => validKeys.has(t.toLowerCase()));
      return next.length === prev.length ? prev : next;
    });
  }, [tagCounts, selectedTags.length]);

  const toggleTagFilter = (tag: string) => {
    const lower = tag.toLowerCase();
    setSelectedTags((prev) =>
      prev.some((t) => t.toLowerCase() === lower)
        ? prev.filter((t) => t.toLowerCase() !== lower)
        : [...prev, tag]
    );
  };

  const activeDownloadByUrl = useMemo(() => {
    const map = new Map<string, DownloadTask>();
    for (const task of downloadTasks) {
      if (
        task.status === 'starting' ||
        task.status === 'downloading' ||
        task.status === 'merging'
      ) {
        map.set(task.inputUrl, task);
      }
    }
    return map;
  }, [downloadTasks]);

  const childFoldersByParent = useMemo(() => {
    const map = new Map<string, MediaFolder[]>();
    for (const f of folders) {
      const parentKey = f.parentId && folderById.has(f.parentId) ? f.parentId : ROOT_KEY;
      const list = map.get(parentKey);
      if (list) list.push(f);
      else map.set(parentKey, [f]);
    }
    return map;
  }, [folders, folderById]);

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const hasActiveFilter = normalizedQuery.length > 0 || selectedTags.length > 0;

  const filteredItems = useMemo(() => {
    const selectedLowers = selectedTags.map((t) => t.toLowerCase());
    return items.filter((item) => {
      if (filter === 'local' && item.sourceKind !== 'local') return false;
      if (filter === 'stream' && item.sourceKind !== 'stream') return false;

      if (selectedLowers.length > 0) {
        const itemTagsLower = new Set((item.tags || []).map((t) => t.trim().toLowerCase()));
        const matchesTags =
          tagMatchMode === 'and'
            ? selectedLowers.every((t) => itemTagsLower.has(t))
            : selectedLowers.some((t) => itemTagsLower.has(t));
        if (!matchesTags) return false;
      }

      if (normalizedQuery) {
        const haystack = [
          item.title,
          item.note || '',
          item.fileName || '',
          item.format,
          item.subtitle || '',
          ...(item.tags || []),
        ]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(normalizedQuery)) return false;
      }

      return true;
    });
  }, [items, filter, selectedTags, tagMatchMode, normalizedQuery]);

  const sortVideos = useMemo(() => {
    const compare = (a: VideoItem, b: VideoItem) => {
      switch (sortMode) {
        case 'addedAsc':
          return a.addedAt - b.addedAt;
        case 'titleAsc':
          return a.title.localeCompare(b.title, 'zh-CN', {numeric: true});
        case 'titleDesc':
          return b.title.localeCompare(a.title, 'zh-CN', {numeric: true});
        case 'durationDesc':
          return (b.duration || 0) - (a.duration || 0) || b.addedAt - a.addedAt;
        case 'durationAsc':
          return (a.duration || Number.MAX_SAFE_INTEGER) - (b.duration || Number.MAX_SAFE_INTEGER) || b.addedAt - a.addedAt;
        case 'sizeDesc':
          return (b.sizeBytes || 0) - (a.sizeBytes || 0) || b.addedAt - a.addedAt;
        case 'progressDesc': {
          const ua = progressUpdatedMap[a.progressKey || a.id] || 0;
          const ub = progressUpdatedMap[b.progressKey || b.id] || 0;
          return ub - ua || b.addedAt - a.addedAt;
        }
        case 'addedDesc':
        default:
          return b.addedAt - a.addedAt;
      }
    };
    return compare;
  }, [sortMode, progressUpdatedMap]);

  const videosByFolder = useMemo(() => {
    const map = new Map<string, VideoItem[]>();
    for (const item of filteredItems) {
      const key = item.folderId && folderById.has(item.folderId) ? item.folderId : ROOT_KEY;
      const list = map.get(key);
      if (list) list.push(item);
      else map.set(key, [item]);
    }
    return map;
  }, [filteredItems, folderById]);

  const folderStats = useMemo(() => {
    const stats = new Map<
      string,
      {
        totalVideos: number;
        subfolderCount: number;
        allVideos: VideoItem[];
        previewPosters: string[];
        hasActive: boolean;
      }
    >();

    const compute = (folderId: string) => {
      const cached = stats.get(folderId);
      if (cached) return cached;

      const directVideos = videosByFolder.get(folderId) || [];
      const directSubs = childFoldersByParent.get(folderId) || [];
      const allVideos: VideoItem[] = [...directVideos];
      let subfolderCount = directSubs.length;

      for (const sub of directSubs) {
        const subStat = compute(sub.id);
        allVideos.push(...subStat.allVideos);
        subfolderCount += subStat.subfolderCount;
      }

      const previewPosters: string[] = [];
      let hasActive = false;
      for (const v of allVideos) {
        if (v.id === activeId) hasActive = true;
        const posterUrl = v.poster || v.remoteCoverUrl;
        if (posterUrl && !brokenPosters[`${v.id}:${posterUrl}`] && previewPosters.length < 4) {
          previewPosters.push(posterUrl);
        }
      }

      const result = {
        totalVideos: allVideos.length,
        subfolderCount,
        allVideos,
        previewPosters,
        hasActive,
      };
      stats.set(folderId, result);
      return result;
    };

    for (const f of folders) compute(f.id);
    return stats;
  }, [folders, videosByFolder, childFoldersByParent, activeId, brokenPosters]);

  const breadcrumbs = useMemo(() => {
    const trail: MediaFolder[] = [];
    let cursorId = currentFolderId;
    const seen = new Set<string>();
    while (cursorId && !seen.has(cursorId)) {
      seen.add(cursorId);
      const folder = folderById.get(cursorId);
      if (!folder) break;
      trail.unshift(folder);
      cursorId = folder.parentId || null;
    }
    return trail;
  }, [currentFolderId, folderById]);

  const currentFolder = currentFolderId ? folderById.get(currentFolderId) || null : null;
  const activeKey = currentFolder ? currentFolder.id : ROOT_KEY;

  const visibleFolders = useMemo(() => {
    const list = [...(childFoldersByParent.get(activeKey) || [])];
    const filteredList =
      filter === 'all' && !hasActiveFilter
        ? list
        : list.filter((f) => {
            const matchesVideos = (folderStats.get(f.id)?.totalVideos || 0) > 0;
            if (matchesVideos) return true;
            if (selectedTags.length === 0 && normalizedQuery && f.name.toLowerCase().includes(normalizedQuery)) {
              return filter === 'all';
            }
            return false;
          });
    return filteredList.sort((a, b) => {
      if (sortMode === 'titleAsc') return a.name.localeCompare(b.name, 'zh-CN', {numeric: true});
      if (sortMode === 'titleDesc') return b.name.localeCompare(a.name, 'zh-CN', {numeric: true});
      if (sortMode === 'addedAsc') return a.addedAt - b.addedAt;
      return b.addedAt - a.addedAt;
    });
  }, [childFoldersByParent, activeKey, filter, hasActiveFilter, folderStats, selectedTags.length, normalizedQuery, sortMode]);

  const visibleVideos = useMemo(() => {
    return [...(videosByFolder.get(activeKey) || [])].sort(sortVideos);
  }, [videosByFolder, activeKey, sortVideos]);

  const currentFolderAllVideos = useMemo(() => {
    if (!currentFolder) return [];
    return [...(folderStats.get(currentFolder.id)?.allVideos || [])].sort(sortVideos);
  }, [currentFolder, folderStats, sortVideos]);

  const clampedWidth = Math.max(180, Math.min(480, Math.round(cardWidth)));
  const isEmpty = visibleFolders.length === 0 && visibleVideos.length === 0;

  return (
    <section className="w-full">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div className="flex items-center gap-1 rounded-xl bg-[#121418] p-1 border border-white/6">
          {FILTER_TABS.map((tab) => (
            <button
              key={tab.value}
              type="button"
              onClick={() => setFilter(tab.value)}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                filter === tab.value
                  ? 'bg-[#22262E] text-[#F1F2F4]'
                  : 'text-[#9CA3AF] hover:text-[#F1F2F4]'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onChangeSortMode && (
            <label className="inline-flex items-center gap-1.5 rounded-xl border border-white/6 bg-[#121418] px-2.5 py-1.5 text-xs text-[#8C93A0]">
              <ArrowUpDown className="w-3.5 h-3.5 text-[#E5A93C] shrink-0" aria-hidden="true" />
              <select
                value={sortMode}
                aria-label="排序方式"
                onChange={(e) => onChangeSortMode(e.target.value as LibrarySortMode)}
                className="bg-transparent text-xs font-medium text-[#F1F2F4] focus:outline-none cursor-pointer pr-1"
              >
                {SORT_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value} className="bg-[#121418] text-[#F1F2F4]">
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
          )}

          {onChangeCardWidth && (
            <div className="flex items-center gap-2 rounded-xl border border-white/6 bg-[#121418] px-3 py-1.5">
              <span className="text-[11px] text-[#8C93A0] whitespace-nowrap">卡片尺寸</span>
              <div className="flex items-center gap-0.5">
                {SIZE_PRESETS.map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => onChangeCardWidth(preset.width)}
                    className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors cursor-pointer ${
                      Math.abs(clampedWidth - preset.width) <= 15
                        ? 'bg-[#22262E] text-[#E5A93C]'
                        : 'text-[#8C93A0] hover:text-[#F1F2F4]'
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
              <input
                type="range"
                min={180}
                max={480}
                step={10}
                value={clampedWidth}
                aria-label="预览卡片宽度"
                onChange={(e) => onChangeCardWidth(Number(e.target.value))}
                className="cinema-slider w-20 sm:w-24"
              />
              <span className="font-mono-num w-9 text-right text-[11px] text-[#9CA3AF]">
                {clampedWidth}
              </span>
            </div>
          )}

          {deletedSampleCount > 0 && onRestoreSamples && (
            <button
              type="button"
              onClick={onRestoreSamples}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] px-3 py-1.5 text-xs font-medium text-[#D1D5DB] hover:bg-white/8 hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              <span>恢复示例 ({deletedSampleCount})</span>
            </button>
          )}

          {!compact && onAddFolder && (
            <button
              type="button"
              onClick={onAddFolder}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/12 bg-white/[0.03] px-3.5 py-1.5 text-xs font-medium text-[#E5E7EB] hover:bg-white/8 hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <FolderPlus className="w-3.5 h-3.5 text-[#E5A93C]" aria-hidden="true" />
              <span>添加文件夹</span>
            </button>
          )}

          {!compact && (
            <button
              type="button"
              onClick={onOpenAddModal}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/12 px-3.5 py-1.5 text-xs font-medium text-[#E5E7EB] hover:bg-white/6 hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              <span>添加视频</span>
            </button>
          )}
        </div>
      </div>

      {/* Search & Multi-Tag Filter Bar */}
      <div className="mb-5 space-y-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[220px] max-w-md">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[#6B7280]"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜索标题、备注、标签或文件名…"
              aria-label="搜索视频"
              className="h-9 w-full rounded-xl border border-white/8 bg-[#121418] pl-9 pr-8 text-xs text-[#F1F2F4] placeholder:text-[#6B7280] focus:border-[#E5A93C]/60 focus:outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="清空搜索"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#6B7280] hover:text-[#F1F2F4] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {selectedTags.length >= 2 && (
            <div className="inline-flex items-center rounded-lg border border-white/8 bg-[#121418] p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setTagMatchMode('and')}
                className={`rounded-md px-2 py-1 font-medium transition-colors cursor-pointer ${
                  tagMatchMode === 'and'
                    ? 'bg-[#22262E] text-[#E5A93C]'
                    : 'text-[#8C93A0] hover:text-[#F1F2F4]'
                }`}
                title="同时包含全部已选标签"
              >
                全部匹配
              </button>
              <button
                type="button"
                onClick={() => setTagMatchMode('or')}
                className={`rounded-md px-2 py-1 font-medium transition-colors cursor-pointer ${
                  tagMatchMode === 'or'
                    ? 'bg-[#22262E] text-[#E5A93C]'
                    : 'text-[#8C93A0] hover:text-[#F1F2F4]'
                }`}
                title="包含任一已选标签"
              >
                任一匹配
              </button>
            </div>
          )}

          {hasActiveFilter && (
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setSelectedTags([]);
              }}
              className="inline-flex h-8 items-center gap-1 rounded-lg px-2.5 text-xs text-[#9CA3AF] hover:bg-white/8 hover:text-[#F1F2F4] transition-colors cursor-pointer"
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
              <span>清除筛选</span>
            </button>
          )}
        </div>

        {tagCounts.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="inline-flex items-center gap-1 text-[11px] text-[#6B7280] mr-1">
              <Tag className="w-3 h-3" aria-hidden="true" />
              <span>标签筛选</span>
            </span>
            {tagCounts.map((t) => {
              const active = selectedTags.some(
                (sel) => sel.toLowerCase() === t.label.toLowerCase()
              );
              return (
                <button
                  key={t.label}
                  type="button"
                  onClick={() => toggleTagFilter(t.label)}
                  className={`inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-[11px] font-medium transition-colors cursor-pointer ${
                    active
                      ? 'border-[#E5A93C]/60 bg-[#E5A93C]/12 text-[#E5A93C]'
                      : 'border-white/8 bg-[#121418] text-[#9CA3AF] hover:border-white/20 hover:text-[#F1F2F4]'
                  }`}
                >
                  <span>#{t.label}</span>
                  <span className="font-mono-num text-[10px] opacity-70">{t.count}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Folder Breadcrumb Bar when inside a folder */}
      {currentFolder && (
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/8 bg-[#121418] px-4 py-2.5">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs sm:text-sm">
            <button
              type="button"
              onClick={() => setCurrentFolderId(currentFolder.parentId || null)}
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-[#D1D5DB] hover:bg-white/8 hover:text-white transition-colors shrink-0 cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
              <span>返回</span>
            </button>
            <span className="h-3.5 w-px bg-white/10 mx-1" aria-hidden="true" />
            <button
              type="button"
              onClick={() => setCurrentFolderId(null)}
              className="text-xs text-[#9CA3AF] hover:text-[#F1F2F4] transition-colors shrink-0 cursor-pointer"
            >
              媒体库
            </button>
            {breadcrumbs.map((crumb, idx) => {
              const isLast = idx === breadcrumbs.length - 1;
              return (
                <React.Fragment key={crumb.id}>
                  <ChevronRight className="w-3.5 h-3.5 text-[#6B7280] shrink-0" aria-hidden="true" />
                  <button
                    type="button"
                    onClick={() => setCurrentFolderId(crumb.id)}
                    className={`truncate max-w-[200px] text-xs transition-colors cursor-pointer ${
                      isLast
                        ? 'font-semibold text-[#F1F2F4]'
                        : 'text-[#9CA3AF] hover:text-[#F1F2F4]'
                    }`}
                    title={crumb.localPath || crumb.name}
                  >
                    {crumb.name}
                  </button>
                </React.Fragment>
              );
            })}
            <span className="ml-1 font-mono-num text-[11px] text-[#6B7280]">
              · {currentFolderAllVideos.length} 个视频
            </span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {currentFolderAllVideos.length > 0 && onPlayFolder && (
              <button
                type="button"
                onClick={() => onPlayFolder(currentFolderAllVideos)}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#E5A93C] px-3 text-xs font-semibold text-[#0A0B0D] hover:bg-[#F0B951] transition-colors whitespace-nowrap cursor-pointer"
              >
                <Play className="w-3 h-3 fill-current" aria-hidden="true" />
                <span>播放</span>
              </button>
            )}
            {currentFolder.localPath && onRefreshFolder && (
              <button
                type="button"
                onClick={() => onRefreshFolder(currentFolder)}
                title="重新扫描文件夹中的新视频"
                className="inline-flex h-8 items-center gap-1 rounded-lg border border-white/10 bg-white/[0.03] px-2.5 text-xs font-medium text-[#D1D5DB] hover:bg-white/8 hover:text-white transition-colors whitespace-nowrap cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">刷新</span>
              </button>
            )}
            {onRemoveFolder && (
              <button
                type="button"
                onClick={() => onRemoveFolder(currentFolder)}
                title="仅从媒体库移除，不删除磁盘文件"
                className="inline-flex h-8 items-center gap-1 rounded-lg border border-white/10 bg-white/[0.03] px-2.5 text-xs font-medium text-[#9CA3AF] hover:bg-white/8 hover:text-rose-400 transition-colors whitespace-nowrap cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">移除</span>
              </button>
            )}
          </div>
        </div>
      )}

      {isEmpty ? (
        <div className="flex flex-col items-center justify-center rounded-2xl border border-white/6 bg-[#111317] px-6 py-14 text-center">
          {currentFolder ? (
            <Folder className="w-7 h-7 text-[#4B5563]" aria-hidden="true" />
          ) : (
            <Film className="w-7 h-7 text-[#4B5563]" aria-hidden="true" />
          )}
          <p className="mt-3 text-sm font-medium text-[#D1D5DB]">
            {hasActiveFilter
              ? '未找到匹配的视频'
              : currentFolder
                ? '此文件夹下暂无符合条件的视频'
                : filter === 'local'
                  ? '暂未导入本地视频文件'
                  : filter === 'stream'
                    ? '暂未添加网络串流链接'
                    : '媒体库为空'}
          </p>
          <p className="mt-1 text-xs text-[#6B7280]">
            {hasActiveFilter
              ? '可尝试调整关键词、切换标签匹配模式或清除筛选条件。'
              : currentFolder
                ? '可切换上方筛选标签，或点击刷新重新扫描本地文件夹。'
                : '支持导入单个视频或整个文件夹，文件夹内视频将保持收纳。'}
          </p>
          {hasActiveFilter && (
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setSelectedTags([]);
              }}
              className="mt-4 inline-flex items-center gap-1.5 rounded-lg border border-white/12 bg-white/[0.03] px-4 py-2 text-xs font-medium text-[#E5E7EB] hover:bg-white/8 transition-colors cursor-pointer"
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
              <span>清除筛选</span>
            </button>
          )}
          {!currentFolder && !hasActiveFilter && (
            <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
              {onAddFolder && (
                <button
                  type="button"
                  onClick={onAddFolder}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-white/12 bg-white/[0.03] px-4 py-2 text-xs font-medium text-[#E5E7EB] hover:bg-white/8 transition-colors cursor-pointer"
                >
                  <FolderPlus className="w-3.5 h-3.5 text-[#E5A93C]" aria-hidden="true" />
                  <span>添加文件夹</span>
                </button>
              )}
              <button
                type="button"
                onClick={onOpenAddModal}
                className="rounded-lg bg-[#E5A93C] px-4 py-2 text-xs font-semibold text-[#0A0B0D] hover:bg-[#F0B951] transition-colors cursor-pointer"
              >
                导入视频
              </button>
              {deletedSampleCount > 0 && onRestoreSamples && filter === 'all' && (
                <button
                  type="button"
                  onClick={onRestoreSamples}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-white/12 px-4 py-2 text-xs font-medium text-[#E5E7EB] hover:bg-white/8 transition-colors cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>恢复示例视频</span>
                </button>
              )}
            </div>
          )}
        </div>
      ) : (
        <div
          className="grid gap-5"
          style={{
            gridTemplateColumns: `repeat(auto-fill, minmax(min(100%, ${clampedWidth}px), 1fr))`,
          }}
        >
          {/* Folder Cards */}
          {visibleFolders.map((folder) => {
            const stat = folderStats.get(folder.id) || {
              totalVideos: 0,
              subfolderCount: 0,
              allVideos: [],
              previewPosters: [],
              hasActive: false,
            };
            const posters = stat.previewPosters;

            return (
              <article key={folder.id} className="group flex flex-col">
                <div className="relative pt-2">
                  {/* Subtle stacked folder tab silhouette */}
                  <div
                    className={`absolute left-3 top-0 h-2.5 w-14 rounded-t-md border border-b-0 bg-[#14171D] transition-colors ${
                      stat.hasActive
                        ? 'border-[#E5A93C]/70'
                        : 'border-white/10 group-hover:border-white/22'
                    }`}
                    aria-hidden="true"
                  />
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => setCurrentFolderId(folder.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setCurrentFolderId(folder.id);
                      }
                    }}
                    className={`relative aspect-video w-full overflow-hidden rounded-xl rounded-tl-none bg-[#14171D] border transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E5A93C] ${
                      stat.hasActive
                        ? 'border-[#E5A93C]/70'
                        : 'border-white/10 group-hover:border-white/22'
                    }`}
                  >
                    {posters.length >= 2 ? (
                      <div className="grid h-full w-full grid-cols-2 grid-rows-2 gap-[2px] bg-[#0D0F13]">
                        {[0, 1, 2, 3].map((slot) => {
                          const p = posters[slot];
                          return p ? (
                            <img
                              key={slot}
                              src={p}
                              alt=""
                              referrerPolicy="no-referrer"
                              className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                            />
                          ) : (
                            <div
                              key={slot}
                              className="flex h-full w-full items-center justify-center bg-[#14171D]"
                            >
                              <Folder className="w-4 h-4 text-[#4B5563]" aria-hidden="true" />
                            </div>
                          );
                        })}
                      </div>
                    ) : posters.length === 1 ? (
                      <img
                        src={posters[0]}
                        alt={folder.name}
                        referrerPolicy="no-referrer"
                        className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
                      />
                    ) : (
                      <div className="flex h-full w-full flex-col items-center justify-center bg-[#121418] px-4 text-center">
                        <Folder
                          className="w-9 h-9 text-[#E5A93C]/85 transition-transform duration-200 group-hover:scale-105"
                          aria-hidden="true"
                        />
                        <span className="mt-2 font-mono-num text-[11px] text-[#8C93A0]">
                          {stat.totalVideos} 个视频
                        </span>
                      </div>
                    )}

                    {/* Bottom subtle count overlay when showing cover previews */}
                    {posters.length > 0 && (
                      <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-transparent to-transparent" />
                    )}
                    {posters.length > 0 && (
                      <div className="absolute bottom-2.5 left-3 right-3 flex items-center justify-between text-[#F1F2F4]">
                        <span className="inline-flex items-center gap-1.5 text-[11px] font-medium">
                          <Folder className="w-3.5 h-3.5 text-[#E5A93C]" aria-hidden="true" />
                          <span className="font-mono-num">{stat.totalVideos} 个视频</span>
                        </span>
                        <span className="text-[11px] text-[#D1D5DB] opacity-0 group-hover:opacity-100 transition-opacity">
                          进入 ›
                        </span>
                      </div>
                    )}
                  </div>
                </div>

                {/* Unboxed folder metadata underneath */}
                <div className="mt-3 flex items-start justify-between gap-2">
                  <div
                    className="min-w-0 flex-1 cursor-pointer"
                    onClick={() => setCurrentFolderId(folder.id)}
                  >
                    <h3
                      className={`flex items-center gap-1.5 truncate text-sm font-medium transition-colors ${
                        stat.hasActive ? 'text-[#E5A93C]' : 'text-[#F1F2F4] group-hover:text-white'
                      }`}
                    >
                      <Folder className="w-3.5 h-3.5 shrink-0 text-[#E5A93C]" aria-hidden="true" />
                      <span className="truncate">{folder.name}</span>
                    </h3>
                    <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-[#8C93A0]">
                      <span className="font-mono-num">{stat.totalVideos} 个视频</span>
                      {stat.subfolderCount > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono-num">{stat.subfolderCount} 个子文件夹</span>
                        </>
                      )}
                      {folder.localPath && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>本地文件夹</span>
                        </>
                      )}
                    </div>
                  </div>

                  {onRemoveFolder && (
                    <button
                      type="button"
                      onClick={() => onRemoveFolder(folder)}
                      aria-label={`移除文件夹 ${folder.name}`}
                      title="仅从媒体库移除，不删除磁盘原文件"
                      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[#6B7280] hover:bg-white/8 hover:text-rose-400 transition-colors cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </article>
            );
          })}

          {/* Video Cards */}
          {visibleVideos.map((item) => {
            const isActive = item.id === activeId;
            const resumeSec = positions[item.id] ?? item.lastPosition ?? 0;
            const resumePct =
              item.duration && item.duration > 0 ? Math.min(100, (resumeSec / item.duration) * 100) : 0;
            const canDownload = Boolean(onDownloadVideo) && isDownloadableItem(item);
            const activeDlTask = item.sourceUrl ? activeDownloadByUrl.get(item.sourceUrl) : undefined;
            const displayPoster = item.poster || item.remoteCoverUrl || '';
            const posterKey = `${item.id}:${displayPoster}`;
            const showFallback = !displayPoster || brokenPosters[posterKey];
            const itemTags = (item.tags || []).filter(Boolean);

            return (
              <article key={item.id} className={`group flex flex-col ${visibleFolders.length > 0 ? 'pt-2' : ''}`}>
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => onSelectVideo(item)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onSelectVideo(item);
                    }
                  }}
                  className={`relative aspect-video w-full overflow-hidden rounded-xl bg-[#14171D] border transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E5A93C] ${
                    isActive ? 'border-[#E5A93C]/70' : 'border-white/8 group-hover:border-white/20'
                  }`}
                >
                  {!showFallback ? (
                    <img
                      src={displayPoster}
                      alt={item.title}
                      referrerPolicy="no-referrer"
                      onError={() => setBrokenPosters((prev) => ({...prev, [posterKey]: true}))}
                      className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
                    />
                  ) : (
                    <div className="flex h-full w-full flex-col items-center justify-center bg-gradient-to-br from-[#171B22] to-[#0E1015] text-[#6B7280] px-4 text-center">
                      <Film className="w-6 h-6 text-[#4B5563]" aria-hidden="true" />
                      <span className="mt-2 font-mono-num text-xs text-[#9CA3AF]">
                        {item.isBilibili ? 'B站' : item.format}
                      </span>
                    </div>
                  )}

                  <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-transparent to-transparent opacity-60 group-hover:opacity-90 transition-opacity" />

                  {/* Play indicator on hover or active */}
                  <div
                    className={`absolute right-3 bottom-3 flex h-9 w-9 items-center justify-center rounded-full transition-all duration-150 ${
                      isActive
                        ? 'media-thumb-play-active bg-[#E5A93C] text-[#0A0B0D]'
                        : 'media-thumb-play bg-black/65 text-[#F1F2F4] opacity-0 group-hover:opacity-100'
                    }`}
                  >
                    <Play className="w-4 h-4 fill-current ml-0.5" />
                  </div>

                  {/* Resume progress hairline */}
                  {resumePct > 3 && resumePct < 98 && (
                    <div className="absolute inset-x-0 bottom-0 h-[3px] bg-white/20">
                      <div className="h-full bg-[#E5A93C]" style={{width: `${resumePct}%`}} />
                    </div>
                  )}
                </div>

                {/* Unboxed metadata underneath (zero pill clutter) */}
                <div className="mt-3 flex items-start justify-between gap-2">
                  <div
                    className="min-w-0 flex-1 cursor-pointer"
                    onClick={() => onSelectVideo(item)}
                  >
                    <h3
                      className={`truncate text-sm font-medium transition-colors ${
                        isActive ? 'text-[#E5A93C]' : 'text-[#F1F2F4] group-hover:text-white'
                      }`}
                    >
                      {item.title}
                    </h3>
                    <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-[#8C93A0]">
                      <span>{item.isBilibili ? 'B站' : item.format}</span>
                      {item.duration ? (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono-num">{formatTime(item.duration)}</span>
                        </>
                      ) : null}
                      {item.sizeBytes ? (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono-num">{formatBytes(item.sizeBytes)}</span>
                        </>
                      ) : null}
                      {resumeSec >= 2 && (item.duration ? resumeSec < item.duration - 2 : true) && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono-num text-[#E5A93C]">看到 {formatTime(resumeSec)}</span>
                        </>
                      )}
                      {item.localPath && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className={item.isBilibili ? 'text-emerald-400' : undefined}>
                            {item.isBilibili ? '已下载' : '本地引用'}
                          </span>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-0.5 shrink-0">
                    {onEditMeta && (
                      <button
                        type="button"
                        onClick={() => onEditMeta(item)}
                        aria-label={`编辑 ${item.title} 的标签与备注`}
                        title="标签与备注"
                        className={`flex h-8 w-8 items-center justify-center rounded-lg transition-colors cursor-pointer ${
                          itemTags.length > 0 || item.note
                            ? 'text-[#E5A93C] hover:bg-white/8'
                            : 'text-[#6B7280] hover:bg-white/8 hover:text-[#F1F2F4]'
                        }`}
                      >
                        <Tag className="w-3.5 h-3.5" />
                      </button>
                    )}

                    {canDownload && onDownloadVideo && (
                      <button
                        type="button"
                        onClick={() => onDownloadVideo(item)}
                        aria-label={item.localPath ? `重新下载 ${item.title}` : `下载 ${item.title}`}
                        title={
                          activeDlTask
                            ? `正在下载 ${Math.round(activeDlTask.percent)}%（点击查看下载区）`
                            : item.localPath
                              ? '已下载到本地（优先播放本地），点击可重新下载'
                              : '下载视频到本地'
                        }
                        className={`flex h-8 w-8 items-center justify-center rounded-lg hover:bg-white/8 transition-colors cursor-pointer ${
                          item.localPath
                            ? 'text-emerald-400 hover:text-emerald-300'
                            : 'text-[#6B7280] hover:text-[#E5A93C]'
                        }`}
                      >
                        {activeDlTask ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-[#E5A93C]" />
                        ) : item.localPath ? (
                          <Check className="w-3.5 h-3.5" />
                        ) : (
                          <Download className="w-3.5 h-3.5" />
                        )}
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => onRemoveItem(item)}
                      aria-label={`删除 ${item.title}`}
                      title={item.sourceKind === 'sample' ? '删除示例视频（可随时恢复）' : '从媒体库移除'}
                      className="flex h-8 w-8 items-center justify-center rounded-lg text-[#6B7280] hover:bg-white/8 hover:text-rose-400 transition-colors cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Tags & Note excerpt beneath card */}
                {(itemTags.length > 0 || item.note) && (
                  <div className="mt-1.5 space-y-1">
                    {itemTags.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1">
                        {itemTags.slice(0, 3).map((tag) => {
                          const isSelected = selectedTags.some(
                            (sel) => sel.toLowerCase() === tag.toLowerCase()
                          );
                          return (
                            <button
                              key={tag}
                              type="button"
                              onClick={() => toggleTagFilter(tag)}
                              className={`rounded-md px-1.5 py-0.5 text-[10px] font-medium transition-colors cursor-pointer ${
                                isSelected
                                  ? 'bg-[#E5A93C]/18 text-[#E5A93C]'
                                  : 'bg-white/[0.05] text-[#9CA3AF] hover:bg-white/10 hover:text-[#F1F2F4]'
                              }`}
                            >
                              #{tag}
                            </button>
                          );
                        })}
                        {itemTags.length > 3 && (
                          <button
                            type="button"
                            onClick={() => onEditMeta?.(item)}
                            className="font-mono-num text-[10px] text-[#6B7280] hover:text-[#E5A93C] cursor-pointer"
                          >
                            +{itemTags.length - 3}
                          </button>
                        )}
                      </div>
                    )}
                    {item.note && (
                      <button
                        type="button"
                        onClick={() => onEditMeta?.(item)}
                        title={item.note}
                        className="flex w-full items-center gap-1 text-left text-[11px] text-[#8C93A0] hover:text-[#F1F2F4] transition-colors cursor-pointer"
                      >
                        <StickyNote className="w-3 h-3 shrink-0 text-[#6B7280]" aria-hidden="true" />
                        <span className="truncate">{item.note}</span>
                      </button>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
};
