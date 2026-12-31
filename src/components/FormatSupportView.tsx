import React, {useMemo} from 'react';
import {Check, Info, Minus} from 'lucide-react';
import {probeCodecSupport} from '../utils/format';

export const FormatSupportView: React.FC = () => {
  const rows = useMemo(() => probeCodecSupport(), []);

  return (
    <div className="space-y-8">
      <div className="border-b border-white/8 pb-6">
        <h1 className="font-display text-2xl font-semibold tracking-tight text-[#F1F2F4]">
          格式与解码支持
        </h1>
        <p className="mt-1.5 text-sm text-[#9CA3AF]">
          以下检测结果来自当前浏览器内核的真实解码能力探测，结合 hls.js、dash.js 与 mpegts.js 实现多格式播放。
        </p>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full min-w-[680px] border-collapse text-left">
          <thead>
            <tr className="border-b border-white/10 text-xs font-medium text-[#8C93A0]">
              <th className="py-3 pr-4">封装格式</th>
              <th className="py-3 px-4">扩展名</th>
              <th className="py-3 px-4">播放引擎</th>
              <th className="py-3 px-4">解码能力</th>
              <th className="py-3 pl-4">说明</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/6 text-sm">
            {rows.map((row) => (
              <tr key={row.format} className="hover:bg-white/[0.02] transition-colors">
                <td className="py-4 pr-4 font-medium text-[#F1F2F4] whitespace-nowrap">{row.format}</td>
                <td className="py-4 px-4 font-mono-num text-xs text-[#9CA3AF] whitespace-nowrap">{row.extension}</td>
                <td className="py-4 px-4 text-xs text-[#D1D5DB] whitespace-nowrap">{row.engine}</td>
                <td className="py-4 px-4 whitespace-nowrap">
                  {row.status === 'supported' ? (
                    <span className="inline-flex items-center gap-1.5 text-xs text-[#E5A93C]">
                      <Check className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>完整支持</span>
                    </span>
                  ) : row.status === 'partial' ? (
                    <span className="inline-flex items-center gap-1.5 text-xs text-[#D1D5DB]">
                      <Info className="w-3.5 h-3.5 text-[#9CA3AF]" aria-hidden="true" />
                      <span>部分支持</span>
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 text-xs text-[#6B7280]">
                      <Minus className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>未内置</span>
                    </span>
                  )}
                </td>
                <td className="py-4 pl-4 text-xs leading-relaxed text-[#9CA3AF]">{row.note}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Shortcuts reference */}
      <div className="border-t border-white/8 pt-8">
        <h2 className="text-sm font-semibold text-[#F1F2F4] mb-4">常用快捷键与手势</h2>
        <div className="grid grid-cols-1 gap-x-10 gap-y-3 sm:grid-cols-2 lg:grid-cols-3 text-xs">
          {[
            ['Space / K', '播放或暂停'],
            ['← / →', '快退 / 快进 5 秒（双击画面两侧 ±10 秒）'],
            ['↑ / ↓', '音量增大 / 减小 5%'],
            ['[ / ]', '降低 / 提高播放倍速 0.25×'],
            ['C', '快速显示或隐藏字幕'],
            ['F / 双击中央', '进入或退出全屏'],
            ['P', '开启画中画悬浮窗'],
            ['M', '静音 / 恢复音量'],
            ['拖拽文件', '拖入视频或 SRT / VTT / ASS 字幕即刻加载'],
          ].map(([key, desc]) => (
            <div key={key} className="flex items-center justify-between gap-4 border-b border-white/6 py-2.5">
              <span className="font-mono-num text-[#E5E7EB] shrink-0">{key}</span>
              <span className="text-[#8C93A0] text-right">{desc}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
