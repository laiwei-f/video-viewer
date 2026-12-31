import React, {useRef, useState} from 'react';
import {FileVideo, Link2, Subtitles, Upload, X} from 'lucide-react';
import type {SubtitleTrack} from '../types/media';
import {pickLocalFilesWithHandles, supportsFileSystemAccess} from '../utils/fileHandleStore';
import {detectVideoFormat, getDisplayTitleFromName} from '../utils/format';
import {readSubtitleFile} from '../utils/subtitleParser';
import {
  isTauriEnv,
  openNativeSubtitleDialog,
  openNativeVideoDialog,
  readLocalSubtitleFromPath,
} from '../utils/tauriBridge';

interface AddMediaModalProps {
  open: boolean;
  onClose: () => void;
  onAddLocalFiles: (
    files: File[],
    autoCacheOffline: boolean,
    subtitle?: SubtitleTrack,
    handles?: Array<FileSystemFileHandle | undefined>
  ) => void;
  onAddLocalPaths: (paths: string[], subtitle?: SubtitleTrack) => void;
  onAddStreamUrl: (url: string, title: string, subtitle?: SubtitleTrack) => void;
}

export const AddMediaModal: React.FC<AddMediaModalProps> = ({
  open,
  onClose,
  onAddLocalFiles,
  onAddLocalPaths,
  onAddStreamUrl,
}) => {
  const [tab, setTab] = useState<'local' | 'url'>('local');
  const [streamUrl, setStreamUrl] = useState('');
  const [streamTitle, setStreamTitle] = useState('');
  const [autoCache, setAutoCache] = useState(false); // Zero-copy by default!
  const [attachedSub, setAttachedSub] = useState<SubtitleTrack | undefined>();
  const [formError, setFormError] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const subInputRef = useRef<HTMLInputElement>(null);
  const isTauri = isTauriEnv();

  if (!open) return null;

  const resetAndClose = () => {
    setFormError(null);
    setStreamUrl('');
    setStreamTitle('');
    setAttachedSub(undefined);
    onClose();
  };

  const handleOpenLocalPicker = async () => {
    // 1. Inside Windows EXE (Tauri v2): native OS dialog returns real disk paths (zero-copy)
    if (isTauri) {
      try {
        const paths = await openNativeVideoDialog();
        if (paths && paths.length > 0) {
          onAddLocalPaths(paths, attachedSub);
          resetAndClose();
        }
      } catch {
        setFormError('无法打开系统文件选择对话框。');
      }
      return;
    }

    // 2. Desktop Chromium: File System Access API stores lightweight FileHandle (zero-copy)
    if (supportsFileSystemAccess()) {
      try {
        const entries = await pickLocalFilesWithHandles();
        if (entries.length > 0) {
          onAddLocalFiles(
            entries.map((e) => e.file),
            autoCache,
            attachedSub,
            entries.map((e) => e.handle)
          );
          resetAndClose();
        }
        return;
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        // Fallback to standard file input below if blocked (e.g. iframe policy)
      }
    }

    // 3. Fallback standard file input
    fileInputRef.current?.click();
  };

  const handleVideoFiles = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    if (files.length > 0) {
      onAddLocalFiles(files, autoCache, attachedSub);
      resetAndClose();
    }
    e.target.value = '';
  };

  const handleSubtitleButtonClick = async () => {
    if (isTauri) {
      try {
        const subPath = await openNativeSubtitleDialog();
        if (!subPath) return;
        const track = await readLocalSubtitleFromPath(subPath);
        setAttachedSub(track);
        setFormError(null);
      } catch {
        setFormError('字幕文件解析失败，请确认格式为 SRT / VTT / ASS。');
      }
      return;
    }
    subInputRef.current?.click();
  };

  const handleSubtitleAttach = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const track = await readSubtitleFile(file);
      setAttachedSub(track);
      setFormError(null);
    } catch {
      setFormError('字幕文件解析失败，请确认格式为 SRT / VTT / ASS。');
    }
    e.target.value = '';
  };

  const handleUrlSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = streamUrl.trim();
    if (!trimmed) {
      setFormError('请输入有效的视频或串流地址。');
      return;
    }
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        setFormError('仅支持 HTTP 或 HTTPS 视频链接。');
        return;
      }
    } catch {
      setFormError('链接格式不正确，请包含 https:// 前缀。');
      return;
    }
    const title = streamTitle.trim() || getDisplayTitleFromName(trimmed);
    onAddStreamUrl(trimmed, title, attachedSub);
    resetAndClose();
  };

  const detectedFormat = streamUrl.trim() ? detectVideoFormat(streamUrl.trim()) : null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-label="导入视频或串流"
      onClick={resetAndClose}
    >
      <div
        className="w-full max-w-lg rounded-2xl bg-[#121418] border border-white/10 p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-4">
          <h2 className="text-lg font-semibold text-[#F1F2F4]">导入视频</h2>
          <button
            type="button"
            onClick={resetAndClose}
            aria-label="关闭导入窗口"
            className="flex h-9 w-9 items-center justify-center rounded-lg text-[#9CA3AF] hover:bg-white/8 hover:text-white transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="mt-5 grid grid-cols-2 gap-1 rounded-xl bg-[#0A0B0D] p-1 border border-white/6">
          <button
            type="button"
            onClick={() => {
              setTab('local');
              setFormError(null);
            }}
            className={`inline-flex items-center justify-center gap-2 rounded-lg py-2 text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              tab === 'local' ? 'bg-[#1A1D24] text-[#F1F2F4]' : 'text-[#9CA3AF] hover:text-white'
            }`}
          >
            <FileVideo className="w-4 h-4" aria-hidden="true" />
            <span>本地文件</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setTab('url');
              setFormError(null);
            }}
            className={`inline-flex items-center justify-center gap-2 rounded-lg py-2 text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              tab === 'url' ? 'bg-[#1A1D24] text-[#F1F2F4]' : 'text-[#9CA3AF] hover:text-white'
            }`}
          >
            <Link2 className="w-4 h-4" aria-hidden="true" />
            <span>网络串流链接</span>
          </button>
        </div>

        <input
          ref={subInputRef}
          type="file"
          accept=".srt,.vtt,.ass,.ssa"
          onChange={handleSubtitleAttach}
          className="hidden"
        />

        {tab === 'local' ? (
          <div className="mt-5 space-y-4">
            <input
              ref={fileInputRef}
              type="file"
              accept="video/*,.mp4,.webm,.mov,.m4v,.mkv,.flv,.ts,.ogv,.ogg,.avi,.m3u8"
              multiple
              onChange={handleVideoFiles}
              className="hidden"
            />
            <button
              type="button"
              onClick={handleOpenLocalPicker}
              className="flex w-full flex-col items-center justify-center gap-2.5 rounded-xl border border-dashed border-white/18 bg-white/[0.025] px-6 py-10 text-center hover:border-[#E5A93C]/60 hover:bg-[#E5A93C]/[0.05] transition-colors cursor-pointer"
            >
              <Upload className="w-6 h-6 text-[#E5A93C]" aria-hidden="true" />
              <div className="text-sm font-medium text-[#F1F2F4]">点击选择视频文件（也可直接拖入窗口）</div>
              <div className="text-xs text-[#6B7280]">
                仅记录地址与播放进度，不复制视频文件
              </div>
            </button>

            {!isTauri && (
              <label className="flex items-start gap-3 rounded-xl bg-white/[0.02] px-4 py-3 cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoCache}
                  onChange={(e) => setAutoCache(e.target.checked)}
                  className="mt-0.5 h-4 w-4 accent-[#E5A93C] cursor-pointer"
                />
                <span className="text-xs leading-relaxed text-[#9CA3AF]">
                  同时复制一份到浏览器离线缓存（默认关闭以节省空间；不勾选时仅记录引用与进度）
                </span>
              </label>
            )}
          </div>
        ) : (
          <form onSubmit={handleUrlSubmit} className="mt-5 space-y-4">
            <div>
              <label htmlFor="stream-url" className="block text-xs font-medium text-[#9CA3AF] mb-1.5">
                视频或流媒体地址
              </label>
              <input
                id="stream-url"
                type="url"
                value={streamUrl}
                onChange={(e) => setStreamUrl(e.target.value)}
                placeholder="https://example.com/movie.mp4 或 .m3u8 / .mpd / .flv"
                className="w-full rounded-xl bg-[#0A0B0D] border border-white/12 px-3.5 py-2.5 text-sm text-[#F1F2F4] placeholder:text-[#4B5563] focus:outline-none focus:border-[#E5A93C]/70"
              />
              {detectedFormat && detectedFormat !== 'UNKNOWN' && (
                <p className="mt-1.5 text-xs text-[#9CA3AF]">
                  识别格式：{detectedFormat}
                  {detectedFormat === 'HLS' && ' · 将通过 hls.js 自适应引擎播放'}
                  {detectedFormat === 'DASH' && ' · 将通过 dash.js 引擎播放'}
                  {(detectedFormat === 'FLV' || detectedFormat === 'TS') && ' · 将通过 mpegts.js 引擎解复用'}
                </p>
              )}
            </div>

            <div>
              <label htmlFor="stream-title" className="block text-xs font-medium text-[#9CA3AF] mb-1.5">
                标题（可选）
              </label>
              <input
                id="stream-title"
                type="text"
                value={streamTitle}
                onChange={(e) => setStreamTitle(e.target.value)}
                placeholder="留空则自动从文件名提取"
                className="w-full rounded-xl bg-[#0A0B0D] border border-white/12 px-3.5 py-2.5 text-sm text-[#F1F2F4] placeholder:text-[#4B5563] focus:outline-none focus:border-[#E5A93C]/70"
              />
            </div>

            <button
              type="submit"
              className="w-full rounded-xl bg-[#E5A93C] py-2.5 text-sm font-semibold text-[#0A0B0D] hover:bg-[#F0B951] transition-colors cursor-pointer"
            >
              加入并播放
            </button>
          </form>
        )}

        <div className="mt-4 flex items-center justify-between gap-3 border-t border-white/8 pt-4">
          <button
            type="button"
            onClick={handleSubtitleButtonClick}
            className="inline-flex items-center gap-2 text-xs text-[#D1D5DB] hover:text-white transition-colors cursor-pointer"
          >
            <Subtitles className="w-4 h-4 text-[#9CA3AF]" aria-hidden="true" />
            <span>{attachedSub ? `已附加字幕：${attachedSub.label}` : '可选：同时附加外挂字幕 (.srt/.vtt/.ass)'}</span>
          </button>
          {attachedSub && (
            <button
              type="button"
              onClick={() => setAttachedSub(undefined)}
              className="text-xs text-[#6B7280] hover:text-rose-400 cursor-pointer"
            >
              移除
            </button>
          )}
        </div>

        {formError && <p className="mt-3 text-xs text-rose-400">{formError}</p>}
      </div>
    </div>
  );
};
