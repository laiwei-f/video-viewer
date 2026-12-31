import React from 'react';
import {Download, HardDrive, Loader2, Play, Trash2} from 'lucide-react';
import type {CacheProgress, VideoItem} from '../types/media';
import {formatBytes, formatTime, isStreamOnlyFormat} from '../utils/format';
import {PWAInstallButton} from './PWAInstallButton';

interface OfflineCacheViewProps {
  items: VideoItem[];
  cachedIds: Set<string>;
  cacheProgressMap: Record<string, CacheProgress>;
  storageUsage: {usage: number; quota: number};
  onPlay: (item: VideoItem) => void;
  onCacheToggle: (item: VideoItem) => void;
  onClearAll: () => void;
}

export const OfflineCacheView: React.FC<OfflineCacheViewProps> = ({
  items,
  cachedIds,
  cacheProgressMap,
  storageUsage,
  onPlay,
  onCacheToggle,
  onClearAll,
}) => {
  const cachedItems = items.filter((item) => cachedIds.has(item.id));
  const availableToCache = items.filter(
    (item) => !cachedIds.has(item.id) && !isStreamOnlyFormat(item.format) && !item.localPath && !item.needsRebind
  );
  const cachedBytes = cachedItems.reduce((sum, item) => sum + (item.sizeBytes || 0), 0);
  const quotaPct =
    storageUsage.quota > 0 ? Math.min(100, (storageUsage.usage / storageUsage.quota) * 100) : 0;

  return (
    <div className="space-y-10">
      <div className="flex flex-wrap items-end justify-between gap-6 border-b border-white/8 pb-6">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-[#F1F2F4]">
            离线缓存
          </h1>
          <p className="mt-1.5 text-sm text-[#9CA3AF]">
            视频与外挂字幕保存在本机浏览器 IndexedDB 中，断网或飞行模式下仍可流畅观看。
          </p>
        </div>
        <div className="flex items-center gap-3">
          <PWAInstallButton variant="primary" />
          {cachedItems.length > 0 && (
            <button
              type="button"
              onClick={onClearAll}
              className="rounded-lg border border-white/12 px-3.5 py-2 text-xs font-medium text-[#D1D5DB] hover:border-rose-500/40 hover:text-rose-300 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              清空全部缓存
            </button>
          )}
        </div>
      </div>

      {/* Storage summary bar */}
      <div className="grid grid-cols-1 gap-6 sm:grid-cols-3 border-b border-white/8 pb-8">
        <div>
          <div className="text-xs text-[#8C93A0]">已缓存影片</div>
          <div className="font-mono-num mt-1.5 text-2xl font-semibold text-[#F1F2F4]">
            {cachedItems.length}
            <span className="ml-1 text-sm font-normal text-[#6B7280]">部</span>
          </div>
        </div>
        <div>
          <div className="text-xs text-[#8C93A0]">缓存占用空间</div>
          <div className="font-mono-num mt-1.5 text-2xl font-semibold text-[#F1F2F4]">
            {formatBytes(cachedBytes)}
          </div>
        </div>
        <div>
          <div className="flex items-center gap-1.5 text-xs text-[#8C93A0]">
            <HardDrive className="w-3.5 h-3.5" aria-hidden="true" />
            <span>浏览器可用配额</span>
          </div>
          <div className="font-mono-num mt-1.5 text-2xl font-semibold text-[#F1F2F4]">
            {storageUsage.quota > 0 ? formatBytes(storageUsage.quota) : '动态分配'}
          </div>
          {storageUsage.quota > 0 && (
            <div className="mt-2 h-1.5 w-full rounded-full bg-white/10 overflow-hidden">
              <div
                className="h-full rounded-full bg-[#E5A93C]"
                style={{width: `${Math.max(quotaPct, cachedBytes > 0 ? 1.5 : 0)}%`}}
              />
            </div>
          )}
        </div>
      </div>

      {/* Cached items list */}
      <div>
        <h2 className="text-sm font-medium text-[#D1D5DB] mb-4">已保存至本机</h2>
        {cachedItems.length === 0 ? (
          <div className="rounded-2xl border border-white/6 bg-[#111317] px-6 py-12 text-center">
            <p className="text-sm text-[#D1D5DB]">暂无已离线缓存的影片</p>
            <p className="mt-1 text-xs text-[#6B7280]">可在下方列表中一键将视频缓存至本地。</p>
          </div>
        ) : (
          <div className="divide-y divide-white/6 border-y border-white/6">
            {cachedItems.map((item) => (
              <div
                key={item.id}
                className="flex items-center justify-between gap-4 py-4"
              >
                <div className="flex items-center gap-4 min-w-0">
                  <button
                    type="button"
                    onClick={() => onPlay(item)}
                    className="relative h-14 w-24 overflow-hidden rounded-lg bg-[#161920] border border-white/8 shrink-0 cursor-pointer"
                  >
                    {item.poster ? (
                      <img
                        src={item.poster}
                        alt={item.title}
                        referrerPolicy="no-referrer"
                        className="h-full w-full object-cover"
                      />
                    ) : null}
                    <div className="absolute inset-0 flex items-center justify-center bg-black/35">
                      <Play className="w-4 h-4 fill-white text-white" />
                    </div>
                  </button>
                  <div className="min-w-0">
                    <button
                      type="button"
                      onClick={() => onPlay(item)}
                      className="block truncate text-sm font-medium text-[#F1F2F4] hover:text-[#E5A93C] transition-colors cursor-pointer"
                    >
                      {item.title}
                    </button>
                    <div className="mt-1 flex items-center gap-2 text-xs text-[#8C93A0]">
                      <span>{item.format}</span>
                      {item.duration ? (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono-num">{formatTime(item.duration)}</span>
                        </>
                      ) : null}
                      <span aria-hidden="true">·</span>
                      <span className="font-mono-num">{formatBytes(item.sizeBytes)}</span>
                      <span aria-hidden="true">·</span>
                      <span className="text-[#E5A93C]">离线可用</span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => onPlay(item)}
                    className="rounded-lg bg-white/8 px-3 py-1.5 text-xs font-medium text-[#F1F2F4] hover:bg-white/14 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    播放
                  </button>
                  <button
                    type="button"
                    onClick={() => onCacheToggle(item)}
                    aria-label={`移除缓存 ${item.title}`}
                    className="flex h-8 w-8 items-center justify-center rounded-lg text-[#6B7280] hover:bg-white/8 hover:text-rose-400 transition-colors cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Available to cache */}
      {availableToCache.length > 0 && (
        <div>
          <h2 className="text-sm font-medium text-[#D1D5DB] mb-4">可缓存影片</h2>
          <div className="divide-y divide-white/6 border-y border-white/6">
            {availableToCache.map((item) => {
              const prog = cacheProgressMap[item.id];
              return (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-4 py-4"
                >
                  <div className="min-w-0">
                    <div className="truncate text-sm font-medium text-[#E5E7EB]">{item.title}</div>
                    <div className="mt-1 flex items-center gap-2 text-xs text-[#8C93A0]">
                      <span>{item.format}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono-num">{formatBytes(item.sizeBytes)}</span>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onCacheToggle(item)}
                    disabled={prog?.status === 'downloading'}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-white/12 px-3 py-1.5 text-xs font-medium text-[#F1F2F4] hover:border-[#E5A93C]/50 hover:text-[#E5A93C] transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
                  >
                    {prog?.status === 'downloading' ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-[#E5A93C]" />
                        <span className="font-mono-num">{prog.percent}%</span>
                      </>
                    ) : (
                      <>
                        <Download className="w-3.5 h-3.5" />
                        <span>离线缓存</span>
                      </>
                    )}
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
