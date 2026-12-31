import React, {useState} from 'react';
import {Film, FolderOpen, ListVideo, PanelRightClose, Play, Plus, Trash2, Upload} from 'lucide-react';
import type {SavedProgressEntry, VideoItem} from '../types/media';
import {formatBytes, formatTime} from '../utils/format';

interface PlaylistSidebarProps {
  items: VideoItem[];
  activeId: string | null;
  progressMap: Record<string, SavedProgressEntry>;
  cachedIds: Set<string>;
  onSelectVideo: (item: VideoItem) => void;
  onRemoveItem: (item: VideoItem) => void;
  onOpenAddModal: () => void;
  onCollapse: () => void;
  onDropFiles: (files: File[]) => void;
}

export const PlaylistSidebar: React.FC<PlaylistSidebarProps> = React.memo(({
  items,
  activeId,
  progressMap,
  cachedIds,
  onSelectVideo,
  onRemoveItem,
  onOpenAddModal,
  onCollapse,
  onDropFiles,
}) => {
  const [isDragOver, setIsDragOver] = useState(false);
  const [brokenPosters, setBrokenPosters] = useState<Record<string, boolean>>({});

  const getProgress = (item: VideoItem) => {
    const key = item.progressKey || item.id;
    const saved = progressMap[key];
    const pos = saved?.position ?? item.lastPosition ?? 0;
    const dur = saved?.duration ?? item.duration ?? 0;
    const pct = dur > 0 ? Math.min(100, (pos / dur) * 100) : 0;
    return {pos, dur, pct};
  };

  return (
    <aside
      aria-label="播放列表"
      onDragOver={(e) => {
        e.preventDefault();
        setIsDragOver(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setIsDragOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setIsDragOver(false);
        const files = Array.from(e.dataTransfer.files || []);
        if (files.length > 0) onDropFiles(files);
      }}
      className={`flex flex-col rounded-2xl border bg-[#111317] overflow-hidden transition-colors lg:h-[calc(100vh-116px)] lg:min-h-[460px] lg:max-h-[760px] lg:sticky lg:top-[76px] ${
        isDragOver ? 'border-[#E5A93C] bg-[#E5A93C]/[0.05]' : 'border-white/8'
      }`}
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-white/8 px-4 py-3 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <ListVideo className="w-4 h-4 text-[#E5A93C] shrink-0" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-[#F1F2F4] truncate">播放列表</h2>
          <span className="font-mono-num text-xs text-[#6B7280] shrink-0">{items.length}</span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={onOpenAddModal}
            aria-label="导入视频"
            title="导入视频（仅记录地址）"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-[#9CA3AF] hover:bg-white/8 hover:text-[#F1F2F4] transition-colors cursor-pointer"
          >
            <Plus className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={onCollapse}
            aria-label="收起播放列表"
            title="收起播放列表"
            className="hidden lg:flex h-8 w-8 items-center justify-center rounded-lg text-[#9CA3AF] hover:bg-white/8 hover:text-[#F1F2F4] transition-colors cursor-pointer"
          >
            <PanelRightClose className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Scrollable Queue */}
      <div className="subtle-scroll flex-1 overflow-y-auto p-2 space-y-1">
        {items.length === 0 ? (
          <div className="flex h-full min-h-[200px] flex-col items-center justify-center px-4 text-center">
            <Upload className="w-6 h-6 text-[#4B5563]" aria-hidden="true" />
            <p className="mt-2.5 text-xs font-medium text-[#D1D5DB]">播放列表为空</p>
            <p className="mt-1 text-[11px] text-[#6B7280]">拖入视频文件或点击右上角 + 导入</p>
          </div>
        ) : (
          items.map((item) => {
            const isActive = item.id === activeId;
            const isCached = cachedIds.has(item.id);
            const {pos, dur, pct} = getProgress(item);
            const showFallback = !item.poster || brokenPosters[item.id];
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
                      onError={() => setBrokenPosters((prev) => ({...prev, [item.id]: true}))}
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <div className="flex h-full w-full flex-col items-center justify-center bg-[#151820] text-[#6B7280]">
                      <Film className="w-4 h-4 text-[#4B5563]" aria-hidden="true" />
                      <span className="mt-0.5 font-mono-num text-[10px] text-[#9CA3AF]">{item.format}</span>
                    </div>
                  )}

                  {isActive && (
                    <div className="absolute inset-0 flex items-center justify-center bg-black/40">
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
                  ) : null}
                </div>

                {/* Remove button for imported items */}
                {item.sourceKind !== 'sample' && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onRemoveItem(item);
                    }}
                    aria-label={`移除 ${item.title}`}
                    title="从列表移除（不删除原文件）"
                    className="flex h-7 w-7 items-center justify-center rounded-md text-[#6B7280] opacity-0 group-hover:opacity-100 focus:opacity-100 hover:bg-white/10 hover:text-rose-400 transition-all shrink-0 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Drop Hint Footer */}
      <div className="border-t border-white/8 px-4 py-2.5 text-[11px] text-[#6B7280] flex items-center justify-between gap-2 shrink-0">
        <span className="truncate">{isDragOver ? '松开即可加入播放列表' : '拖入视频至此可快速加入'}</span>
        <span className="shrink-0 text-[#8C93A0]">仅记地址</span>
      </div>
    </aside>
  );
});
