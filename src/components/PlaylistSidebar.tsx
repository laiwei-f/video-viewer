import React, {useMemo, useState} from 'react';
import {
  ArrowRight,
  Bookmark,
  Check,
  Film,
  Flag,
  FolderOpen,
  ListVideo,
  PanelRightClose,
  Pencil,
  Play,
  Plus,
  Repeat,
  RotateCcw,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {SavedProgressEntry, VideoItem, VideoMarker} from '../types/media';
import {hasDroppedDirectory} from '../utils/fileHandleStore';
import {formatBytes, formatTime} from '../utils/format';
import {getMarkerColor, hasCustomMarkerNote} from '../utils/markerColors';

interface PlaylistSidebarProps {
  items: VideoItem[];
  activeId: string | null;
  progressMap: Record<string, SavedProgressEntry>;
  cachedIds: Set<string>;
  markers: VideoMarker[];
  currentTime: number;
  pendingRangeStart: number | null;
  deletedSampleCount?: number;
  onRestoreSamples?: () => void;
  onSelectVideo: (item: VideoItem) => void;
  onRemoveItem: (item: VideoItem) => void;
  onOpenAddModal: () => void;
  onCollapse: () => void;
  onDropFiles: (files: File[]) => void;
  onAddPointMarker: (label?: string) => void;
  onToggleRangeMarker: (label?: string) => void;
  onCancelPendingRange: () => void;
  onJumpToMarker: (marker: VideoMarker, loopRange?: boolean) => void;
  onUpdateMarker: (id: string, patch: Partial<Pick<VideoMarker, 'label'>>) => void;
  onDeleteMarker: (id: string) => void;
  onOpenRecordsView: () => void;
}

export const PlaylistSidebar: React.FC<PlaylistSidebarProps> = React.memo(({
  items,
  activeId,
  progressMap,
  cachedIds,
  markers,
  currentTime,
  pendingRangeStart,
  deletedSampleCount = 0,
  onRestoreSamples,
  onSelectVideo,
  onRemoveItem,
  onOpenAddModal,
  onCollapse,
  onDropFiles,
  onAddPointMarker,
  onToggleRangeMarker,
  onCancelPendingRange,
  onJumpToMarker,
  onUpdateMarker,
  onDeleteMarker,
  onOpenRecordsView,
}) => {
  const [tab, setTab] = useState<'playlist' | 'markers'>('playlist');
  const [isDragOver, setIsDragOver] = useState(false);
  const [brokenPosters, setBrokenPosters] = useState<Record<string, boolean>>({});
  const [noteInput, setNoteInput] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftLabel, setDraftLabel] = useState('');

  const getProgress = (item: VideoItem) => {
    const key = item.progressKey || item.id;
    const saved = progressMap[key];
    const pos = saved?.position ?? item.lastPosition ?? 0;
    const dur = saved?.duration ?? item.duration ?? 0;
    const pct = dur > 0 ? Math.min(100, (pos / dur) * 100) : 0;
    return {pos, dur, pct};
  };

  const sortedMarkers = useMemo(
    () => [...markers].sort((a, b) => a.startTime - b.startTime),
    [markers]
  );

  const handleQuickPoint = () => {
    onAddPointMarker(noteInput.trim() || undefined);
    setNoteInput('');
  };

  const handleQuickRange = () => {
    onToggleRangeMarker(noteInput.trim() || undefined);
    if (pendingRangeStart !== null) {
      setNoteInput('');
    }
  };

  const commitEdit = (id: string) => {
    const cleaned = draftLabel.trim();
    if (cleaned) {
      onUpdateMarker(id, {label: cleaned});
    }
    setEditingId(null);
  };

  return (
    <aside
      aria-label="播放列表与标记"
      onDragOver={(e) => {
        e.preventDefault();
        setIsDragOver(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setIsDragOver(false);
      }}
      onDrop={(e) => {
        setIsDragOver(false);
        if (hasDroppedDirectory(e.dataTransfer)) {
          return; // Bubble up to global window drop handler to keep folder structure
        }
        e.preventDefault();
        e.stopPropagation();
        const files = Array.from(e.dataTransfer.files || []);
        if (files.length > 0) onDropFiles(files);
      }}
      className={`flex flex-col rounded-2xl border bg-[#111317] overflow-hidden transition-colors lg:h-[calc(100vh-116px)] lg:min-h-[460px] lg:max-h-[760px] lg:sticky lg:top-[76px] ${
        isDragOver ? 'border-[#E5A93C] bg-[#E5A93C]/[0.05]' : 'border-white/8'
      }`}
    >
      {/* Segmented Header */}
      <div className="flex items-center justify-between gap-2 border-b border-white/8 px-3 py-2.5 shrink-0">
        <div className="flex items-center gap-0.5 rounded-lg bg-[#0A0B0D] p-0.5 border border-white/6 min-w-0">
          <button
            type="button"
            onClick={() => setTab('playlist')}
            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
              tab === 'playlist'
                ? 'bg-[#22262E] text-[#F1F2F4]'
                : 'text-[#8C93A0] hover:text-[#F1F2F4]'
            }`}
          >
            <ListVideo className="w-3.5 h-3.5 text-[#E5A93C]" aria-hidden="true" />
            <span>列表</span>
            <span className="font-mono-num text-[11px] text-[#6B7280]">{items.length}</span>
          </button>

          <button
            type="button"
            onClick={() => setTab('markers')}
            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
              tab === 'markers'
                ? 'bg-[#22262E] text-[#F1F2F4]'
                : 'text-[#8C93A0] hover:text-[#F1F2F4]'
            }`}
          >
            <Bookmark className="w-3.5 h-3.5 text-[#E5A93C]" aria-hidden="true" />
            <span>标记</span>
            <span className="font-mono-num text-[11px] text-[#6B7280]">{markers.length}</span>
          </button>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {tab === 'playlist' && (
            <button
              type="button"
              onClick={onOpenAddModal}
              aria-label="导入视频"
              title="导入视频（仅记录地址）"
              className="flex h-8 w-8 items-center justify-center rounded-lg text-[#9CA3AF] hover:bg-white/8 hover:text-[#F1F2F4] transition-colors cursor-pointer"
            >
              <Plus className="w-4 h-4" />
            </button>
          )}
          <button
            type="button"
            onClick={onCollapse}
            aria-label="收起侧栏"
            title="收起侧栏"
            className="hidden lg:flex h-8 w-8 items-center justify-center rounded-lg text-[#9CA3AF] hover:bg-white/8 hover:text-[#F1F2F4] transition-colors cursor-pointer"
          >
            <PanelRightClose className="w-4 h-4" />
          </button>
        </div>
      </div>

      {tab === 'playlist' ? (
        <>
          {/* Scrollable Queue */}
          <div className="subtle-scroll flex-1 overflow-y-auto p-2 space-y-1">
            {items.length === 0 ? (
              <div className="flex h-full min-h-[200px] flex-col items-center justify-center px-4 text-center">
                <Upload className="w-6 h-6 text-[#4B5563]" aria-hidden="true" />
                <p className="mt-2.5 text-xs font-medium text-[#D1D5DB]">播放列表为空</p>
                <p className="mt-1 text-[11px] text-[#6B7280]">拖入视频文件或点击右上角 + 导入</p>
                {deletedSampleCount > 0 && onRestoreSamples && (
                  <button
                    type="button"
                    onClick={onRestoreSamples}
                    className="mt-3 inline-flex items-center gap-1 rounded-lg border border-white/12 px-3 py-1.5 text-[11px] font-medium text-[#D1D5DB] hover:bg-white/8 cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" aria-hidden="true" />
                    <span>恢复示例视频</span>
                  </button>
                )}
              </div>
            ) : (
              items.map((item) => {
                const isActive = item.id === activeId;
                const isCached = cachedIds.has(item.id);
                const {pos, dur, pct} = getProgress(item);
                const posterKey = `${item.id}:${item.poster || ''}`;
                const showFallback = !item.poster || brokenPosters[posterKey];
                const hasResume = pos >= 2 && (dur === 0 || pos < dur - 2);

                return (
                  <div
                    key={item.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => onSelectVideo(item)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onSelectVideo(item);
                      }
                    }}
                    className={`group flex items-start gap-2.5 rounded-xl p-2 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E5A93C] ${
                      isActive
                        ? 'bg-white/[0.07]'
                        : 'hover:bg-white/[0.04]'
                    }`}
                  >
                    {/* Thumbnail */}
                    <div
                      className={`relative h-[54px] w-[96px] overflow-hidden rounded-lg bg-[#181B22] border shrink-0 ${
                        isActive ? 'border-[#E5A93C]/70' : 'border-white/8'
                      }`}
                    >
                      {!showFallback ? (
                        <img
                          src={item.poster}
                          alt={item.title}
                          referrerPolicy="no-referrer"
                          onError={() => setBrokenPosters((prev) => ({...prev, [posterKey]: true}))}
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <div className="flex h-full w-full flex-col items-center justify-center bg-[#151820] text-[#6B7280]">
                          <Film className="w-4 h-4 text-[#4B5563]" aria-hidden="true" />
                          <span className="mt-0.5 font-mono-num text-[10px] text-[#9CA3AF]">{item.format}</span>
                        </div>
                      )}

                      {isActive && (
                        <div className="media-overlay-dark absolute inset-0 flex items-center justify-center bg-black/40">
                          <Play className="w-4 h-4 fill-[#E5A93C] text-[#E5A93C]" />
                        </div>
                      )}

                      {/* Resume progress bar */}
                      {pct > 1 && pct < 98 && (
                        <div className="absolute inset-x-0 bottom-0 h-[3px] bg-black/50">
                          <div className="h-full bg-[#E5A93C]" style={{width: `${pct}%`}} />
                        </div>
                      )}
                    </div>

                    {/* Metadata */}
                    <div className="min-w-0 flex-1 py-0.5">
                      <div
                        className={`line-clamp-2 text-[13px] leading-snug font-medium ${
                          isActive ? 'text-[#E5A93C]' : 'text-[#E5E7EB] group-hover:text-white'
                        }`}
                      >
                        {item.title}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-[#8C93A0]">
                        <span>{item.format}</span>
                        {dur > 0 && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono-num">{formatTime(dur)}</span>
                          </>
                        )}
                        {!dur && item.sizeBytes ? (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono-num">{formatBytes(item.sizeBytes)}</span>
                          </>
                        ) : null}
                      </div>
                      {hasResume ? (
                        <div className="font-mono-num mt-0.5 text-[11px] text-[#E5A93C]/90">
                          看到 {formatTime(pos)}
                        </div>
                      ) : item.needsRebind ? (
                        <div className="mt-0.5 flex items-center gap-1 text-[11px] text-[#9CA3AF]">
                          <FolderOpen className="w-3 h-3 shrink-0" aria-hidden="true" />
                          <span className="truncate">点击重新授权播放</span>
                        </div>
                      ) : item.localPath ? (
                        <div className="mt-0.5 truncate text-[11px] text-[#6B7280]" title={item.localPath}>
                          本地引用 · 不占空间
                        </div>
                      ) : isCached ? (
                        <div className="mt-0.5 text-[11px] text-[#6B7280]">已离线缓存</div>
                      ) : item.sourceKind === 'sample' ? (
                        <div className="mt-0.5 text-[11px] text-[#6B7280]">示例视频</div>
                      ) : null}
                    </div>

                    {/* Remove button for ALL items including samples */}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onRemoveItem(item);
                      }}
                      aria-label={`移除 ${item.title}`}
                      title={item.sourceKind === 'sample' ? '删除示例视频（可在媒体库恢复）' : '从列表移除（不删除原文件）'}
                      className="flex h-7 w-7 items-center justify-center rounded-md text-[#6B7280] opacity-0 group-hover:opacity-100 focus:opacity-100 hover:bg-white/10 hover:text-rose-400 transition-all shrink-0 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              })
            )}
          </div>

          {/* Drop Hint Footer */}
          <div className="border-t border-white/8 px-4 py-2.5 text-[11px] text-[#6B7280] flex items-center justify-between gap-2 shrink-0">
            <span className="truncate">{isDragOver ? '松开即可加入播放列表' : '拖入视频至此可快速加入'}</span>
            {deletedSampleCount > 0 && onRestoreSamples ? (
              <button
                type="button"
                onClick={onRestoreSamples}
                className="shrink-0 text-[#9CA3AF] hover:text-[#E5A93C] transition-colors cursor-pointer"
              >
                恢复示例
              </button>
            ) : (
              <span className="shrink-0 text-[#8C93A0]">仅记地址</span>
            )}
          </div>
        </>
      ) : (
        <>
          {/* Quick Add Marker Form */}
          <div className="border-b border-white/8 p-3 space-y-2 shrink-0">
            <input
              type="text"
              value={noteInput}
              onChange={(e) => setNoteInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleQuickPoint();
              }}
              placeholder="输入备注（可选），回车记录当前时间"
              className="h-8 w-full rounded-lg border border-white/10 bg-[#0A0B0D] px-2.5 text-xs text-[#F1F2F4] placeholder:text-[#6B7280] focus:border-[#E5A93C]/60 focus:outline-none"
            />
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={!activeId}
                onClick={handleQuickPoint}
                className="flex-1 inline-flex h-8 items-center justify-center gap-1 rounded-lg bg-[#E5A93C] px-2 text-xs font-semibold text-[#0A0B0D] hover:bg-[#F0B951] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
              >
                <Flag className="w-3 h-3" aria-hidden="true" />
                <span className="font-mono-num">记 {formatTime(currentTime)}</span>
              </button>

              <button
                type="button"
                disabled={!activeId}
                onClick={handleQuickRange}
                className={`flex-1 inline-flex h-8 items-center justify-center gap-1 rounded-lg border px-2 text-xs font-medium disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer ${
                  pendingRangeStart !== null
                    ? 'border-[#E5A93C] bg-[#E5A93C]/15 text-[#E5A93C]'
                    : 'border-white/12 bg-white/[0.03] text-[#E5E7EB] hover:bg-white/8'
                }`}
              >
                <span className="font-mono-num truncate">
                  {pendingRangeStart !== null
                    ? `结束 (${formatTime(pendingRangeStart)}→)`
                    : '设区间起点'}
                </span>
              </button>

              {pendingRangeStart !== null && (
                <button
                  type="button"
                  onClick={onCancelPendingRange}
                  aria-label="取消区间起点"
                  title="取消区间起点"
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/10 text-[#9CA3AF] hover:text-white cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          {/* Current Video Marker List */}
          <div className="subtle-scroll flex-1 overflow-y-auto p-2 space-y-1">
            {sortedMarkers.length === 0 ? (
              <div className="flex h-full min-h-[180px] flex-col items-center justify-center px-4 text-center">
                <Bookmark className="w-6 h-6 text-[#4B5563]" aria-hidden="true" />
                <p className="mt-2.5 text-xs font-medium text-[#D1D5DB]">当前视频暂无标记</p>
                <p className="mt-1 text-[11px] text-[#6B7280]">按 B 键可快速记录时间点</p>
              </div>
            ) : (
              sortedMarkers.map((marker) => {
                const isEditing = editingId === marker.id;
                const timeText =
                  marker.type === 'range' && marker.endTime !== undefined
                    ? `${formatTime(marker.startTime)} – ${formatTime(marker.endTime)}`
                    : formatTime(marker.startTime);
                const customNote = hasCustomMarkerNote(marker);

                return (
                  <div
                    key={marker.id}
                    className="group rounded-xl border border-white/6 bg-white/[0.02] p-2.5 hover:bg-white/[0.04] transition-colors"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => onJumpToMarker(marker)}
                        className="inline-flex items-center gap-1.5 min-w-0 hover:underline cursor-pointer"
                      >
                        <span
                          className="inline-block h-2 w-2 rounded-full shrink-0"
                          style={{backgroundColor: getMarkerColor(marker)}}
                          aria-hidden="true"
                        />
                        <span className="font-mono-num text-[11px] font-medium text-[#E5A93C] whitespace-nowrap">
                          {timeText}
                        </span>
                        <span className="text-[10px] text-[#8C93A0] whitespace-nowrap shrink-0">
                          {marker.type === 'range' ? '时间段' : '时间点'}
                        </span>
                      </button>

                      <div className="flex items-center gap-0.5 opacity-80 group-hover:opacity-100 shrink-0">
                        {marker.type === 'range' && (
                          <button
                            type="button"
                            onClick={() => onJumpToMarker(marker, true)}
                            aria-label="循环此区间"
                            title="循环此时间段"
                            className="flex h-6 w-6 items-center justify-center rounded-md text-[#9CA3AF] hover:bg-white/10 hover:text-[#E5A93C] cursor-pointer"
                          >
                            <Repeat className="w-3 h-3" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setEditingId(marker.id);
                            setDraftLabel(customNote ? marker.label : '');
                          }}
                          aria-label="编辑标记"
                          title="编辑备注"
                          className="flex h-6 w-6 items-center justify-center rounded-md text-[#9CA3AF] hover:bg-white/10 hover:text-white cursor-pointer"
                        >
                          <Pencil className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeleteMarker(marker.id)}
                          aria-label="删除标记"
                          title="删除标记"
                          className="flex h-6 w-6 items-center justify-center rounded-md text-[#9CA3AF] hover:bg-white/10 hover:text-rose-400 cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    </div>

                    {isEditing ? (
                      <div className="mt-2 flex items-center gap-1 border-t border-white/6 pt-2">
                        <input
                          type="text"
                          autoFocus
                          value={draftLabel}
                          onChange={(e) => setDraftLabel(e.target.value)}
                          placeholder="输入备注内容"
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') commitEdit(marker.id);
                            if (e.key === 'Escape') setEditingId(null);
                          }}
                          className="h-7 flex-1 rounded-md border border-[#E5A93C]/60 bg-[#0A0B0D] px-2 text-xs text-[#F1F2F4] focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => commitEdit(marker.id)}
                          aria-label="保存"
                          className="flex h-7 w-7 items-center justify-center rounded-md bg-[#E5A93C] text-[#0A0B0D] cursor-pointer"
                        >
                          <Check className="w-3 h-3" />
                        </button>
                      </div>
                    ) : customNote ? (
                      <button
                        type="button"
                        onClick={() => onJumpToMarker(marker)}
                        className="mt-2 block w-full border-t border-white/6 pt-1.5 text-left text-xs leading-relaxed text-[#E5E7EB] hover:text-[#E5A93C] line-clamp-2 cursor-pointer transition-colors"
                      >
                        {marker.label}
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setEditingId(marker.id);
                          setDraftLabel('');
                        }}
                        className="mt-1.5 block w-full border-t border-white/6 pt-1.5 text-left text-[11px] text-[#6B7280] hover:text-[#9CA3AF] cursor-pointer transition-colors"
                      >
                        添加备注…
                      </button>
                    )}
                  </div>
                );
              })
            )}
          </div>

          {/* Link to full Records View */}
          <button
            type="button"
            onClick={onOpenRecordsView}
            className="border-t border-white/8 px-4 py-2.5 text-[11px] font-medium text-[#9CA3AF] hover:bg-white/[0.03] hover:text-[#E5A93C] flex items-center justify-between transition-colors shrink-0 cursor-pointer"
          >
            <span>管理全部标记记录</span>
            <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </>
      )}
    </aside>
  );
});
