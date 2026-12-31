import React, {useEffect, useRef} from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  FolderOpen,
  Loader2,
  Play,
  Trash2,
  X,
} from 'lucide-react';
import type {DownloadTask} from '../types/media';

interface DownloadsPopoverProps {
  open: boolean;
  tasks: DownloadTask[];
  onClose: () => void;
  onPlayTask: (task: DownloadTask) => void;
  onOpenFolder: (task: DownloadTask) => void;
  onRemoveTask: (taskId: string) => void;
  onClearFinished: () => void;
}

function isTaskActive(task: DownloadTask): boolean {
  return task.status === 'starting' || task.status === 'downloading' || task.status === 'merging';
}

export const DownloadsPopover: React.FC<DownloadsPopoverProps> = ({
  open,
  tasks,
  onClose,
  onPlayTask,
  onOpenFolder,
  onRemoveTask,
  onClearFinished,
}) => {
  const panelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (panelRef.current && target && !panelRef.current.contains(target)) {
        // Ignore clicks on the toggle button itself (handled by parent)
        if ((target as HTMLElement).closest?.('[data-downloads-trigger="true"]')) return;
        onClose();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, [open, onClose]);

  if (!open) return null;

  const activeCount = tasks.filter(isTaskActive).length;
  const finishedCount = tasks.filter((t) => !isTaskActive(t)).length;

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-label="下载任务"
      className="fixed right-4 top-16 z-50 w-[min(390px,calc(100vw-2rem))] rounded-2xl border border-white/10 bg-[#121418] shadow-2xl overflow-hidden"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-white/8 px-4 py-3">
        <div className="flex items-center gap-2">
          <Download className="w-4 h-4 text-[#E5A93C]" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-[#F1F2F4]">下载任务</h2>
          {activeCount > 0 && (
            <span className="font-mono-num text-[11px] text-[#E5A93C]">
              进行中 {activeCount}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
          {finishedCount > 0 && (
            <button
              type="button"
              onClick={onClearFinished}
              className="rounded-lg px-2 py-1 text-[11px] text-[#9CA3AF] hover:bg-white/8 hover:text-[#F1F2F4] transition-colors cursor-pointer"
            >
              清空已完成
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭下载窗口"
            className="flex h-7 w-7 items-center justify-center rounded-lg text-[#9CA3AF] hover:bg-white/8 hover:text-white transition-colors cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Task List */}
      <div className="max-h-[60vh] overflow-y-auto subtle-scroll p-3 space-y-2.5">
        {tasks.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-10 text-center">
            <Download className="w-6 h-6 text-[#4B5563]" aria-hidden="true" />
            <p className="mt-2.5 text-xs font-medium text-[#9CA3AF]">暂无下载任务</p>
            <p className="mt-1 text-[11px] text-[#6B7280]">
              发起的 B 站视频下载会在后台持续运行，可随时在这里查看进度。
            </p>
          </div>
        ) : (
          tasks.map((task) => {
            const active = isTaskActive(task);
            return (
              <div
                key={task.taskId}
                className="rounded-xl border border-white/8 bg-[#14171D] p-3 space-y-2"
              >
                <div className="flex items-start gap-2.5">
                  {task.coverUrl && (
                    <img
                      src={task.coverUrl}
                      alt=""
                      referrerPolicy="no-referrer"
                      className="h-11 w-16 shrink-0 rounded-md object-cover border border-white/8"
                    />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-medium text-[#F1F2F4]" title={task.title}>
                      {task.title}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[11px] text-[#8C93A0]">
                      {task.qualityLabel && <span className="truncate max-w-[160px]">{task.qualityLabel}</span>}
                      {active && (
                        <>
                          {task.qualityLabel && <span aria-hidden="true">·</span>}
                          <span className="inline-flex items-center gap-1 text-[#E5A93C]">
                            <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                            <span>
                              {task.status === 'merging'
                                ? '合并中…'
                                : task.status === 'starting'
                                  ? '准备中…'
                                  : '下载中'}
                            </span>
                          </span>
                        </>
                      )}
                      {task.status === 'done' && (
                        <>
                          {task.qualityLabel && <span aria-hidden="true">·</span>}
                          <span className="inline-flex items-center gap-1 text-emerald-400">
                            <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                            <span>{task.isAudioOnly ? '音频已保存' : '已完成'}</span>
                          </span>
                        </>
                      )}
                      {task.status === 'error' && (
                        <>
                          {task.qualityLabel && <span aria-hidden="true">·</span>}
                          <span className="inline-flex items-center gap-1 text-rose-400">
                            <AlertCircle className="w-3 h-3" aria-hidden="true" />
                            <span>失败</span>
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                  {!active && (
                    <button
                      type="button"
                      onClick={() => onRemoveTask(task.taskId)}
                      aria-label="移除记录"
                      title="移除记录"
                      className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[#6B7280] hover:bg-white/8 hover:text-rose-400 transition-colors cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  )}
                </div>

                {/* Progress bar for active tasks */}
                {active && (
                  <div className="space-y-1">
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                      <div
                        className="h-full bg-[#E5A93C] transition-all duration-150"
                        style={{width: `${Math.max(2, Math.min(100, task.percent))}%`}}
                      />
                    </div>
                    <div className="flex items-center justify-between font-mono-num text-[11px] text-[#9CA3AF]">
                      <span>{Math.round(task.percent)}%</span>
                      <span>
                        {[task.speed, task.eta ? `剩余 ${task.eta}` : ''].filter(Boolean).join(' · ') ||
                          (task.status === 'merging' ? '正在合并音视频轨…' : '等待响应…')}
                      </span>
                    </div>
                  </div>
                )}

                {/* Error details */}
                {task.status === 'error' && task.message && (
                  <p className="text-[11px] leading-relaxed text-rose-300 break-words">
                    {task.message}
                  </p>
                )}

                {/* Completed actions */}
                {task.status === 'done' && (
                  <div className="flex items-center justify-end gap-1.5 pt-0.5">
                    {task.filePath && !task.isAudioOnly && (
                      <button
                        type="button"
                        onClick={() => onPlayTask(task)}
                        className="inline-flex h-7 items-center gap-1 rounded-lg bg-[#E5A93C] px-2.5 text-[11px] font-semibold text-[#0A0B0D] hover:bg-[#F0B951] transition-colors cursor-pointer"
                      >
                        <Play className="w-3 h-3 fill-current" aria-hidden="true" />
                        <span>立即播放</span>
                      </button>
                    )}
                    {(task.filePath || task.outputDir) && (
                      <button
                        type="button"
                        onClick={() => onOpenFolder(task)}
                        className="inline-flex h-7 items-center gap-1 rounded-lg border border-white/10 bg-white/[0.03] px-2.5 text-[11px] font-medium text-[#D1D5DB] hover:bg-white/8 hover:text-white transition-colors cursor-pointer"
                      >
                        <FolderOpen className="w-3 h-3" aria-hidden="true" />
                        <span>打开目录</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
