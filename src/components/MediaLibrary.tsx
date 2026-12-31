import React, {useState} from 'react';
import {Check, Download, Film, Loader2, Play, Plus, Trash2} from 'lucide-react';
import type {CacheProgress, VideoItem} from '../types/media';
import {formatBytes, formatTime, isStreamOnlyFormat} from '../utils/format';

type FilterMode = 'all' | 'local' | 'cached' | 'stream';

interface MediaLibraryProps {
  items: VideoItem[];
  activeId: string | null;
  cachedIds: Set<string>;
  cacheProgressMap: Record<string, CacheProgress>;
  positions: Record<string, number>;
  onSelectVideo: (item: VideoItem) => void;
  onCacheToggle: (item: VideoItem) => void;
  onRemoveItem: (item: VideoItem) => void;
  onOpenAddModal: () => void;
  compact?: boolean;
}

const FILTER_TABS: {value: FilterMode; label: string}[] = [
  {value: 'all', label: '全部影片'},
  {value: 'local', label: '本地导入'},
  {value: 'cached', label: '离线已存'},
  {value: 'stream', label: '网络串流'},
];

export const MediaLibrary: React.FC<MediaLibraryProps> = ({
  items,
  activeId,
  cachedIds,
  cacheProgressMap,
  positions,
  onSelectVideo,
  onCacheToggle,
  onRemoveItem,
  onOpenAddModal,
  compact = false,
}) => {
  const [filter, setFilter] = useState<FilterMode>('all');
  const [brokenPosters, setBrokenPosters] = useState<Record<string, boolean>>({});

  const filtered = items.filter((item) => {
    if (filter === 'local') return item.sourceKind === 'local';
    if (filter === 'cached') return cachedIds.has(item.id);
    if (filter === 'stream') return item.sourceKind === 'stream';
    return true;
  });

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

      {filtered.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-2xl border border-white/6 bg-[#111317] px-6 py-14 text-center">
          <Film className="w-7 h-7 text-[#4B5563]" aria-hidden="true" />
          <p className="mt-3 text-sm font-medium text-[#D1D5DB]">
            {filter === 'cached'
              ? '还没有离线缓存的视频'
              : filter === 'local'
                ? '暂未导入本地视频文件'
                : filter === 'stream'
                  ? '暂未添加网络串流链接'
                  : '媒体库为空'}
          </p>
          <p className="mt-1 text-xs text-[#6B7280]">
            {filter === 'cached'
              ? '点击视频卡片或播放器右上角的缓存按钮，即可保存到本地离线观看。'
              : '支持 MP4、WebM、MOV、MKV、FLV、HLS (.m3u8) 与 DASH (.mpd)。'}
          </p>
          {filter !== 'cached' && (
            <button
              type="button"
              onClick={onOpenAddModal}
              className="mt-5 rounded-lg bg-[#E5A93C] px-4 py-2 text-xs font-semibold text-[#0A0B0D] hover:bg-[#F0B951] transition-colors cursor-pointer"
            >
              导入视频
            </button>
          )}
        </div>
      ) : (
        <div className={`grid gap-5 ${compact ? 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3' : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3'}`}>
          {filtered.map((item) => {
            const isActive = item.id === activeId;
            const isCached = cachedIds.has(item.id);
            const prog = cacheProgressMap[item.id];
            const resumeSec = positions[item.id] ?? item.lastPosition ?? 0;
            const resumePct =
              item.duration && item.duration > 0 ? Math.min(100, (resumeSec / item.duration) * 100) : 0;
            const canCache = !isStreamOnlyFormat(item.format);
            const showFallback = !item.poster || brokenPosters[item.id];

            return (
              <article
                key={item.id}
                className="group flex flex-col"
              >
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
                      onError={() => setBrokenPosters((prev) => ({...prev, [item.id]: true}))}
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
                        ? 'bg-[#E5A93C] text-[#0A0B0D]'
                        : 'bg-black/65 text-[#F1F2F4] opacity-0 group-hover:opacity-100'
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

                    {item.sourceKind !== 'sample' && (
                      <button
                        type="button"
                        onClick={() => onRemoveItem(item)}
                        aria-label={`删除 ${item.title}`}
                        title="从媒体库移除"
                        className="flex h-8 w-8 items-center justify-center rounded-lg text-[#6B7280] hover:bg-white/8 hover:text-rose-400 transition-colors cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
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
