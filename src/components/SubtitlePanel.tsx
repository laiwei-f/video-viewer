import React, {useRef} from 'react';
import {Check, Minus, Plus, RotateCcw, Subtitles, Trash2, Upload, X} from 'lucide-react';
import type {SubtitleStyle, SubtitleTrack} from '../types/media';
import {formatTime} from '../utils/format';
import {isTauriEnv, openNativeSubtitleDialog, readLocalSubtitleFromPath} from '../utils/tauriBridge';

interface SubtitlePanelProps {
  open: boolean;
  onClose: () => void;
  tracks: SubtitleTrack[];
  activeTrackId: string | null;
  secondaryTrackId: string | null;
  style: SubtitleStyle;
  currentTime: number;
  onSelectTrack: (id: string | null) => void;
  onSelectSecondaryTrack: (id: string | null) => void;
  onUploadFile: (file: File) => void;
  onUploadLocalPath?: (path: string) => void;
  onRemoveTrack: (id: string) => void;
  onChangeStyle: (patch: Partial<SubtitleStyle>) => void;
  onSeekToCue: (seconds: number) => void;
}

export const SubtitlePanel: React.FC<SubtitlePanelProps> = ({
  open,
  onClose,
  tracks,
  activeTrackId,
  secondaryTrackId,
  style,
  currentTime,
  onSelectTrack,
  onSelectSecondaryTrack,
  onUploadFile,
  onUploadLocalPath,
  onRemoveTrack,
  onChangeStyle,
  onSeekToCue,
}) => {
  const inputRef = useRef<HTMLInputElement>(null);

  if (!open) return null;

  const activeTrack = tracks.find((t) => t.id === activeTrackId) || null;
  const adjustedTime = currentTime - style.offsetSeconds;

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      onUploadFile(file);
    }
    e.target.value = '';
  };

  const handleOpenSubtitlePicker = async () => {
    if (isTauriEnv()) {
      try {
        const subPath = await openNativeSubtitleDialog();
        if (subPath) {
          if (onUploadLocalPath) {
            onUploadLocalPath(subPath);
          } else {
            await readLocalSubtitleFromPath(subPath);
          }
        }
      } catch {
        // ignore cancel
      }
      return;
    }
    inputRef.current?.click();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label="字幕设置"
      onClick={onClose}
    >
      <aside
        className="flex h-full w-full max-w-md flex-col bg-[#111317] border-l border-white/8 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-4 border-b border-white/8 px-6 py-4">
          <div className="flex items-center gap-2.5">
            <Subtitles className="w-4 h-4 text-[#E5A93C]" aria-hidden="true" />
            <h2 className="text-base font-semibold text-[#F1F2F4]">字幕管理与时间轴</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭字幕面板"
            className="flex h-9 w-9 items-center justify-center rounded-lg text-[#9CA3AF] hover:bg-white/8 hover:text-white transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="subtle-scroll flex-1 overflow-y-auto px-6 py-5 space-y-7">
          {/* Upload external subtitle */}
          <div>
            <input
              ref={inputRef}
              type="file"
              accept=".srt,.vtt,.ass,.ssa,text/vtt,application/x-subrip"
              onChange={handleFileChange}
              className="hidden"
            />
            <button
              type="button"
              onClick={handleOpenSubtitlePicker}
              className="flex w-full items-center justify-center gap-2 rounded-xl border border-dashed border-white/18 bg-white/[0.03] px-4 py-3.5 text-sm font-medium text-[#E5E7EB] hover:border-[#E5A93C]/60 hover:bg-[#E5A93C]/[0.06] hover:text-white transition-colors cursor-pointer"
            >
              <Upload className="w-4 h-4 text-[#E5A93C]" aria-hidden="true" />
              <span>加载本地字幕（SRT / VTT / ASS）</span>
            </button>
            <p className="mt-2 text-xs text-[#6B7280]">
              自动识别 UTF-8、UTF-16 与 GB18030 中文编码，也可直接将字幕文件拖入播放窗口。
            </p>
          </div>

          {/* Track list */}
          <div>
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-xs font-medium text-[#9CA3AF]">主字幕轨</h3>
              <span className="font-mono-num text-xs text-[#6B7280]">{tracks.length} 条</span>
            </div>

            <div className="divide-y divide-white/6 border-y border-white/6">
              <button
                type="button"
                onClick={() => {
                  onSelectTrack(null);
                  onSelectSecondaryTrack(null);
                }}
                className="flex w-full items-center justify-between py-3 text-left text-sm transition-colors hover:text-white cursor-pointer"
              >
                <span className={activeTrackId === null ? 'text-[#E5A93C] font-medium' : 'text-[#D1D5DB]'}>
                  关闭字幕
                </span>
                {activeTrackId === null && <Check className="w-4 h-4 text-[#E5A93C]" />}
              </button>

              {tracks.map((track) => {
                const isPrimary = track.id === activeTrackId;
                const isSecondary = track.id === secondaryTrackId;
                return (
                  <div key={track.id} className="flex items-center justify-between gap-2 py-2.5">
                    <button
                      type="button"
                      onClick={() => onSelectTrack(track.id)}
                      className="flex flex-1 min-w-0 flex-col text-left py-0.5 cursor-pointer"
                    >
                      <span
                        className={`truncate text-sm ${
                          isPrimary ? 'text-[#E5A93C] font-medium' : 'text-[#E5E7EB] hover:text-white'
                        }`}
                      >
                        {track.label}
                      </span>
                      <span className="mt-0.5 flex items-center gap-2 text-xs text-[#6B7280]">
                        <span>{track.format}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono-num">{track.cues.length} 行</span>
                        {isSecondary && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="text-[#9CA3AF]">副轨</span>
                          </>
                        )}
                      </span>
                    </button>

                    <div className="flex items-center gap-1 shrink-0">
                      {tracks.length > 1 && !isPrimary && (
                        <button
                          type="button"
                          onClick={() => onSelectSecondaryTrack(isSecondary ? null : track.id)}
                          className={`rounded-md px-2 py-1 text-xs transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                            isSecondary
                              ? 'bg-[#E5A93C]/20 text-[#E5A93C]'
                              : 'text-[#9CA3AF] hover:bg-white/8 hover:text-white'
                          }`}
                        >
                          {isSecondary ? '取消双语' : '设为副轨'}
                        </button>
                      )}
                      {isPrimary && <Check className="w-4 h-4 text-[#E5A93C] mx-1.5" />}
                      {track.id.startsWith('sub-') && !track.url?.startsWith('/samples/') && (
                        <button
                          type="button"
                          onClick={() => onRemoveTrack(track.id)}
                          aria-label={`移除字幕 ${track.label}`}
                          className="flex h-8 w-8 items-center justify-center rounded-md text-[#6B7280] hover:bg-white/8 hover:text-rose-400 transition-colors cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Timing & Visual styling */}
          <div className="space-y-5">
            <h3 className="text-xs font-medium text-[#9CA3AF]">同步与显示</h3>

            {/* Offset */}
            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="text-sm text-[#E5E7EB]">时间偏移</div>
                <div className="text-xs text-[#6B7280]">微调音画字幕同步</div>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => onChangeStyle({offsetSeconds: Math.max(-10, Number((style.offsetSeconds - 0.5).toFixed(1)))})}
                  aria-label="提前 0.5 秒"
                  className="flex h-8 w-8 items-center justify-center rounded-lg bg-white/6 text-[#E5E7EB] hover:bg-white/12 transition-colors cursor-pointer"
                >
                  <Minus className="w-3.5 h-3.5" />
                </button>
                <span className="font-mono-num w-14 text-center text-xs text-[#F1F2F4]">
                  {style.offsetSeconds > 0 ? `+${style.offsetSeconds.toFixed(1)}s` : `${style.offsetSeconds.toFixed(1)}s`}
                </span>
                <button
                  type="button"
                  onClick={() => onChangeStyle({offsetSeconds: Math.min(10, Number((style.offsetSeconds + 0.5).toFixed(1)))})}
                  aria-label="延后 0.5 秒"
                  className="flex h-8 w-8 items-center justify-center rounded-lg bg-white/6 text-[#E5E7EB] hover:bg-white/12 transition-colors cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
                {style.offsetSeconds !== 0 && (
                  <button
                    type="button"
                    onClick={() => onChangeStyle({offsetSeconds: 0})}
                    aria-label="重置偏移"
                    className="flex h-8 w-8 items-center justify-center rounded-lg text-[#9CA3AF] hover:bg-white/8 hover:text-white transition-colors cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>

            {/* Font size */}
            <div>
              <div className="flex items-center justify-between text-sm mb-2">
                <span className="text-[#E5E7EB]">字号大小</span>
                <span className="font-mono-num text-xs text-[#9CA3AF]">{style.fontSize} px</span>
              </div>
              <input
                type="range"
                min={14}
                max={34}
                step={1}
                value={style.fontSize}
                onChange={(e) => onChangeStyle({fontSize: Number(e.target.value)})}
                className="cinema-slider w-full"
              />
            </div>

            {/* Background opacity */}
            <div>
              <div className="flex items-center justify-between text-sm mb-2">
                <span className="text-[#E5E7EB]">字幕底色浓度</span>
                <span className="font-mono-num text-xs text-[#9CA3AF]">{Math.round(style.bgOpacity * 100)}%</span>
              </div>
              <input
                type="range"
                min={0}
                max={0.9}
                step={0.05}
                value={style.bgOpacity}
                onChange={(e) => onChangeStyle({bgOpacity: Number(e.target.value)})}
                className="cinema-slider w-full"
              />
            </div>
          </div>

          {/* Interactive Cue Timeline */}
          {activeTrack && activeTrack.cues.length > 0 && (
            <div>
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-xs font-medium text-[#9CA3AF]">点击台词跳转</h3>
                <span className="font-mono-num text-xs text-[#6B7280]">{activeTrack.cues.length} 句</span>
              </div>
              <div className="space-y-1">
                {activeTrack.cues.map((cue) => {
                  const isActive = adjustedTime >= cue.start && adjustedTime <= cue.end;
                  return (
                    <button
                      key={cue.id}
                      type="button"
                      onClick={() => onSeekToCue(Math.max(0, cue.start + style.offsetSeconds))}
                      className={`flex w-full items-start gap-3 rounded-lg px-3 py-2 text-left transition-colors cursor-pointer ${
                        isActive ? 'bg-[#E5A93C]/12 text-[#F7EFE0]' : 'text-[#9CA3AF] hover:bg-white/[0.04] hover:text-[#E5E7EB]'
                      }`}
                    >
                      <span
                        className={`font-mono-num text-xs pt-0.5 shrink-0 ${
                          isActive ? 'text-[#E5A93C]' : 'text-[#6B7280]'
                        }`}
                      >
                        {formatTime(cue.start)}
                      </span>
                      <span className="text-sm leading-relaxed whitespace-pre-line">{cue.text}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </aside>
    </div>
  );
};
