import type {VideoMarker} from '../types/media';

// Curated high-contrast palette distinct from the amber playback progress fill (#E5A93C)
const RANGE_COLORS = [
  '#38BDF8', // sky
  '#34D399', // emerald
  '#F472B6', // rose
  '#A78BFA', // violet
  '#FB923C', // orange
  '#2DD4BF', // teal
  '#60A5FA', // cobalt
  '#F87171', // coral
];

export function getMarkerColor(marker: VideoMarker): string {
  if (marker.type === 'point') {
    return '#FDE68A';
  }
  // Stable deterministic hash from marker id so colors never shift on re-sort or reload
  let hash = 0;
  for (let i = 0; i < marker.id.length; i++) {
    hash = (hash * 31 + marker.id.charCodeAt(i)) >>> 0;
  }
  return RANGE_COLORS[hash % RANGE_COLORS.length];
}

export function hasCustomMarkerNote(marker: VideoMarker): boolean {
  const trimmed = marker.label.trim();
  if (!trimmed) return false;
  return !/^(时间点|片段)\s+\d{2}:\d{2}(?::\d{2})?(?:\s*[–-]\s*\d{2}:\d{2}(?::\d{2})?)?$/.test(trimmed);
}

