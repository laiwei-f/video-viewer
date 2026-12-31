import React, {useState} from 'react';
import {Airplay, Cast, Check, Copy, Tv, Wifi, X} from 'lucide-react';
import type {CastController} from '../hooks/useCastController';
import type {VideoItem} from '../types/media';

interface CastModalProps {
  open: boolean;
  onClose: () => void;
  item: VideoItem | null;
  cast: CastController;
}

export const CastModal: React.FC<CastModalProps> = ({open, onClose, item, cast}) => {
  const [copied, setCopied] = useState(false);

  if (!open) return null;

  const isLocalBlob = item?.src.startsWith('blob:') || item?.sourceKind === 'local';
  const shareUrl = item
    ? isLocalBlob
      ? ''
      : new URL(item.src, window.location.origin).href
    : window.location.href;

  const handleCopyUrl = async () => {
    if (!shareUrl) return;
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // clipboard blocked
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-label="投屏到电视"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-2xl bg-[#121418] border border-white/10 p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-[#F1F2F4]">投屏到电视</h2>
            <p className="mt-1 text-xs text-[#9CA3AF]">
              {item ? `当前影片：${item.title}` : '请确保电视与当前设备连接至同一 Wi-Fi 网络'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭投屏窗口"
            className="flex h-9 w-9 items-center justify-center rounded-lg text-[#9CA3AF] hover:bg-white/8 hover:text-white transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="mt-5 space-y-2.5">
          {/* Remote Playback / Chromecast / Smart TV */}
          <button
            type="button"
            onClick={cast.promptRemoteCast}
            disabled={!cast.canRemotePlayback}
            className={`flex w-full items-center justify-between gap-4 rounded-xl border px-4 py-3.5 text-left transition-colors ${
              cast.canRemotePlayback
                ? 'border-white/10 bg-white/[0.03] hover:border-[#E5A93C]/50 hover:bg-[#E5A93C]/[0.06] cursor-pointer'
                : 'border-white/6 bg-white/[0.015] opacity-55 cursor-not-allowed'
            }`}
          >
            <div className="flex items-center gap-3.5 min-w-0">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-white/[0.06] text-[#E5A93C] shrink-0">
                <Cast className="w-5 h-5" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <div className="text-sm font-medium text-[#F1F2F4]">无线投屏（Chromecast / 智能电视）</div>
                <div className="mt-0.5 text-xs text-[#9CA3AF] truncate">
                  {cast.castState === 'connected'
                    ? '已连接至远程电视播放'
                    : cast.castState === 'connecting'
                      ? '正在建立投屏连接…'
                      : cast.canRemotePlayback
                        ? cast.deviceAvailable
                          ? '已检测到可用接收设备，点击选择'
                          : '点击扫描同一局域网内的电视设备'
                        : '建议使用 Chrome / Edge 桌面或安卓端开启'}
                </div>
              </div>
            </div>
          </button>

          {/* Apple AirPlay */}
          <button
            type="button"
            onClick={cast.promptAirPlay}
            disabled={!cast.canAirPlay}
            className={`flex w-full items-center justify-between gap-4 rounded-xl border px-4 py-3.5 text-left transition-colors ${
              cast.canAirPlay
                ? 'border-white/10 bg-white/[0.03] hover:border-[#E5A93C]/50 hover:bg-[#E5A93C]/[0.06] cursor-pointer'
                : 'border-white/6 bg-white/[0.015] opacity-55 cursor-not-allowed'
            }`}
          >
            <div className="flex items-center gap-3.5 min-w-0">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-white/[0.06] text-[#E5E7EB] shrink-0">
                <Airplay className="w-5 h-5" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <div className="text-sm font-medium text-[#F1F2F4]">Apple AirPlay 隔空播放</div>
                <div className="mt-0.5 text-xs text-[#9CA3AF] truncate">
                  {cast.canAirPlay
                    ? '点击选择 Apple TV 或支持 AirPlay 的电视'
                    : '仅在 Safari（iPhone / iPad / Mac）中可用'}
                </div>
              </div>
            </div>
          </button>

          {/* Direct stream URL copy for smart TV players / DLNA */}
          <div className="rounded-xl border border-white/8 bg-white/[0.02] px-4 py-3.5">
            <div className="flex items-center gap-2 text-sm font-medium text-[#E5E7EB]">
              <Tv className="w-4 h-4 text-[#9CA3AF]" aria-hidden="true" />
              <span>电视端浏览器 / DLNA 播放器播放</span>
            </div>
            {shareUrl ? (
              <div className="mt-3 flex items-center gap-2">
                <input
                  type="text"
                  readOnly
                  value={shareUrl}
                  aria-label="影片直链地址"
                  className="font-mono-num flex-1 min-w-0 rounded-lg bg-[#0A0B0D] border border-white/10 px-3 py-2 text-xs text-[#D1D5DB] focus:outline-none focus:border-[#E5A93C]/50"
                />
                <button
                  type="button"
                  onClick={handleCopyUrl}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-white/10 px-3 py-2 text-xs font-medium text-[#F1F2F4] hover:bg-white/16 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {copied ? <Check className="w-3.5 h-3.5 text-[#E5A93C]" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copied ? '已复制' : '复制'}</span>
                </button>
              </div>
            ) : (
              <p className="mt-2 text-xs leading-relaxed text-[#9CA3AF]">
                当前视频为本地导入文件，受浏览器沙盒限制无法生成外链。可使用 Chrome 标签页投屏功能或系统屏幕镜像投射到电视。
              </p>
            )}
          </div>
        </div>

        {cast.lastError && (
          <div className="mt-4 rounded-xl bg-amber-500/10 border border-amber-500/25 px-3.5 py-2.5 text-xs leading-relaxed text-amber-200">
            {cast.lastError}
          </div>
        )}

        <div className="mt-5 flex items-center gap-2 text-xs text-[#6B7280]">
          <Wifi className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>若设备未出现，也可在 Chrome 菜单中选择「投放…」将当前画面同步到客厅电视。</span>
        </div>
      </div>
    </div>
  );
};
