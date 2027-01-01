import React, {useEffect, useRef, useState} from 'react';
import {Film, Plus, Tag, X} from 'lucide-react';
import type {VideoItem} from '../types/media';

interface VideoMetaModalProps {
  open: boolean;
  item: VideoItem | null;
  allTags: string[];
  onClose: () => void;
  onSave: (itemId: string, patch: {tags: string[]; note: string}) => void;
}

function normalizeTag(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ').slice(0, 24);
}

export const VideoMetaModal: React.FC<VideoMetaModalProps> = ({
  open,
  item,
  allTags,
  onClose,
  onSave,
}) => {
  const [tags, setTags] = useState<string[]>([]);
  const [note, setNote] = useState('');
  const [tagInput, setTagInput] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open || !item) return;
    setTags(item.tags ? [...item.tags] : []);
    setNote(item.note || '');
    setTagInput('');
    const t = window.setTimeout(() => inputRef.current?.focus(), 40);
    return () => window.clearTimeout(t);
  }, [open, item]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open || !item) return null;

  const addTagsFromText = (raw: string) => {
    const parts = raw
      .split(/[,，、;；]+/)
      .map(normalizeTag)
      .filter(Boolean);
    if (parts.length === 0) return;
    setTags((prev) => {
      const seen = new Set(prev.map((t) => t.toLowerCase()));
      const next = [...prev];
      for (const p of parts) {
        const lower = p.toLowerCase();
        if (!seen.has(lower)) {
          seen.add(lower);
          next.push(p);
        }
      }
      return next.slice(0, 20);
    });
    setTagInput('');
  };

  const toggleSuggestedTag = (tag: string) => {
    setTags((prev) => {
      const exists = prev.some((t) => t.toLowerCase() === tag.toLowerCase());
      if (exists) {
        return prev.filter((t) => t.toLowerCase() !== tag.toLowerCase());
      }
      if (prev.length >= 20) return prev;
      return [...prev, tag];
    });
  };

  const removeTag = (tag: string) => {
    setTags((prev) => prev.filter((t) => t !== tag));
  };

  const handleSave = () => {
    // Also include any pending text typed into the tag input
    let finalTags = [...tags];
    const pending = tagInput
      .split(/[,，、;；]+/)
      .map(normalizeTag)
      .filter(Boolean);
    if (pending.length > 0) {
      const seen = new Set(finalTags.map((t) => t.toLowerCase()));
      for (const p of pending) {
        if (!seen.has(p.toLowerCase()) && finalTags.length < 20) {
          seen.add(p.toLowerCase());
          finalTags.push(p);
        }
      }
    }
    onSave(item.id, {tags: finalTags, note: note.trim()});
    onClose();
  };

  const suggestedTags = allTags.filter(
    (t) => !tags.some((selected) => selected.toLowerCase() === t.toLowerCase())
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-label="编辑标签与备注"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-2xl border border-white/10 bg-[#121418] p-6 shadow-2xl max-h-[90vh] overflow-y-auto subtle-scroll"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <Tag className="w-4 h-4 text-[#E5A93C]" aria-hidden="true" />
            <h2 className="text-base font-semibold text-[#F1F2F4]">标签与备注</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-[#9CA3AF] hover:bg-white/8 hover:text-white transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Video summary */}
        <div className="mt-4 flex items-center gap-3 rounded-xl border border-white/6 bg-[#0A0B0D] p-2.5">
          {item.poster || item.remoteCoverUrl ? (
            <img
              src={item.poster || item.remoteCoverUrl}
              alt=""
              referrerPolicy="no-referrer"
              className="h-12 w-20 shrink-0 rounded-lg object-cover border border-white/8"
            />
          ) : (
            <div className="flex h-12 w-20 shrink-0 items-center justify-center rounded-lg border border-white/8 bg-[#151820] text-[#6B7280]">
              <Film className="w-4 h-4" aria-hidden="true" />
            </div>
          )}
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-medium text-[#F1F2F4]" title={item.title}>
              {item.title}
            </div>
            <div className="mt-0.5 text-[11px] text-[#8C93A0]">
              {item.format}
              {item.isBilibili && ' · B站视频'}
            </div>
          </div>
        </div>

        {/* Tags section */}
        <div className="mt-5 space-y-2.5">
          <div className="flex items-center justify-between">
            <label htmlFor="video-tag-input" className="text-xs font-medium text-[#9CA3AF]">
              标签（支持逗号批量添加，最多 20 个）
            </label>
            <span className="font-mono-num text-[11px] text-[#6B7280]">{tags.length}/20</span>
          </div>

          {tags.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {tags.map((tag) => (
                <span
                  key={tag}
                  className="inline-flex items-center gap-1 rounded-lg border border-[#E5A93C]/40 bg-[#E5A93C]/10 px-2.5 py-1 text-xs font-medium text-[#E5A93C]"
                >
                  <span>#{tag}</span>
                  <button
                    type="button"
                    onClick={() => removeTag(tag)}
                    aria-label={`移除标签 ${tag}`}
                    className="rounded-sm hover:opacity-75 cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              ))}
            </div>
          )}

          <div className="flex items-center gap-2">
            <input
              ref={inputRef}
              id="video-tag-input"
              type="text"
              value={tagInput}
              onChange={(e) => setTagInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  addTagsFromText(tagInput);
                }
              }}
              placeholder="输入标签后按回车，例如：动画, 教程, 待看"
              className="h-9 flex-1 rounded-xl border border-white/12 bg-[#0A0B0D] px-3 text-xs sm:text-sm text-[#F1F2F4] placeholder:text-[#6B7280] focus:border-[#E5A93C]/70 focus:outline-none"
            />
            <button
              type="button"
              onClick={() => addTagsFromText(tagInput)}
              disabled={!tagInput.trim() || tags.length >= 20}
              className="inline-flex h-9 items-center gap-1 rounded-xl border border-white/12 bg-white/[0.04] px-3 text-xs font-medium text-[#F1F2F4] hover:bg-white/10 disabled:opacity-45 disabled:cursor-not-allowed transition-colors shrink-0 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              <span>添加</span>
            </button>
          </div>

          {suggestedTags.length > 0 && (
            <div className="pt-1">
              <div className="mb-1.5 text-[11px] text-[#6B7280]">已有标签（点击快速添加）</div>
              <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto subtle-scroll">
                {suggestedTags.map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => toggleSuggestedTag(tag)}
                    className="rounded-lg border border-white/10 bg-white/[0.03] px-2 py-0.5 text-[11px] text-[#9CA3AF] hover:border-[#E5A93C]/50 hover:text-[#F1F2F4] transition-colors cursor-pointer"
                  >
                    + {tag}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Note section */}
        <div className="mt-5 space-y-2">
          <label htmlFor="video-note-input" className="block text-xs font-medium text-[#9CA3AF]">
            备注（可用于搜索，随视频一起保存）
          </label>
          <textarea
            id="video-note-input"
            rows={4}
            maxLength={500}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                e.preventDefault();
                handleSave();
              }
            }}
            placeholder="记录观后感、关键内容说明或出处…"
            className="w-full resize-none rounded-xl border border-white/12 bg-[#0A0B0D] px-3 py-2.5 text-xs sm:text-sm leading-relaxed text-[#F1F2F4] placeholder:text-[#6B7280] focus:border-[#E5A93C]/70 focus:outline-none"
          />
          <div className="text-right font-mono-num text-[11px] text-[#6B7280]">
            {note.length}/500
          </div>
        </div>

        {/* Actions */}
        <div className="mt-5 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="h-9 rounded-xl border border-white/12 px-4 text-xs font-medium text-[#D1D5DB] hover:bg-white/8 transition-colors cursor-pointer"
          >
            取消
          </button>
          <button
            type="button"
            onClick={handleSave}
            className="h-9 rounded-xl bg-[#E5A93C] px-5 text-xs font-semibold text-[#0A0B0D] hover:bg-[#F0B951] transition-colors cursor-pointer"
          >
            保存
          </button>
        </div>
      </div>
    </div>
  );
};
