import React, {useEffect, useMemo, useState} from 'react';
import {
  ArrowLeft,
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
  Trash2,
} from 'lucide-react';
import type {CacheProgress, MediaFolder, VideoItem} from '../types/media';
import {formatBytes, formatTime, isStreamOnlyFormat} from '../utils/format';

type FilterMode = 'all' | 'local' | 'cached' | 'stream';

interface MediaLibraryProps {
  items: VideoItem[];
  folders?: MediaFolder[];
  activeId: string | null;
  cachedIds: Set<string>;
  cacheProgressMap: Record<string, CacheProgress>;
  positions: Record<string, number>;
  cardWidth?: number;
  onChangeCardWidth?: (width: number) => void;
  deletedSampleCount?: number;
  onRestoreSamples?: () => void;
  onSelectVideo: (item: VideoItem) => void;
  onPlayFolder?: (items: VideoItem[]) => void;
  onCacheToggle: (item: VideoItem) => void;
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
  {value: 'cached', label: '离线已存'},
  {value: 'stream', label: '网络串流'},
];

const SIZE_PRESETS: {label: string; width: number}[] = [
  {label: '小', width: 200},
  {label: '中', width: 280},
  {label: '大', width: 380},
];

const ROOT_KEY = '__root__';

export const MediaLibrary: React.FC<MediaLibraryProps> = ({
  items,
  folders = [],
  activeId,
  cachedIds,
  cacheProgressMap,
  positions,
  cardWidth = 280,
  onChangeCardWidth,
  deletedSampleCount = 0,
  onRestoreSamples,
  onSelectVideo,
  onPlayFolder,
  onCacheToggle,
  onRemoveItem,
  onAddFolder,
  onRefreshFolder,
  onRemoveFolder,
  onOpenAddModal,
  compact = false,
}) => {
  const [filter, setFilter] = useState<FilterMode>('all');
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

  const filteredItems = useMemo(() => {
    return items.filter((item) => {
      if (filter === 'local') return item.sourceKind === 'local';
      if (filter === 'cached') return cachedIds.has(item.id);
      if (filter === 'stream') return item.sourceKind === 'stream';
      return true;
    });
  }, [items, filter, cachedIds]);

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
        if (v.poster && !brokenPosters[`${v.id}:${v.poster}`] && previewPosters.length < 4) {
          previewPosters.push(v.poster);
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
    const list = childFoldersByParent.get(activeKey) || [];
    if (filter === 'all') return list;
    return list.filter((f) => (folderStats.get(f.id)?.totalVideos || 0) > 0);
  }, [childFoldersByParent, activeKey, filter, folderStats]);

  const visibleVideos = useMemo(() => {
    return videosByFolder.get(activeKey) || [];
  }, [videosByFolder, activeKey]);

  const currentFolderAllVideos = currentFolder
    ? folderStats.get(currentFolder.id)?.allVideos || []
    : [];

  const clampedWidth = Math.max(180, Math.min(480, Math.round(cardWidth)));
  const isEmpty = visibleFolders.length === 0 && visibleVideos.length === 0;

  return (
    <section className="w-full">
      <div className="flex flex-wrap items-center justify-between gap-4 mb-5">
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

        <div className="flex flex-wrap items-center gap-2.5">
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
            {currentFolder
              ? '此文件夹下暂无符合条件的视频'
              : filter === 'cached'
                ? '还没有离线缓存的视频'
                : filter === 'local'
                  ? '暂未导入本地视频文件'
                  : filter === 'stream'
                    ? '暂未添加网络串流链接'
                    : '媒体库为空'}
          </p>
          <p className="mt-1 text-xs text-[#6B7280]">
            {currentFolder
              ? '可切换上方筛选标签，或点击刷新重新扫描本地文件夹。'
              : filter === 'cached'
                ? '点击视频卡片或播放器右上角的缓存按钮，即可保存到本地离线观看。'
                : '支持导入单个视频或整个文件夹，文件夹内视频将保持收纳。'}
          </p>
          {!currentFolder && (
            <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
              {filter !== 'cached' && onAddFolder && (
                <button
                  type="button"
                  onClick={onAddFolder}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-white/12 bg-white/[0.03] px-4 py-2 text-xs font-medium text-[#E5E7EB] hover:bg-white/8 transition-colors cursor-pointer"
                >
                  <FolderPlus className="w-3.5 h-3.5 text-[#E5A93C]" aria-hidden="true" />
                  <span>添加文件夹</span>
                </button>
              )}
              {filter !== 'cached' && (
                <button
                  type="button"
                  onClick={onOpenAddModal}
                  className="rounded-lg bg-[#E5A93C] px-4 py-2 text-xs font-semibold text-[#0A0B0D] hover:bg-[#F0B951] transition-colors cursor-pointer"
                >
                  导入视频
                </button>
              )}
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
            const isCached = cachedIds.has(item.id);
            const prog = cacheProgressMap[item.id];
            const resumeSec = positions[item.id] ?? item.lastPosition ?? 0;
            const resumePct =
              item.duration && item.duration > 0 ? Math.min(100, (resumeSec / item.duration) * 100) : 0;
            const canCache = !isStreamOnlyFormat(item.format);
            const posterKey = `${item.id}:${item.poster || ''}`;
            const showFallback = !item.poster || brokenPosters[posterKey];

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
                      src={item.poster}
                      alt={item.title}
                      referrerPolicy="no-referrer"
                      onError={() => setBrokenPosters((prev) => ({...prev, [posterKey]: true}))}
                      className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
                    />
                  ) : (
                    <div className="flex h-full w-full flex-col items-center justify-center bg-gradient-to-br from-[#171B22] to-[#0E1015] text-[#6B7280] px-4 text-center">
                      <Film className="w-6 h-6 text-[#4B5563]" aria-hidden="true" />
                      <span className="mt-2 font-mono-num text-xs text-[#9CA3AF]">{item.format}</span>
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
                      <span>{item.format}</span>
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
                          <span>本地引用</span>
                        </>
                      )}
                      {isCached && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-[#E5A93C]">已离线缓存</span>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-0.5 shrink-0">
                    {canCache && !item.localPath && !item.needsRebind && (
                      <button
                        type="button"
                        onClick={() => onCacheToggle(item)}
                        aria-label={isCached ? '移除离线缓存' : '缓存到离线'}
                        title={isCached ? '已离线缓存（点击移除）' : '缓存到本机离线观看'}
                        className={`flex h-8 w-8 items-center justify-center rounded-lg transition-colors cursor-pointer ${
                          isCached
                            ? 'text-[#E5A93C] hover:bg-white/8'
                            : 'text-[#6B7280] hover:bg-white/8 hover:text-[#F1F2F4]'
                        }`}
                      >
                        {prog?.status === 'downloading' ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-[#E5A93C]" />
                        ) : isCached ? (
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
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
};
