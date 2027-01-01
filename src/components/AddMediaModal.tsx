import React, {useEffect, useRef, useState} from 'react';
import {
  CheckCircle2,
  Copy,
  Download,
  FileVideo,
  FolderOpen,
  Link2,
  Loader2,
  Play,
  RefreshCw,
  Subtitles,
  Tv,
  Upload,
  X,
} from 'lucide-react';
import type {DownloadTask, SubtitleTrack} from '../types/media';
import {pickLocalFilesWithHandles, supportsFileSystemAccess} from '../utils/fileHandleStore';
import {detectVideoFormat, formatBytes, formatTime, getDisplayTitleFromName} from '../utils/format';
import {readSubtitleFile} from '../utils/subtitleParser';
import {
  type BiliCookieSource,
  type BilibiliVideoInfo,
  downloadYtDlpToAppDir,
  type ExternalToolStatus,
  getBilibiliToolStatus,
  isTauriEnv,
  listenYtDlpDownloadProgress,
  openLocalFolder,
  openNativeSubtitleDialog,
  openNativeVideoDialog,
  parseBilibiliVideo,
  pickCookiesFileDialog,
  pickDirectoryDialog,
  pickExecutableDialog,
  readLocalSubtitleFromPath,
  type ToolDownloadProgress,
} from '../utils/tauriBridge';

const BILI_TOOLS_KEY = 'purereel_bili_tools_v1';
const YT_DLP_RELEASE_URL = 'https://github.com/yt-dlp/yt-dlp/releases/latest';
const FFMPEG_RELEASE_URL = 'https://www.gyan.dev/ffmpeg/builds/';

interface BiliToolPrefs {
  customYtDlp?: string;
  customFfmpeg?: string;
  downloadDir?: string;
  cookiesSource?: BiliCookieSource;
  cookiesFile?: string;
}

function resolveCookieArgs(prefs: BiliToolPrefs): {
  cookiesBrowser?: string;
  cookiesFile?: string;
} {
  if (
    prefs.cookiesSource === 'firefox' ||
    prefs.cookiesSource === 'edge' ||
    prefs.cookiesSource === 'chrome'
  ) {
    return {cookiesBrowser: prefs.cookiesSource};
  }
  if (prefs.cookiesSource === 'cookies_file' && prefs.cookiesFile?.trim()) {
    return {cookiesFile: prefs.cookiesFile.trim()};
  }
  return {};
}

function loadBiliPrefs(): BiliToolPrefs {
  try {
    const raw = localStorage.getItem(BILI_TOOLS_KEY);
    return raw ? (JSON.parse(raw) as BiliToolPrefs) : {};
  } catch {
    return {};
  }
}

function saveBiliPrefs(prefs: BiliToolPrefs) {
  try {
    localStorage.setItem(BILI_TOOLS_KEY, JSON.stringify(prefs));
    window.dispatchEvent(new CustomEvent('purereel:bili-prefs-changed', {detail: prefs}));
  } catch {
    // ignore
  }
}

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
  onAddStreamUrl: (
    url: string,
    title: string,
    subtitle?: SubtitleTrack,
    poster?: string,
    duration?: number,
    meta?: {sourceUrl?: string; isBilibili?: boolean; remoteCoverUrl?: string}
  ) => void;
  onAddFolder?: () => void;
  downloadTasks?: DownloadTask[];
  onStartBiliDownload?: (params: {
    inputUrl: string;
    title: string;
    coverUrl?: string;
    formatId?: string;
    qualityLabel?: string;
    isAudioOnly?: boolean;
    outputDir?: string;
    customYtDlp?: string;
    customFfmpeg?: string;
    cookiesBrowser?: string;
    cookiesFile?: string;
    subtitle?: SubtitleTrack;
  }) => Promise<string>;
  onOpenDownloads?: () => void;
  onNotify?: (msg: string) => void;
}

export const AddMediaModal: React.FC<AddMediaModalProps> = ({
  open,
  onClose,
  onAddLocalFiles,
  onAddLocalPaths,
  onAddStreamUrl,
  onAddFolder,
  downloadTasks = [],
  onStartBiliDownload,
  onOpenDownloads,
  onNotify,
}) => {
  const [tab, setTab] = useState<'local' | 'url' | 'bilibili'>('local');
  const [streamUrl, setStreamUrl] = useState('');
  const [streamTitle, setStreamTitle] = useState('');
  const [autoCache, setAutoCache] = useState(false); // Zero-copy by default!
  const [scriptCopied, setScriptCopied] = useState(false);
  const [attachedSub, setAttachedSub] = useState<SubtitleTrack | undefined>();
  const [formError, setFormError] = useState<string | null>(null);

  // Bilibili desktop state
  const [biliPrefs, setBiliPrefs] = useState<BiliToolPrefs>(loadBiliPrefs);
  const [toolStatus, setToolStatus] = useState<ExternalToolStatus | null>(null);
  const [checkingTools, setCheckingTools] = useState(false);
  const [ytDlpDownloading, setYtDlpDownloading] = useState(false);
  const [ytDlpProgress, setYtDlpProgress] = useState<ToolDownloadProgress | null>(null);
  const [biliInput, setBiliInput] = useState('');
  const [parsingBili, setParsingBili] = useState(false);
  const [biliInfo, setBiliInfo] = useState<BilibiliVideoInfo | null>(null);
  const [selectedFormatId, setSelectedFormatId] = useState('');
  const [lastTaskId, setLastTaskId] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const subInputRef = useRef<HTMLInputElement>(null);
  const isTauri = isTauriEnv();

  const refreshToolStatus = async (override?: BiliToolPrefs) => {
    if (!isTauri) return;
    setCheckingTools(true);
    const cfg = override ?? biliPrefs;
    try {
      const status = await getBilibiliToolStatus(
        cfg.customYtDlp,
        cfg.customFfmpeg,
        cfg.cookiesSource === 'cookies_file' ? cfg.cookiesFile : undefined
      );
      setToolStatus(status);
    } catch {
      setToolStatus(null);
    } finally {
      setCheckingTools(false);
    }
  };

  useEffect(() => {
    if (open && tab === 'bilibili' && isTauri) {
      refreshToolStatus();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, tab, isTauri]);

  useEffect(() => {
    if (!open || !isTauri) return;
    let unlisten: (() => void) | undefined;
    listenYtDlpDownloadProgress((prog) => {
      setYtDlpProgress(prog);
      if (prog.status === 'error') {
        setYtDlpDownloading(false);
        setFormError(prog.message || '下载 yt-dlp.exe 失败');
      }
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
    };
  }, [open, isTauri]);

  const handleDownloadCompanionScript = async () => {
    try {
      const res = await fetch('/purereel-companion.user.js');
      if (!res.ok) throw new Error('脚本文件读取失败');
      const text = await res.text();
      const blob = new Blob([text], {type: 'text/javascript;charset=utf-8'});
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'purereel-companion.user.js';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      setFormError('导出油猴脚本失败，请重试。');
    }
  };

  const handleCopyCompanionScript = async () => {
    try {
      const res = await fetch('/purereel-companion.user.js');
      if (!res.ok) throw new Error('脚本文件读取失败');
      const text = await res.text();
      await navigator.clipboard.writeText(text);
      setScriptCopied(true);
      window.setTimeout(() => setScriptCopied(false), 2000);
    } catch {
      setFormError('复制脚本代码失败，请改用下载 .user.js 文件。');
    }
  };

  if (!open) return null;

  const resetAndClose = () => {
    setFormError(null);
    setStreamUrl('');
    setStreamTitle('');
    setAttachedSub(undefined);
    onClose();
  };

  const handleOpenLocalPicker = async () => {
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
      }
    }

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

  const handlePickTool = async (kind: 'yt-dlp' | 'ffmpeg') => {
    try {
      const selected = await pickExecutableDialog(
        kind === 'yt-dlp' ? '选择 yt-dlp.exe' : '选择 ffmpeg.exe'
      );
      if (!selected) return;
      const next: BiliToolPrefs = {
        ...biliPrefs,
        ...(kind === 'yt-dlp' ? {customYtDlp: selected} : {customFfmpeg: selected}),
      };
      setBiliPrefs(next);
      saveBiliPrefs(next);
      setFormError(null);
      refreshToolStatus(next);
    } catch {
      setFormError(`无法打开文件选择框，请将 ${kind}.exe 放在软件同目录后点「重检」。`);
    }
  };

  const handleDownloadYtDlp = async () => {
    if (ytDlpDownloading) return;
    setFormError(null);
    setYtDlpDownloading(true);
    setYtDlpProgress({
      status: 'starting',
      percent: 0,
      downloadedBytes: 0,
      message: '正在准备下载 yt-dlp.exe…',
    });
    try {
      const savedPath = await downloadYtDlpToAppDir();
      const next: BiliToolPrefs = {...biliPrefs, customYtDlp: undefined};
      setBiliPrefs(next);
      saveBiliPrefs(next);
      await refreshToolStatus(next);
      onNotify?.(`已下载 yt-dlp.exe 到软件目录：${savedPath}`);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    } finally {
      setYtDlpDownloading(false);
    }
  };

  const handlePickDownloadDir = async () => {
    const dir = await pickDirectoryDialog('选择 B 站视频下载保存目录');
    if (!dir) return;
    const next: BiliToolPrefs = {...biliPrefs, downloadDir: dir};
    setBiliPrefs(next);
    saveBiliPrefs(next);
  };

  const handleCopyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      onNotify?.(`已复制 ${label}`);
    } catch {
      onNotify?.(`复制失败：${text}`);
    }
  };

  const handleParseBili = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!biliInput.trim()) {
      setFormError('请先粘贴 B 站视频链接或 BV 号');
      return;
    }
    setFormError(null);
    setBiliInfo(null);
    setLastTaskId(null);
    setParsingBili(true);
    try {
      const ck = resolveCookieArgs(biliPrefs);
      const info = await parseBilibiliVideo(
        biliInput.trim(),
        biliPrefs.customYtDlp,
        biliPrefs.customFfmpeg,
        ck.cookiesBrowser,
        ck.cookiesFile
      );
      setBiliInfo(info);
      setSelectedFormatId(info.formats[0]?.formatId || '');
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    } finally {
      setParsingBili(false);
    }
  };

  const handlePlayBili = () => {
    if (!biliInfo?.streamUrl) {
      setFormError('未拿到可直接播放的直链流，请直接点击「下载到本地」后观看');
      return;
    }
    onAddStreamUrl(
      biliInfo.streamUrl,
      biliInfo.title,
      attachedSub,
      biliInfo.coverUrl || biliInfo.rawCoverUrl,
      biliInfo.duration,
      {
        sourceUrl: biliInfo.inputUrl,
        isBilibili: true,
        remoteCoverUrl: biliInfo.rawCoverUrl,
      }
    );
    onNotify?.(`正在播放 B 站视频：${biliInfo.title}`);
    resetAndClose();
  };

  const handleDownloadBili = async () => {
    if (!biliInfo || !onStartBiliDownload) return;
    setFormError(null);
    const chosenFmt = biliInfo.formats.find((f) => f.formatId === selectedFormatId) || biliInfo.formats[0];
    try {
      const ck = resolveCookieArgs(biliPrefs);
      const taskId = await onStartBiliDownload({
        inputUrl: biliInfo.inputUrl,
        title: biliInfo.title,
        coverUrl: biliInfo.coverUrl,
        formatId: selectedFormatId || undefined,
        qualityLabel: chosenFmt?.label,
        isAudioOnly: chosenFmt?.formatId.startsWith('audio:'),
        outputDir: biliPrefs.downloadDir || toolStatus?.defaultDownloadDir,
        customYtDlp: biliPrefs.customYtDlp,
        customFfmpeg: biliPrefs.customFfmpeg,
        cookiesBrowser: ck.cookiesBrowser,
        cookiesFile: ck.cookiesFile,
        subtitle: attachedSub,
      });
      setLastTaskId(taskId);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    }
  };

  const detectedFormat = streamUrl.trim() ? detectVideoFormat(streamUrl.trim()) : null;
  const activeDownloadDir = biliPrefs.downloadDir || toolStatus?.defaultDownloadDir || '';
  const dlProgress =
    (lastTaskId ? downloadTasks.find((t) => t.taskId === lastTaskId) : undefined) ||
    (biliInfo ? downloadTasks.find((t) => t.inputUrl === biliInfo.inputUrl) : undefined) ||
    null;
  const isDownloading =
    dlProgress !== null &&
    (dlProgress.status === 'starting' ||
      dlProgress.status === 'downloading' ||
      dlProgress.status === 'merging');

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-label="导入视频或串流"
      onClick={resetAndClose}
    >
      <div
        className="w-full max-w-xl rounded-2xl bg-[#121418] border border-white/10 p-6 shadow-2xl max-h-[90vh] overflow-y-auto subtle-scroll"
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

        <div className="mt-5 grid grid-cols-3 gap-1 rounded-xl bg-[#0A0B0D] p-1 border border-white/6">
          <button
            type="button"
            onClick={() => {
              setTab('local');
              setFormError(null);
            }}
            className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs sm:text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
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
            className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs sm:text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              tab === 'url' ? 'bg-[#1A1D24] text-[#F1F2F4]' : 'text-[#9CA3AF] hover:text-white'
            }`}
          >
            <Link2 className="w-4 h-4" aria-hidden="true" />
            <span>网络串流</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setTab('bilibili');
              setFormError(null);
            }}
            className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs sm:text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              tab === 'bilibili' ? 'bg-[#1A1D24] text-[#F1F2F4]' : 'text-[#9CA3AF] hover:text-white'
            }`}
          >
            <Tv className="w-4 h-4" aria-hidden="true" />
            <span>B站解析</span>
          </button>
        </div>

        <input
          ref={subInputRef}
          type="file"
          accept=".srt,.vtt,.ass,.ssa"
          onChange={handleSubtitleAttach}
          className="hidden"
        />

        {tab === 'local' && (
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

            {onAddFolder && (
              <button
                type="button"
                onClick={() => {
                  resetAndClose();
                  onAddFolder();
                }}
                className="flex w-full items-center justify-between gap-3 rounded-xl border border-white/10 bg-white/[0.025] px-4 py-3 text-left hover:border-[#E5A93C]/50 hover:bg-white/[0.045] transition-colors cursor-pointer"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <FolderOpen className="w-4.5 h-4.5 text-[#E5A93C] shrink-0" aria-hidden="true" />
                  <div className="min-w-0">
                    <div className="text-xs sm:text-sm font-medium text-[#F1F2F4]">导入整个文件夹</div>
                    <div className="text-[11px] text-[#6B7280]">
                      视频保持收纳在文件夹内，不会散开在媒体库
                    </div>
                  </div>
                </div>
                <span className="text-xs text-[#9CA3AF] shrink-0">选择目录 ›</span>
              </button>
            )}
          </div>
        )}

        {tab === 'url' && (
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

        {tab === 'bilibili' && (
          <div className="mt-5 space-y-4">
            {!isTauri ? (
              <div className="rounded-xl border border-white/8 bg-[#0A0B0D] p-5 space-y-2.5">
                <p className="text-sm font-medium text-[#F1F2F4]">
                  仅支持在 Windows 绿色桌面版（PureReel.exe）中使用
                </p>
                <p className="text-xs leading-relaxed text-[#9CA3AF]">
                  网页版受浏览器跨域和防盗链限制无法直接解析 B 站视频。请在桌面版中将外置{' '}
                  <span className="font-mono-num text-[#E5E7EB]">yt-dlp.exe</span>（可选搭配{' '}
                  <span className="font-mono-num text-[#E5E7EB]">ffmpeg.exe</span> 用于高清合并）放在软件同目录或{' '}
                  <span className="font-mono-num text-[#E5E7EB]">tools/</span> 文件夹中，即可粘贴公开 BV 号或链接直接播放与下载，主程序仍保持小巧体积。
                </p>
              </div>
            ) : (
              <>
                {/* External Tool Status (keeps EXE small) */}
                <div className="rounded-xl border border-white/8 bg-[#0A0B0D] p-3.5 space-y-2.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-[#D1D5DB]">外置解析组件（不打包进 EXE）</span>
                    <div className="flex items-center gap-1.5">
                      {toolStatus?.appDir && (
                        <button
                          type="button"
                          onClick={() => openLocalFolder(toolStatus.appDir)}
                          className="inline-flex items-center gap-1 text-[#9CA3AF] hover:text-[#F1F2F4] cursor-pointer"
                        >
                          <FolderOpen className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>打开软件目录</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => refreshToolStatus()}
                        disabled={checkingTools}
                        className="inline-flex items-center gap-1 text-[#9CA3AF] hover:text-[#E5A93C] cursor-pointer"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${checkingTools ? 'animate-spin' : ''}`} aria-hidden="true" />
                        <span>重检</span>
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/6 pt-2">
                    <div className="min-w-0" title={toolStatus?.ytDlpPath || biliPrefs.customYtDlp || undefined}>
                      <span className="text-[#8C93A0]">yt-dlp（必需）：</span>
                      {toolStatus?.ytDlpPath ? (
                        <span className="text-emerald-400">
                          已就绪{toolStatus.ytDlpVersion ? ` (${toolStatus.ytDlpVersion})` : ''}
                        </span>
                      ) : (
                        <span className="text-amber-300">未检测到</span>
                      )}
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {!toolStatus?.ytDlpPath && (
                        <>
                          <button
                            type="button"
                            disabled={ytDlpDownloading}
                            onClick={handleDownloadYtDlp}
                            className="inline-flex items-center gap-1 rounded-md bg-[#E5A93C] px-2.5 py-1 text-[11px] font-semibold text-[#0A0B0D] hover:bg-[#F0B951] disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer"
                          >
                            {ytDlpDownloading ? (
                              <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                            ) : (
                              <Download className="w-3 h-3" aria-hidden="true" />
                            )}
                            <span>{ytDlpDownloading ? '下载中…' : '一键下载'}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleCopyText(YT_DLP_RELEASE_URL, 'yt-dlp 下载地址')}
                            className="inline-flex items-center gap-1 text-[#9CA3AF] hover:text-[#E5A93C] cursor-pointer"
                          >
                            <Copy className="w-3 h-3" aria-hidden="true" />
                            <span>复制链接</span>
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        onClick={() => handlePickTool('yt-dlp')}
                        className="text-[#E5A93C] hover:underline cursor-pointer"
                      >
                        {toolStatus?.ytDlpPath ? '更换' : '选择路径'}
                      </button>
                    </div>
                  </div>

                  {!toolStatus?.ytDlpPath && ytDlpDownloading && ytDlpProgress && (
                    <div className="space-y-1.5 rounded-lg bg-white/[0.03] px-2.5 py-2">
                      <div className="flex items-center justify-between gap-2 text-[11px] text-[#D1D5DB]">
                        <span>
                          {ytDlpProgress.status === 'starting'
                            ? '正在连接 GitHub 官方发布源…'
                            : '正在下载 yt-dlp.exe 到软件目录…'}
                        </span>
                        <span className="font-mono-num text-[#9CA3AF] shrink-0">
                          {ytDlpProgress.totalBytes
                            ? `${Math.round(ytDlpProgress.percent)}% · ${formatBytes(ytDlpProgress.downloadedBytes)} / ${formatBytes(ytDlpProgress.totalBytes)}`
                            : formatBytes(ytDlpProgress.downloadedBytes)}
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                        <div
                          className="h-full bg-[#E5A93C] transition-all duration-150"
                          style={{
                            width: `${ytDlpProgress.totalBytes ? Math.max(4, Math.min(100, ytDlpProgress.percent)) : 28}%`,
                          }}
                        />
                      </div>
                    </div>
                  )}

                  {!toolStatus?.ytDlpPath && !ytDlpDownloading && (
                    <p className="rounded-lg bg-white/[0.03] px-2.5 py-2 text-[11px] leading-relaxed text-[#9CA3AF]">
                      {biliPrefs.customYtDlp ? (
                        <>
                          之前选择的路径已失效（<span className="font-mono-num break-all">{biliPrefs.customYtDlp}</span>），请点「一键下载」或重新「选择路径」。
                        </>
                      ) : (
                        <>
                          点「一键下载」可自动下载官方 <span className="font-mono-num text-[#E5E7EB]">yt-dlp.exe</span> 到软件目录
                          {toolStatus?.appDir ? (
                            <>（<span className="font-mono-num break-all">{toolStatus.appDir}</span>）</>
                          ) : null}
                          。若网络无法直连 GitHub，请手动下载 <span className="font-mono-num text-[#E5E7EB]">yt-dlp.exe</span> 后点「选择路径」。
                        </>
                      )}
                    </p>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0" title={toolStatus?.ffmpegPath || biliPrefs.customFfmpeg || undefined}>
                      <span className="text-[#8C93A0]">ffmpeg（可选，合并高清）：</span>
                      {toolStatus?.ffmpegPath ? (
                        <span className="text-emerald-400">已就绪</span>
                      ) : (
                        <span className="text-[#6B7280]">未检测到（将仅下载直链 MP4）</span>
                      )}
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {!toolStatus?.ffmpegPath && (
                        <button
                          type="button"
                          onClick={() => handleCopyText(FFMPEG_RELEASE_URL, 'ffmpeg 下载地址')}
                          className="inline-flex items-center gap-1 text-[#9CA3AF] hover:text-[#E5A93C] cursor-pointer"
                        >
                          <Copy className="w-3 h-3" aria-hidden="true" />
                          <span>复制官网链接</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handlePickTool('ffmpeg')}
                        className="text-[#9CA3AF] hover:text-[#F1F2F4] hover:underline cursor-pointer"
                      >
                        {toolStatus?.ffmpegPath ? '更换' : '选择路径'}
                      </button>
                    </div>
                  </div>

                  {/* Browser cookie source for unlocking browser-matched max quality */}
                  <div className="space-y-2 border-t border-white/6 pt-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0">
                        <span className="text-[#8C93A0]">画质登录态：</span>
                        {biliPrefs.cookiesSource === 'firefox' ||
                        biliPrefs.cookiesSource === 'edge' ||
                        biliPrefs.cookiesSource === 'chrome' ? (
                          <span className="text-emerald-400">
                            自动读取 {biliPrefs.cookiesSource === 'firefox' ? 'Firefox' : biliPrefs.cookiesSource === 'edge' ? 'Edge' : 'Chrome'}
                          </span>
                        ) : biliPrefs.cookiesSource === 'cookies_file' && biliPrefs.cookiesFile ? (
                          <span className="text-emerald-400" title={biliPrefs.cookiesFile}>
                            已选 cookies.txt
                          </span>
                        ) : toolStatus?.cookiesFilePath ? (
                          <span className="text-emerald-400" title={toolStatus.cookiesFilePath}>
                            已自动识别 cookies.txt
                          </span>
                        ) : (
                          <span className="text-[#9CA3AF]">游客模式（最高 1080P）</span>
                        )}
                      </div>
                      <select
                        aria-label="选择 B 站画质登录态来源"
                        value={biliPrefs.cookiesSource || 'none'}
                        onChange={(e) => {
                          const src = e.target.value as BiliCookieSource;
                          const next: BiliToolPrefs = {
                            ...biliPrefs,
                            cookiesSource: src,
                            ...(src === 'cookies_file' ? {} : {}),
                          };
                          setBiliPrefs(next);
                          saveBiliPrefs(next);
                          refreshToolStatus(next);
                        }}
                        className="h-7 rounded-md border border-white/12 bg-[#14171D] px-2 text-[11px] text-[#E5E7EB] focus:outline-none focus:border-[#E5A93C]/70 cursor-pointer"
                      >
                        <option value="none">不使用（游客 / 自动识别）</option>
                        <option value="cookies_file">使用 cookies.txt 文件（推荐）</option>
                        <option value="firefox">自动读取 Firefox</option>
                        <option value="edge">自动读取 Edge</option>
                        <option value="chrome">自动读取 Chrome</option>
                      </select>
                    </div>
                    {biliPrefs.cookiesSource === 'cookies_file' && (
                      <div className="flex items-center justify-between gap-2 rounded-lg bg-white/[0.03] px-2.5 py-1.5 text-[11px]">
                        <span
                          className="min-w-0 truncate font-mono-num text-[#9CA3AF]"
                          title={biliPrefs.cookiesFile || undefined}
                        >
                          {biliPrefs.cookiesFile || '尚未选择 cookies.txt'}
                        </span>
                        <div className="flex items-center gap-2 shrink-0">
                          {biliPrefs.cookiesFile && (
                            <button
                              type="button"
                              onClick={() => {
                                const next: BiliToolPrefs = {
                                  ...biliPrefs,
                                  cookiesFile: undefined,
                                };
                                setBiliPrefs(next);
                                saveBiliPrefs(next);
                                refreshToolStatus(next);
                              }}
                              className="text-[#9CA3AF] hover:text-rose-400 cursor-pointer"
                            >
                              清除
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={async () => {
                              const picked = await pickCookiesFileDialog('选择 B 站 cookies.txt 文件');
                              if (!picked) return;
                              const next: BiliToolPrefs = {
                                ...biliPrefs,
                                cookiesSource: 'cookies_file',
                                cookiesFile: picked,
                              };
                              setBiliPrefs(next);
                              saveBiliPrefs(next);
                              refreshToolStatus(next);
                            }}
                            className="text-[#E5A93C] hover:underline cursor-pointer"
                          >
                            选择文件
                          </button>
                        </div>
                      </div>
                    )}
                    <p className="text-[11px] leading-relaxed text-[#6B7280]">
                      启用后解析与下载将同步你浏览器账号/大会员的最高画质（1080P 高码率、1080P60、4K 等）。将 <span className="font-mono-num text-[#9CA3AF]">cookies.txt</span> 放入软件 <span className="font-mono-num text-[#9CA3AF]">data/</span> 目录也会自动识别。
                    </p>
                  </div>
                </div>

                {/* Parse Form */}
                <form onSubmit={handleParseBili} className="space-y-2.5">
                  <label htmlFor="bili-input" className="block text-xs font-medium text-[#9CA3AF]">
                    粘贴公开 B 站视频链接、b23.tv 短链或 BV / av 号
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      id="bili-input"
                      type="text"
                      value={biliInput}
                      onChange={(e) => setBiliInput(e.target.value)}
                      placeholder="例如 BV1xx411c7mD 或 https://www.bilibili.com/video/BV..."
                      className="h-10 flex-1 rounded-xl bg-[#0A0B0D] border border-white/12 px-3.5 text-sm text-[#F1F2F4] placeholder:text-[#4B5563] focus:outline-none focus:border-[#E5A93C]/70"
                    />
                    <button
                      type="submit"
                      disabled={parsingBili || !toolStatus?.ytDlpPath}
                      className="inline-flex h-10 items-center justify-center gap-1.5 rounded-xl bg-[#E5A93C] px-4 text-xs font-semibold text-[#0A0B0D] hover:bg-[#F0B951] disabled:opacity-45 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      {parsingBili ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
                      <span>{parsingBili ? '解析中' : '解析'}</span>
                    </button>
                  </div>
                </form>

                {/* Parsed Result Card */}
                {biliInfo && (
                  <div className="rounded-xl border border-white/10 bg-[#0A0B0D] p-3.5 space-y-3.5">
                    <div className="flex items-start gap-3">
                      {biliInfo.coverUrl ? (
                        <img
                          src={biliInfo.coverUrl}
                          alt={biliInfo.title}
                          className="h-16 w-28 rounded-lg object-cover border border-white/8 shrink-0"
                        />
                      ) : (
                        <div className="flex h-16 w-28 items-center justify-center rounded-lg border border-white/8 bg-[#151820] text-[#6B7280] shrink-0">
                          <Tv className="w-5 h-5" />
                        </div>
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="line-clamp-2 text-sm font-medium text-[#F1F2F4]">
                          {biliInfo.title}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-x-1.5 text-xs text-[#8C93A0]">
                          {biliInfo.uploader && <span>{biliInfo.uploader}</span>}
                          {biliInfo.duration ? (
                            <>
                              {biliInfo.uploader && <span aria-hidden="true">·</span>}
                              <span className="font-mono-num">{formatTime(biliInfo.duration)}</span>
                            </>
                          ) : null}
                          {biliInfo.streamLabel && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-[#E5A93C]">可直连播放 {biliInfo.streamLabel}</span>
                            </>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Quality Selector + Download Dir */}
                    <div className="space-y-2 border-t border-white/6 pt-3">
                      <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                        <label htmlFor="bili-quality" className="text-xs text-[#8C93A0] shrink-0">
                          下载画质
                        </label>
                        <select
                          id="bili-quality"
                          value={selectedFormatId}
                          onChange={(e) => setSelectedFormatId(e.target.value)}
                          className="h-9 flex-1 rounded-lg border border-white/12 bg-[#121418] px-2.5 text-xs text-[#F1F2F4] focus:border-[#E5A93C]/70 focus:outline-none"
                        >
                          {biliInfo.formats.map((fmt) => (
                            <option
                              key={fmt.formatId}
                              value={fmt.formatId}
                              disabled={fmt.requiresFfmpeg && !biliInfo.hasFfmpeg}
                            >
                              {fmt.label}
                              {fmt.fileSize ? ` · ${formatBytes(fmt.fileSize)}` : ''}
                              {fmt.requiresFfmpeg && !biliInfo.hasFfmpeg ? '（需 ffmpeg）' : ''}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="flex items-center justify-between gap-2 text-[11px] text-[#6B7280]">
                        <span className="truncate" title={activeDownloadDir}>
                          保存位置：{activeDownloadDir || '默认下载目录'}
                        </span>
                        <button
                          type="button"
                          onClick={handlePickDownloadDir}
                          className="shrink-0 text-[#9CA3AF] hover:text-[#E5A93C] cursor-pointer"
                        >
                          更改目录
                        </button>
                      </div>
                    </div>

                    {/* Progress bar while downloading */}
                    {dlProgress && (
                      <div className="space-y-1.5 rounded-lg bg-white/[0.03] p-2.5">
                        <div className="flex items-center justify-between text-xs">
                          <span className="text-[#E5E7EB] inline-flex items-center gap-1.5">
                            {dlProgress.status === 'done' ? (
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                            ) : isDownloading ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin text-[#E5A93C]" />
                            ) : null}
                            <span>
                              {dlProgress.status === 'merging'
                                ? '正在合并音视频…'
                                : dlProgress.status === 'done'
                                  ? '下载完成，已加入播放列表'
                                  : dlProgress.status === 'error'
                                    ? '下载失败'
                                    : dlProgress.status === 'starting'
                                      ? '正在启动…'
                                      : '正在下载…'}
                            </span>
                          </span>
                          <span className="font-mono-num text-[#9CA3AF]">
                            {Math.round(dlProgress.percent)}%
                            {dlProgress.speed ? ` · ${dlProgress.speed}` : ''}
                            {dlProgress.eta ? ` · 剩余 ${dlProgress.eta}` : ''}
                          </span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                          <div
                            className="h-full bg-[#E5A93C] transition-all duration-150"
                            style={{width: `${Math.max(2, Math.min(100, dlProgress.percent))}%`}}
                          />
                        </div>
                        {isDownloading && onOpenDownloads && (
                          <div className="flex items-center justify-between pt-0.5 text-[11px] text-[#8C93A0]">
                            <span>关闭本窗口后仍会在后台继续下载</span>
                            <button
                              type="button"
                              onClick={() => {
                                resetAndClose();
                                onOpenDownloads();
                              }}
                              className="text-[#E5A93C] hover:underline cursor-pointer"
                            >
                              查看下载区
                            </button>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Notice when no direct muxed stream is available */}
                    {!biliInfo.streamUrl && (
                      <p className="rounded-lg bg-white/[0.03] px-2.5 py-2 text-[11px] leading-relaxed text-[#9CA3AF]">
                        未获取到可直连播放的音视频合并流，请点击右侧「下载到本地」（自动用 ffmpeg 合并后即可播放）。
                      </p>
                    )}

                    {/* Action buttons */}
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        disabled={!biliInfo.streamUrl}
                        onClick={handlePlayBili}
                        className="inline-flex h-10 items-center justify-center gap-1.5 rounded-xl bg-[#E5A93C] text-xs font-semibold text-[#0A0B0D] hover:bg-[#F0B951] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
                      >
                        <Play className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
                        <span>立即播放</span>
                      </button>

                      <button
                        type="button"
                        disabled={isDownloading}
                        onClick={handleDownloadBili}
                        className="inline-flex h-10 items-center justify-center gap-1.5 rounded-xl border border-white/14 bg-white/[0.04] text-xs font-medium text-[#F1F2F4] hover:bg-white/10 disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>{isDownloading ? '下载中…' : '下载到本地'}</span>
                      </button>
                    </div>
                  </div>
                )}

                <p className="text-[11px] leading-relaxed text-[#6B7280]">
                  仅支持公开可访问的 B 站视频，供个人离线学习与观看；不会收集或存储任何账号信息。
                </p>

                <div className="rounded-xl border border-white/8 bg-white/[0.02] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-[#E5E7EB]">
                      浏览器油猴脚本（一键发送）
                    </div>
                    <div className="mt-0.5 text-[11px] text-[#8C93A0]">
                      安装到 Tampermonkey 后，在 B 站页面点击「发送到映月」即可导入本软件
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={handleCopyCompanionScript}
                      className="inline-flex h-8 items-center gap-1 rounded-lg border border-white/12 bg-white/[0.04] px-2.5 text-[11px] font-medium text-[#E5E7EB] hover:bg-white/10 transition-colors cursor-pointer whitespace-nowrap"
                    >
                      {scriptCopied ? (
                        <>
                          <CheckCircle2 className="w-3.5 h-3.5 text-[#E5A93C]" aria-hidden="true" />
                          <span>已复制</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>复制脚本</span>
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={handleDownloadCompanionScript}
                      className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#E5A93C]/40 bg-[#E5A93C]/12 px-2.5 text-[11px] font-medium text-[#E5A93C] hover:bg-[#E5A93C]/20 transition-colors cursor-pointer whitespace-nowrap"
                    >
                      <Download className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>下载 .user.js</span>
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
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

        {formError && <p className="mt-3 text-xs text-rose-400 break-words">{formError}</p>}
      </div>
    </div>
  );
};
