import type {SubtitleCue, SubtitleTrack} from '../types/media';

function parseTimestamp(raw: string): number {
  const cleaned = raw.trim().replace(',', '.');
  const parts = cleaned.split(':');
  if (parts.length === 3) {
    const h = Number(parts[0]);
    const m = Number(parts[1]);
    const s = Number(parts[2]);
    return (Number.isFinite(h) ? h * 3600 : 0) + (Number.isFinite(m) ? m * 60 : 0) + (Number.isFinite(s) ? s : 0);
  }
  if (parts.length === 2) {
    const m = Number(parts[0]);
    const s = Number(parts[1]);
    return (Number.isFinite(m) ? m * 60 : 0) + (Number.isFinite(s) ? s : 0);
  }
  const s = Number(cleaned);
  return Number.isFinite(s) ? s : 0;
}

function stripTags(text: string): string {
  return text
    .replace(/\{[^}]*\}/g, '') // ASS override tags like {\an8} {\pos(...)}
    .replace(/<[^>]+>/g, '')   // HTML/VTT styling tags
    .replace(/\\N/g, '\n')
    .replace(/\\n/g, '\n')
    .replace(/\\h/g, ' ')
    .trim();
}

export function parseVTT(raw: string): SubtitleCue[] {
  const normalized = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const blocks = normalized.split(/\n{2,}/);
  const cues: SubtitleCue[] = [];
  let idx = 1;

  for (const block of blocks) {
    const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length === 0) continue;
    if (lines[0].startsWith('WEBVTT') || lines[0].startsWith('NOTE') || lines[0].startsWith('STYLE') || lines[0].startsWith('REGION')) {
      continue;
    }
    const timeLineIdx = lines.findIndex((l) => l.includes('-->'));
    if (timeLineIdx === -1) continue;
    const [startRaw, endAndSettings] = lines[timeLineIdx].split('-->');
    const endRaw = endAndSettings.trim().split(/\s+/)[0];
    const start = parseTimestamp(startRaw);
    const end = parseTimestamp(endRaw);
    const text = stripTags(lines.slice(timeLineIdx + 1).join('\n'));
    if (text && end > start) {
      cues.push({id: idx++, start, end, text});
    }
  }
  return cues.sort((a, b) => a.start - b.start);
}

export function parseSRT(raw: string): SubtitleCue[] {
  const normalized = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const blocks = normalized.split(/\n{2,}/);
  const cues: SubtitleCue[] = [];
  let idx = 1;

  for (const block of blocks) {
    const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length < 2) continue;
    const timeLineIdx = lines.findIndex((l) => l.includes('-->'));
    if (timeLineIdx === -1) continue;
    const [startRaw, endRaw] = lines[timeLineIdx].split('-->');
    const start = parseTimestamp(startRaw);
    const end = parseTimestamp(endRaw.trim().split(/\s+/)[0]);
    const text = stripTags(lines.slice(timeLineIdx + 1).join('\n'));
    if (text && end > start) {
      cues.push({id: idx++, start, end, text});
    }
  }
  return cues.sort((a, b) => a.start - b.start);
}

export function parseASS(raw: string): SubtitleCue[] {
  const lines = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  let formatColumns: string[] = [];
  const cues: SubtitleCue[] = [];
  let idx = 1;

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.toLowerCase().startsWith('format:') && formatColumns.length === 0) {
      const rest = trimmed.slice(7);
      if (rest.toLowerCase().includes('start') && rest.toLowerCase().includes('text')) {
        formatColumns = rest.split(',').map((s) => s.trim().toLowerCase());
      }
      continue;
    }
    if (!trimmed.toLowerCase().startsWith('dialogue:')) continue;
    const payload = trimmed.slice(9).trim();
    const expectedCols = formatColumns.length || 10;
    const parts: string[] = [];
    let cursor = 0;
    for (let i = 0; i < expectedCols - 1; i++) {
      const comma = payload.indexOf(',', cursor);
      if (comma === -1) break;
      parts.push(payload.slice(cursor, comma).trim());
      cursor = comma + 1;
    }
    parts.push(payload.slice(cursor));

    const startIdx = formatColumns.length ? formatColumns.indexOf('start') : 1;
    const endIdx = formatColumns.length ? formatColumns.indexOf('end') : 2;
    const textIdx = formatColumns.length ? formatColumns.indexOf('text') : 9;

    const startRaw = parts[startIdx];
    const endRaw = parts[endIdx];
    const textRaw = parts[textIdx];
    if (!startRaw || !endRaw || !textRaw) continue;
    const start = parseTimestamp(startRaw);
    const end = parseTimestamp(endRaw);
    const text = stripTags(textRaw);
    if (text && end > start) {
      cues.push({id: idx++, start, end, text});
    }
  }
  return cues.sort((a, b) => a.start - b.start);
}

export function detectSubtitleFormat(filename: string, content?: string): 'VTT' | 'SRT' | 'ASS' {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.ass') || lower.endsWith('.ssa')) return 'ASS';
  if (lower.endsWith('.vtt')) return 'VTT';
  if (lower.endsWith('.srt')) return 'SRT';
  if (content) {
    if (content.trimStart().startsWith('WEBVTT')) return 'VTT';
    if (content.includes('[Events]') || content.includes('Dialogue:')) return 'ASS';
  }
  return 'SRT';
}

export function parseSubtitleText(raw: string, filename: string): {format: 'VTT' | 'SRT' | 'ASS'; cues: SubtitleCue[]} {
  const format = detectSubtitleFormat(filename, raw);
  if (format === 'VTT') return {format, cues: parseVTT(raw)};
  if (format === 'ASS') return {format, cues: parseASS(raw)};
  return {format, cues: parseSRT(raw)};
}

/**
 * Decodes subtitle files with automatic UTF-8 / UTF-16 / GB18030 detection
 * so Chinese local .srt / .ass files display cleanly without garbled text.
 */
export async function readSubtitleFile(file: File): Promise<SubtitleTrack> {
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let text = '';

  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    text = new TextDecoder('utf-16le').decode(buffer);
  } else if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    text = new TextDecoder('utf-16be').decode(buffer);
  } else {
    const utf8 = new TextDecoder('utf-8', {fatal: false}).decode(buffer);
    const replacementCount = (utf8.match(/\uFFFD/g) || []).length;
    if (replacementCount > 2) {
      try {
        text = new TextDecoder('gb18030').decode(buffer);
      } catch {
        text = utf8;
      }
    } else {
      text = utf8;
    }
  }

  const {format, cues} = parseSubtitleText(text, file.name);
  const label = file.name.replace(/\.(srt|vtt|ass|ssa)$/i, '').replace(/[_-]+/g, ' ').trim() || '外挂字幕';

  return {
    id: `sub-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    label,
    lang: /en/i.test(label) ? 'en' : 'zh',
    format,
    cues,
    rawText: text,
  };
}

export async function fetchSubtitleTrack(url: string, label: string, lang: string): Promise<SubtitleTrack> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`字幕加载失败 (${res.status})`);
  const text = await res.text();
  const {format, cues} = parseSubtitleText(text, url);
  return {
    id: `sub-${url}`,
    label,
    lang,
    format,
    cues,
    url,
    rawText: text,
  };
}

/**
 * Fast active cue lookup with offset applied.
 */
export function findActiveCues(cues: SubtitleCue[], currentTime: number, offsetSeconds = 0): SubtitleCue[] {
  if (!cues.length) return [];
  const t = currentTime - offsetSeconds;
  const active: SubtitleCue[] = [];
  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i];
    if (cue.start > t + 0.05) break;
    if (t >= cue.start && t <= cue.end) {
      active.push(cue);
    }
  }
  return active;
}
