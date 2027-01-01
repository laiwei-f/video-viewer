import React, {useEffect, useRef, useState} from 'react';
import {
  AudioLines,
  CheckCircle2,
  Copy,
  FolderOpen,
  Loader2,
  RefreshCw,
  X,
} from 'lucide-react';
import type {VideoItem} from '../types/media';
import {extractWavInBrowser, triggerBlobDownload} from '../utils/audioExtractor';
import {formatTime} from '../utils/format';
import {
  type AudioExtractFormat,
  type AudioExtractProgress,
  extractAudioDesktop,
  getBilibiliToolStatus,
  isTauriEnv,
  listenAudioExtractProgress,
  openLocalFolder,
  pickDirectoryDialog,
  pickExecutableDialog,
} from '../utils/tauriBridge';

const BILI_TOOLS_KEY = 'purereel_bili_tools_v1';
const FFMPEG_RELEASE_URL = 'https://www.gyan.dev/ffmpeg/builds/';

interface SharedToolPrefs {
  customYtDlp?: string;
  customFfmpeg?: string;
  downloadDir?: string;
  audioOutputDir?: string;
}

function loadToolPrefs(): SharedToolPrefs {
  try {
    const raw = localStorage.getItem(BILI_TOOLS_KEY);
    return raw ? (JSON.parse(raw) as SharedToolPrefs) : {};
  } catch {
    return {};
  }
}

function saveToolPrefs(prefs: SharedToolPrefs) {
  try {
    localStorage.setItem(BILI_TOOLS_KEY, JSON.stringify(prefs));
    window.dispatchEvent(new CustomEvent('purereel:bili-prefs-changed', {detail: prefs}));
  } catch {
    // ignore
  }
}

const DESKTOP_FORMATS: {value: AudioExtractFormat; label: string; desc: string}[] = [
  {value: 'copy', label: '原音轨直出 (M4A)', desc: '最快 · 不重编码 · 零额外损失'},
  {value: 'flac', label: 'FLAC 无损', desc: '无损压缩 · 适合收藏'},
  {value: 'wav', label: 'WAV 无损 (PCM)', desc: '通用无损 · 体积较大'},
  {value: 'mp3', label: 'MP3 (320kbps)', desc: '兼容性最佳'},
  {value: 'm4a', label: 'AAC / M4A (256kbps)', desc: '兼顾音质与体积'},
];

export interface ExtractAudioRange {
  start: number;
  end: number;
  label?: string;
}

interface ExtractAudioModalProps {
  open: boolean;
  item: VideoItem | null;
  resolvedSrc: string | null;
  localFile?: File | null;
  duration: number;
  initialRange?: ExtractAudioRange | null;
  onClose: () => void;
  onNotify: (msg: string) => void;
}

export const ExtractAudioModal: React.FC<ExtractAudioModalProps> = ({
  open,
  item,
  resolvedSrc,
  localFile,
  duration,
  initialRange,
  onClose,
  onNotify,
}) => {
  const isTauri = isTauriEnv();
  const [format, setFormat] = useState<AudioExtractFormat>('copy');
  const [scope, setScope] = useState<'full' | 'range'>(initialRange ? 'range' : 'full');
  const [startSec, setStartSec] = useState<string>(initialRange ? initialRange.start.toFixed(1) : '0');
  const [endSec, setEndSec] = useState<string>(
    initialRange ? initialRange.end.toFixed(1) : duration > 0 ? duration.toFixed(1) : ''
  );

  const [toolPrefs, setToolPrefs] = useState<SharedToolPrefs>(loadToolPrefs);
  const [ffmpegPath, setFfmpegPath] = useState<string | null>(null);
  const [defaultDir, setDefaultDir] = useState<string>('');
  const [checkingTool, setCheckingTool] = useState(false);

  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<number>(0);
  const [statusText, setStatusText] = useState<string>('');
  const [donePath, setDonePath] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const taskIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setDonePath(null);
    setStatusText('');
    setProgress(0);
    setBusy(false);
    if (initialRange) {
      setScope('range');
      setStartSec(Math.max(0, initialRange.start).toFixed(1));
      setEndSec(Math.max(0, initialRange.end).toFixed(1));
    } else {
      setScope('full');
      setStartSec('0');
      setEndSec(duration > 0 ? duration.toFixed(1) : '');
    }
  }, [open, initialRange, duration]);

  const refreshFfmpeg = async (override?: SharedToolPrefs) => {
    if (!isTauri) return;
    setCheckingTool(true);
    const cfg = override ?? toolPrefs;
    try {
      const status = await getBilibiliToolStatus(cfg.customYtDlp, cfg.customFfmpeg);
      setFfmpegPath(status?.ffmpegPath || null);
      setDefaultDir(status?.defaultDownloadDir || '');
    } catch {
      setFfmpegPath(null);
    } finally {
      setCheckingTool(false);
    }
  };

  useEffect(() => {
    if (open && isTauri) {
      refreshFfmpeg();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, isTauri]);

  useEffect(() => {
    if (!open || !isTauri) return;
    let unlisten: (() => void) | undefined;
    listenAudioExtractProgress((prog: AudioExtractProgress) => {
      if (taskIdRef.current && prog.taskId !== taskIdRef.current) return;
      setProgress(prog.percent);
      if (prog.status === 'done') {
        taskIdRef.current = null;
        setBusy(false);
        setDonePath(prog.outputPath || '已完成');
        setStatusText('提取完成');
        onNotify('音频提取完成');
      } else if (prog.status === 'error') {
        taskIdRef.current = null;
        setBusy(false);
        setError(prog.message || '音频提取失败');
        setStatusText('');
      } else {
        setStatusText(prog.message || '正在提取音轨…');
      }
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
    };
  }, [open, isTauri, onNotify]);

  if (!open || !item) return null;

  const canUseDesktopFfmpeg = isTauri && Boolean(item.localPath);
  const outputDir = toolPrefs.audioOutputDir || defaultDir;

  const handlePickFfmpeg = async () => {
    const picked = await pickExecutableDialog('选择 ffmpeg.exe');
    if (!picked) return;
    const next = {...toolPrefs, customFfmpeg: picked};
    setToolPrefs(next);
    saveToolPrefs(next);
    refreshFfmpeg(next);
  };

  const handlePickOutputDir = async () => {
    const picked = await pickDirectoryDialog('选择音频导出目录');
    if (!picked) return;
    const next = {...toolPrefs, audioOutputDir: picked};
    setToolPrefs(next);
    saveToolPrefs(next);
  };

  const handleCopyUrl = async (url: string, label: string) => {
    try {
      await navigator.clipboard.writeText(url);
      onNotify(`已复制 ${label}`);
    } catch {
      onNotify(`复制失败：${url}`);
    }
  };

  const handleStartExtract = async () => {
    setError(null);
    setDonePath(null);

    let parsedStart: number | undefined;
    let parsedEnd: number | undefined;
    if (scope === 'range') {
      parsedStart = Number(startSec);
      parsedEnd = Number(endSec);
      if (!Number.isFinite(parsedStart) || parsedStart < 0) {
        setError('请输入有效的开始秒数');
        return;
      }
      if (!Number.isFinite(parsedEnd) || parsedEnd <= parsedStart + 0.1) {
        setError('结束时间必须大于开始时间');
        return;
      }
    }

    // 1. Desktop local file path → external ffmpeg (lossless copy / MP3 / FLAC / WAV)
    if (canUseDesktopFfmpeg && item.localPath) {
      if (!ffmpegPath) {
        setError('请先配置外置 ffmpeg.exe 路径');
        return;
      }
      const taskId = `audio-${Date.now()}`;
      taskIdRef.current = taskId;
      setBusy(true);
      setProgress(0);
      setStatusText('正在启动 ffmpeg…');
      try {
        await extractAudioDesktop({
          taskId,
          inputPath: item.localPath,
          outputFormat: format,
          outputDir: outputDir || undefined,
          startSec: parsedStart,
          endSec: parsedEnd,
          totalDuration: duration > 0 ? duration : item.duration,
          customFfmpeg: toolPrefs.customFfmpeg,
        });
      } catch (err) {
        taskIdRef.current = null;
        setBusy(false);
        setError(err instanceof Error ? err.message : String(err));
      }
      return;
    }

    // 2. Web browser / sample / cached / blob → client-side lossless PCM WAV extraction
    setBusy(true);
    setProgress(10);
    setStatusText('准备读取音频…');
    try {
      const result = await extractWavInBrowser(
        {
          file: localFile || undefined,
          url: localFile ? undefined : resolvedSrc || item.src,
          title: item.title,
        },
        {
          startSec: parsedStart,
          endSec: parsedEnd,
          onProgress: (pct, stage) => {
            setProgress(pct);
            setStatusText(stage);
          },
        }
      );
      triggerBlobDownload(result.blob, result.fileName);
      setDonePath(result.fileName);
      onNotify(`已提取并保存音频：${result.fileName}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '音频提取失败');
    } finally {
      setBusy(false);
    }
  };

  const handleOpenDoneFolder = () => {
    if (!donePath || !isTauri) return;
    const dir = donePath.replace(/[/\\][^/\\]+$/, '');
    if (dir && dir !== donePath) {
      openLocalFolder(dir).catch(() => {});
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-label="提取音频"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-2xl bg-[#121418] border border-white/10 p-6 shadow-2xl max-h-[90vh] overflow-y-auto subtle-scroll"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <AudioLines className="w-5 h-5 text-[#E5A93C]" aria-hidden="true" />
            <h2 className="text-lg font-semibold text-[#F1F2F4]">提取音频</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            className="flex h-9 w-9 items-center justify-center rounded-lg text-[#9CA3AF] hover:bg-white/8 hover:text-white transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Source summary */}
        <div className="mt-4 rounded-xl bg-[#0A0B0D] border border-white/6 px-4 py-3">
          <div className="truncate text-sm font-medium text-[#F1F2F4]">{item.title}</div>
          <div className="mt-1 text-xs text-[#8C93A0]">
            {item.format}
            {duration > 0 && (
              <>
                <span className="mx-1.5" aria-hidden="true">·</span>
                <span className="font-mono-num">{formatTime(duration)}</span>
              </>
            )}
            <span className="mx-1.5" aria-hidden="true">·</span>
            <span>{canUseDesktopFfmpeg ? '桌面端 ffmpeg 无损提取' : '本地浏览器 PCM WAV 提取'}</span>
          </div>
        </div>

        {/* Scope selector: Full vs Time Range */}
        <div className="mt-4 space-y-2.5">
          <div className="text-xs font-medium text-[#9CA3AF]">提取范围</div>
          <div className="grid grid-cols-2 gap-1 rounded-xl bg-[#0A0B0D] p-1 border border-white/6">
            <button
              type="button"
              onClick={() => setScope('full')}
              className={`rounded-lg py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                scope === 'full' ? 'bg-[#1E222A] text-[#F1F2F4]' : 'text-[#8C93A0] hover:text-white'
              }`}
            >
              完整视频
            </button>
            <button
              type="button"
              onClick={() => setScope('range')}
              className={`rounded-lg py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                scope === 'range' ? 'bg-[#1E222A] text-[#F1F2F4]' : 'text-[#8C93A0] hover:text-white'
              }`}
            >
              指定时间段
            </button>
          </div>

          {scope === 'range' && (
            <div className="grid grid-cols-2 gap-3 pt-1">
              <label className="space-y-1 text-xs text-[#8C93A0]">
                <span>开始时间（秒）</span>
                <input
                  type="number"
                  min={0}
                  step={0.5}
                  value={startSec}
                  onChange={(e) => setStartSec(e.target.value)}
                  className="font-mono-num h-9 w-full rounded-lg border border-white/12 bg-[#0A0B0D] px-3 text-sm text-[#F1F2F4] focus:border-[#E5A93C]/70 focus:outline-none"
                />
              </label>
              <label className="space-y-1 text-xs text-[#8C93A0]">
                <span>结束时间（秒）</span>
                <input
                  type="number"
                  min={0}
                  step={0.5}
                  value={endSec}
                  onChange={(e) => setEndSec(e.target.value)}
                  className="font-mono-num h-9 w-full rounded-lg border border-white/12 bg-[#0A0B0D] px-3 text-sm text-[#F1F2F4] focus:border-[#E5A93C]/70 focus:outline-none"
                />
              </label>
            </div>
          )}
        </div>

        {/* Format & tool config */}
        {canUseDesktopFfmpeg ? (
          <div className="mt-4 space-y-3">
            <div>
              <label htmlFor="extract-format" className="block text-xs font-medium text-[#9CA3AF] mb-1.5">
                输出格式
              </label>
              <select
                id="extract-format"
                value={format}
                onChange={(e) => setFormat(e.target.value as AudioExtractFormat)}
                className="h-10 w-full rounded-xl border border-white/12 bg-[#0A0B0D] px-3 text-sm text-[#F1F2F4] focus:border-[#E5A93C]/70 focus:outline-none"
              >
                {DESKTOP_FORMATS.map((f) => (
                  <option key={f.value} value={f.value}>
                    {f.label} — {f.desc}
                  </option>
                ))}
              </select>
            </div>

            <div className="rounded-xl border border-white/8 bg-[#0A0B0D] p-3 text-xs space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <span className="text-[#8C93A0]">外置 ffmpeg：</span>
                  {ffmpegPath ? (
                    <span className="text-emerald-400">已就绪</span>
                  ) : (
                    <span className="text-amber-300">未检测到</span>
                  )}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {!ffmpegPath && (
                    <button
                      type="button"
                      onClick={() => handleCopyUrl(FFMPEG_RELEASE_URL, 'ffmpeg 下载地址')}
                      className="inline-flex items-center gap-1 text-[#9CA3AF] hover:text-[#E5A93C] cursor-pointer"
                    >
                      <Copy className="w-3 h-3" aria-hidden="true" />
                      <span>复制链接</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handlePickFfmpeg}
                    className="text-[#E5A93C] hover:underline cursor-pointer"
                  >
                    {ffmpegPath ? '更换' : '选择路径'}
                  </button>
                  <button
                    type="button"
                    onClick={() => refreshFfmpeg()}
                    disabled={checkingTool}
                    aria-label="重新检测 ffmpeg"
                    className="text-[#9CA3AF] hover:text-white cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${checkingTool ? 'animate-spin' : ''}`} />
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 border-t border-white/6 pt-2 text-[11px] text-[#6B7280]">
                <span className="truncate" title={outputDir || '与原视频同目录'}>
                  保存位置：{outputDir || '默认与原视频同目录'}
                </span>
                <button
                  type="button"
                  onClick={handlePickOutputDir}
                  className="shrink-0 text-[#9CA3AF] hover:text-[#E5A93C] cursor-pointer"
                >
                  更改目录
                </button>
              </div>
            </div>
          </div>
        ) : (
          <p className="mt-4 rounded-xl border border-white/6 bg-[#0A0B0D] px-3.5 py-2.5 text-xs leading-relaxed text-[#9CA3AF]">
            网页端将在本机浏览器内直接解码并导出无损 <span className="font-mono-num text-[#E5E7EB]">WAV (16-bit PCM)</span> 音频，无需上传服务器；超过 250MB 的大视频建议使用 Windows 桌面版搭配外置 <span className="font-mono-num text-[#E5E7EB]">ffmpeg.exe</span> 无损直出 M4A / FLAC / MP3。
          </p>
        )}

        {/* Progress / Done */}
        {(busy || donePath) && (
          <div className="mt-4 rounded-xl bg-white/[0.03] border border-white/8 p-3 space-y-2">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="inline-flex items-center gap-1.5 text-[#E5E7EB] min-w-0 truncate">
                {donePath ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                ) : (
                  <Loader2 className="w-4 h-4 animate-spin text-[#E5A93C] shrink-0" />
                )}
                <span className="truncate">{donePath ? `已保存：${donePath}` : statusText || '正在提取…'}</span>
              </span>
              <span className="font-mono-num text-[#9CA3AF] shrink-0">{Math.round(progress)}%</span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
              <div
                className="h-full bg-[#E5A93C] transition-all duration-150"
                style={{width: `${Math.max(2, Math.min(100, progress))}%`}}
              />
            </div>
            {donePath && isTauri && canUseDesktopFfmpeg && (
              <button
                type="button"
                onClick={handleOpenDoneFolder}
                className="inline-flex items-center gap-1.5 text-xs text-[#E5A93C] hover:underline cursor-pointer"
              >
                <FolderOpen className="w-3.5 h-3.5" aria-hidden="true" />
                <span>打开所在文件夹</span>
              </button>
            )}
          </div>
        )}

        {error && <p className="mt-3 text-xs text-rose-400 break-words">{error}</p>}

        <div className="mt-5 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="h-10 rounded-xl border border-white/12 px-4 text-xs font-medium text-[#D1D5DB] hover:bg-white/8 transition-colors cursor-pointer"
          >
            关闭
          </button>
          <button
            type="button"
            disabled={busy || (canUseDesktopFfmpeg && !ffmpegPath)}
            onClick={handleStartExtract}
            className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-[#E5A93C] px-5 text-xs font-semibold text-[#0A0B0D] hover:bg-[#F0B951] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
          >
            {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <AudioLines className="w-3.5 h-3.5" />}
            <span>{busy ? '提取中…' : '开始提取'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
