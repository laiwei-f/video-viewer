import React, {useMemo, useState} from 'react';
import {
  AudioLines,
  Bookmark,
  Check,
  Copy,
  Download,
  Flag,
  Pencil,
  Play,
  Repeat,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type {VideoItem, VideoMarker} from '../types/media';
import {formatTime} from '../utils/format';
import {getMarkerColor, hasCustomMarkerNote} from '../utils/markerColors';

type MarkerFilter = 'all' | 'current' | 'point' | 'range';

interface MarkersViewProps {
  markers: VideoMarker[];
  activeVideoKey: string | null;
  activeVideoTitle: string | null;
  library: VideoItem[];
  onJumpToMarker: (marker: VideoMarker, loopRange?: boolean) => void;
  onUpdateMarker: (id: string, patch: Partial<Pick<VideoMarker, 'label'>>) => void;
  onDeleteMarker: (id: string) => void;
  onClearMarkers: (ids: string[]) => void;
  onQuickAddPoint: () => void;
  onExtractRangeAudio?: (marker: VideoMarker) => void;
  onNotify: (msg: string) => void;
}

const FILTER_TABS: {value: MarkerFilter; label: string}[] = [
  {value: 'all', label: '全部记录'},
  {value: 'current', label: '当前视频'},
  {value: 'point', label: '时间点'},
  {value: 'range', label: '时间段'},
];

function escapeCsvCell(val: string): string {
  const safe = val.replace(/"/g, '""');
  return `"${safe}"`;
}

function downloadBlobFile(filename: string, content: string, mime: string) {
  const blob = new Blob([content], {type: mime});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export const MarkersView: React.FC<MarkersViewProps> = ({
  markers,
  activeVideoKey,
  activeVideoTitle,
  library,
  onJumpToMarker,
  onUpdateMarker,
  onDeleteMarker,
  onClearMarkers,
  onQuickAddPoint,
  onExtractRangeAudio,
  onNotify,
}) => {
  const [filter, setFilter] = useState<MarkerFilter>('all');
  const [query, setQuery] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftLabel, setDraftLabel] = useState('');
  const [confirmClear, setConfirmClear] = useState(false);

  const libraryByKey = useMemo(() => {
    const map = new Map<string, VideoItem>();
    for (const item of library) {
      map.set(item.progressKey || item.id, item);
      map.set(item.id, item);
    }
    return map;
  }, [library]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return markers
      .filter((m) => {
        if (filter === 'current' && activeVideoKey && m.videoKey !== activeVideoKey) return false;
        if (filter === 'current' && !activeVideoKey) return false;
        if (filter === 'point' && m.type !== 'point') return false;
        if (filter === 'range' && m.type !== 'range') return false;
        if (q) {
          const hay = `${m.label} ${m.videoTitle} ${formatTime(m.startTime)} ${m.endTime !== undefined ? formatTime(m.endTime) : ''}`.toLowerCase();
          return hay.includes(q);
        }
        return true;
      })
      .sort((a, b) => b.createdAt - a.createdAt);
  }, [markers, filter, activeVideoKey, query]);

  const stats = useMemo(() => {
    const videos = new Set(markers.map((m) => m.videoKey)).size;
    const ranges = markers.filter((m) => m.type === 'range').length;
    return {total: markers.length, ranges, videos};
  }, [markers]);

  const startEdit = (marker: VideoMarker) => {
    setEditingId(marker.id);
    setDraftLabel(marker.label);
  };

  const commitEdit = (id: string) => {
    const cleaned = draftLabel.trim();
    if (cleaned) {
      onUpdateMarker(id, {label: cleaned});
    }
    setEditingId(null);
  };

  const handleExportJson = () => {
    if (filtered.length === 0) return;
    downloadBlobFile(
      'purereel-markers.json',
      JSON.stringify(filtered, null, 2),
      'application/json;charset=utf-8'
    );
    onNotify(`已导出 ${filtered.length} 条记录（JSON）`);
  };

  const handleExportCsv = () => {
    if (filtered.length === 0) return;
    const header = ['视频标题', '类型', '开始时间', '结束时间', '备注', '记录时间'].join(',');
    const rows = filtered.map((m) =>
      [
        escapeCsvCell(m.videoTitle),
        escapeCsvCell(m.type === 'range' ? '时间段' : '时间点'),
        escapeCsvCell(formatTime(m.startTime)),
        escapeCsvCell(m.endTime !== undefined ? formatTime(m.endTime) : ''),
        escapeCsvCell(m.label),
        escapeCsvCell(new Date(m.createdAt).toLocaleString('zh-CN')),
      ].join(',')
    );
    downloadBlobFile(
      'purereel-markers.csv',
      `\uFEFF${header}\n${rows.join('\n')}`,
      'text/csv;charset=utf-8'
    );
    onNotify(`已导出 ${filtered.length} 条记录（CSV）`);
  };

  const handleCopyMarkdown = async () => {
    if (filtered.length === 0) return;
    const lines = filtered.map((m) => {
      const ts =
        m.type === 'range' && m.endTime !== undefined
          ? `${formatTime(m.startTime)} – ${formatTime(m.endTime)}`
          : formatTime(m.startTime);
      return `- [${ts}] **${m.videoTitle}** — ${m.label}`;
    });
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      onNotify('已复制 Markdown 笔记到剪贴板');
    } catch {
      onNotify('复制失败，请使用导出功能');
    }
  };

  return (
    <section className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-white/8 pb-6">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-[#F1F2F4]">
            标记记录
          </h1>
          <p className="mt-1.5 text-sm text-[#9CA3AF]">
            共 <span className="font-mono-num text-[#E5E7EB]">{stats.total}</span> 条记录
            <span className="mx-2 text-[#4B5563]">·</span>
            <span className="font-mono-num text-[#E5E7EB]">{stats.ranges}</span> 个时间段
            <span className="mx-2 text-[#4B5563]">·</span>
            覆盖 <span className="font-mono-num text-[#E5E7EB]">{stats.videos}</span> 个视频
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {activeVideoKey && (
            <button
              type="button"
              onClick={onQuickAddPoint}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#E5A93C] px-3.5 text-xs font-semibold text-[#0A0B0D] hover:bg-[#F0B951] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Flag className="w-3.5 h-3.5" aria-hidden="true" />
              <span>记录当前位置</span>
            </button>
          )}
          <button
            type="button"
            disabled={filtered.length === 0}
            onClick={handleCopyMarkdown}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] px-3 text-xs font-medium text-[#E5E7EB] hover:bg-white/8 disabled:opacity-40 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Copy className="w-3.5 h-3.5" aria-hidden="true" />
            <span>复制笔记</span>
          </button>
          <button
            type="button"
            disabled={filtered.length === 0}
            onClick={handleExportCsv}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] px-3 text-xs font-medium text-[#E5E7EB] hover:bg-white/8 disabled:opacity-40 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            <span>导出 CSV</span>
          </button>
          <button
            type="button"
            disabled={filtered.length === 0}
            onClick={handleExportJson}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] px-3 text-xs font-medium text-[#E5E7EB] hover:bg-white/8 disabled:opacity-40 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            <span>导出 JSON</span>
          </button>
        </div>
      </div>

      {/* Filter & Search Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 rounded-xl bg-[#121418] p-1 border border-white/6">
          {FILTER_TABS.map((tab) => (
            <button
              key={tab.value}
              type="button"
              onClick={() => {
                setFilter(tab.value);
                setConfirmClear(false);
              }}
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

        <div className="flex items-center gap-2 flex-1 sm:flex-initial justify-end">
          <div className="relative flex-1 sm:w-64 sm:flex-initial">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[#6B7280]"
              aria-hidden="true"
            />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索备注、影片名或时间"
              className="h-9 w-full rounded-lg border border-white/10 bg-[#121418] pl-8 pr-3 text-xs text-[#F1F2F4] placeholder:text-[#6B7280] focus:border-[#E5A93C]/60 focus:outline-none"
            />
          </div>

          {filtered.length > 0 && (
            confirmClear ? (
              <div className="inline-flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    onClearMarkers(filtered.map((m) => m.id));
                    setConfirmClear(false);
                  }}
                  className="h-9 rounded-lg bg-rose-500/20 px-3 text-xs font-medium text-rose-300 hover:bg-rose-500/30 transition-colors cursor-pointer"
                >
                  确认清空 ({filtered.length})
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmClear(false)}
                  className="h-9 rounded-lg border border-white/10 px-2.5 text-xs text-[#9CA3AF] hover:text-white cursor-pointer"
                >
                  取消
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmClear(true)}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/10 px-3 text-xs text-[#9CA3AF] hover:border-rose-500/30 hover:text-rose-300 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                <span>清空当前</span>
              </button>
            )
          )}
        </div>
      </div>

      {/* Records List */}
      {filtered.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-2xl border border-white/6 bg-[#111317] px-6 py-16 text-center">
          <Bookmark className="w-7 h-7 text-[#4B5563]" aria-hidden="true" />
          <p className="mt-3 text-sm font-medium text-[#D1D5DB]">
            {markers.length === 0 ? '还没有任何时间标记' : '没有符合条件的记录'}
          </p>
          <p className="mt-1.5 max-w-md text-xs leading-relaxed text-[#6B7280]">
            {markers.length === 0
              ? '播放视频时按 B 键或点击「记时间点 / 设起点终点」，即可随时收藏精彩画面、台词或学习重点，并支持区间循环回看。'
              : '尝试切换筛选标签或清除搜索关键词。'}
          </p>
          {markers.length === 0 && activeVideoTitle && (
            <button
              type="button"
              onClick={onQuickAddPoint}
              className="mt-5 inline-flex items-center gap-1.5 rounded-lg bg-[#E5A93C] px-4 py-2 text-xs font-semibold text-[#0A0B0D] hover:bg-[#F0B951] transition-colors cursor-pointer"
            >
              <Flag className="w-3.5 h-3.5" />
              <span>给「{activeVideoTitle}」打第一个标记</span>
            </button>
          )}
        </div>
      ) : (
        <div className="overflow-hidden rounded-2xl border border-white/8 bg-[#111317] divide-y divide-white/6">
          {filtered.map((marker) => {
            const existsInLibrary = libraryByKey.has(marker.videoKey);
            const isEditing = editingId === marker.id;
            const timeLabel =
              marker.type === 'range' && marker.endTime !== undefined
                ? `${formatTime(marker.startTime)} – ${formatTime(marker.endTime)}`
                : formatTime(marker.startTime);
            const spanSeconds =
              marker.type === 'range' && marker.endTime !== undefined
                ? Math.max(0, marker.endTime - marker.startTime)
                : 0;

            const customNote = hasCustomMarkerNote(marker);

            return (
              <div
                key={marker.id}
                className="group flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:px-5 hover:bg-white/[0.025] transition-colors"
              >
                <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:gap-4 min-w-0 flex-1">
                  <div className="flex items-center gap-3 sm:w-[196px] shrink-0">
                    <button
                      type="button"
                      onClick={() => onJumpToMarker(marker)}
                      disabled={!existsInLibrary}
                      title={existsInLibrary ? '跳转到该时间并播放' : '原视频已不在播放列表中'}
                      className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-colors ${
                        existsInLibrary
                          ? 'bg-[#E5A93C]/14 text-[#E5A93C] hover:bg-[#E5A93C] hover:text-[#0A0B0D] cursor-pointer'
                          : 'bg-white/[0.04] text-[#4B5563] cursor-not-allowed'
                      }`}
                    >
                      <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
                    </button>

                    <div className="min-w-0">
                      <button
                        type="button"
                        onClick={() => existsInLibrary && onJumpToMarker(marker)}
                        className={`inline-flex items-center gap-1.5 font-mono-num text-[13px] font-medium text-[#E5A93C] whitespace-nowrap ${
                          existsInLibrary ? 'hover:underline cursor-pointer' : 'cursor-default opacity-70'
                        }`}
                      >
                        <span
                          className="inline-block h-2 w-2 rounded-full shrink-0"
                          style={{backgroundColor: getMarkerColor(marker)}}
                          aria-hidden="true"
                        />
                        <span>{timeLabel}</span>
                      </button>
                      <div className="mt-0.5 text-[11px] text-[#8C93A0] whitespace-nowrap">
                        {marker.type === 'range'
                          ? spanSeconds > 0
                            ? `时间段 · ${formatTime(spanSeconds)}`
                            : '时间段'
                          : '时间点'}
                      </div>
                    </div>
                  </div>

                  <div className="min-w-0 flex-1 pl-11 sm:pl-4 sm:border-l sm:border-white/8">
                    {isEditing ? (
                      <div className="flex items-center gap-1.5">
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
                          className="h-8 flex-1 rounded-md border border-[#E5A93C]/60 bg-[#0A0B0D] px-2.5 text-sm text-[#F1F2F4] focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => commitEdit(marker.id)}
                          aria-label="保存备注"
                          className="flex h-8 w-8 items-center justify-center rounded-md bg-[#E5A93C] text-[#0A0B0D] cursor-pointer"
                        >
                          <Check className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingId(null)}
                          aria-label="取消编辑"
                          className="flex h-8 w-8 items-center justify-center rounded-md border border-white/10 text-[#9CA3AF] hover:text-white cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ) : (
                      <div
                        onClick={() => existsInLibrary && onJumpToMarker(marker)}
                        className={`text-sm leading-snug break-words ${
                          customNote ? 'font-medium text-[#F1F2F4]' : 'text-[#8C93A0]'
                        } ${existsInLibrary ? 'cursor-pointer hover:text-[#E5A93C] transition-colors' : ''}`}
                      >
                        {customNote ? marker.label : '未填写备注'}
                      </div>
                    )}

                    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[#8C93A0]">
                      <span className="truncate max-w-[280px] text-[#9CA3AF]">{marker.videoTitle}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono-num">
                        {new Date(marker.createdAt).toLocaleDateString('zh-CN', {
                          month: '2-digit',
                          day: '2-digit',
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-1 shrink-0 pl-11 sm:pl-0">
                  {marker.type === 'range' && existsInLibrary && (
                    <button
                      type="button"
                      onClick={() => onJumpToMarker(marker, true)}
                      title="循环播放该时间段"
                      className="inline-flex h-8 items-center gap-1 rounded-lg px-2.5 text-xs font-medium text-[#D1D5DB] hover:bg-white/8 hover:text-[#E5A93C] transition-colors cursor-pointer"
                    >
                      <Repeat className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>循环</span>
                    </button>
                  )}

                  {marker.type === 'range' && existsInLibrary && onExtractRangeAudio && (
                    <button
                      type="button"
                      onClick={() => onExtractRangeAudio(marker)}
                      title="提取该时间段音频"
                      className="inline-flex h-8 items-center gap-1 rounded-lg px-2.5 text-xs font-medium text-[#D1D5DB] hover:bg-white/8 hover:text-[#E5A93C] transition-colors cursor-pointer"
                    >
                      <AudioLines className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>提取音频</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => startEdit(marker)}
                    aria-label="编辑备注"
                    title="编辑备注"
                    className="flex h-8 w-8 items-center justify-center rounded-lg text-[#8C93A0] hover:bg-white/8 hover:text-[#F1F2F4] transition-colors cursor-pointer"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                  </button>

                  <button
                    type="button"
                    onClick={() => onDeleteMarker(marker.id)}
                    aria-label="删除标记"
                    title="删除标记"
                    className="flex h-8 w-8 items-center justify-center rounded-lg text-[#8C93A0] hover:bg-white/8 hover:text-rose-400 transition-colors cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
};
