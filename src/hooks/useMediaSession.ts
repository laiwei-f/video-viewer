import {useEffect, useRef} from 'react';
import type {VideoItem} from '../types/media';

interface UseMediaSessionParams {
  item: VideoItem | null;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  playbackRate: number;
  onPrev: () => void;
  onNext: () => void;
}

/**
 * Integrates the W3C Media Session API without spamming OS IPC on every
 * continuous timeupdate frame (only syncs position on seek, pause/play, rate,
 * or once every ~2.5s).
 */
export function useMediaSession({
  item,
  videoRef,
  isPlaying,
  currentTime,
  duration,
  playbackRate,
  onPrev,
  onNext,
}: UseMediaSessionParams) {
  const lastSyncRef = useRef<{time: number; at: number; rate: number; dur: number}>({
    time: 0,
    at: 0,
    rate: 1,
    dur: 0,
  });
  const onPrevRef = useRef(onPrev);
  const onNextRef = useRef(onNext);
  onPrevRef.current = onPrev;
  onNextRef.current = onNext;

  const itemId = item?.id ?? null;
  const itemTitle = item?.title ?? '';
  const itemArtist = item?.codecHint || item?.format || '';
  const itemPoster = item?.poster ?? '';

  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator) || !itemId) return;

    const artwork: MediaImage[] = itemPoster
      ? [
          {
            src: new URL(itemPoster, window.location.origin).href,
            sizes: '1280x720',
            type: 'image/jpeg',
          },
        ]
      : [
          {
            src: new URL('/pwa-512x512.png', window.location.origin).href,
            sizes: '512x512',
            type: 'image/png',
          },
        ];

    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: itemTitle,
        artist: itemArtist,
        album: '映月',
        artwork,
      });
    } catch {
      // ignore unsupported MediaMetadata quirks
    }

    const safeAction = (action: MediaSessionAction, handler: MediaSessionActionHandler | null) => {
      try {
        navigator.mediaSession.setActionHandler(action, handler);
      } catch {
        // some browsers omit specific actions
      }
    };

    safeAction('play', () => {
      videoRef.current?.play().catch(() => {});
    });
    safeAction('pause', () => {
      videoRef.current?.pause();
    });
    safeAction('seekbackward', (details) => {
      const v = videoRef.current;
      if (v) v.currentTime = Math.max(0, v.currentTime - (details.seekOffset || 10));
    });
    safeAction('seekforward', (details) => {
      const v = videoRef.current;
      if (v) v.currentTime = Math.min(v.duration || Infinity, v.currentTime + (details.seekOffset || 10));
    });
    safeAction('seekto', (details) => {
      const v = videoRef.current;
      if (v && typeof details.seekTime === 'number') {
        v.currentTime = details.seekTime;
      }
    });
    safeAction('previoustrack', () => onPrevRef.current());
    safeAction('nexttrack', () => onNextRef.current());

    return () => {
      safeAction('play', null);
      safeAction('pause', null);
      safeAction('seekbackward', null);
      safeAction('seekforward', null);
      safeAction('seekto', null);
      safeAction('previoustrack', null);
      safeAction('nexttrack', null);
    };
  }, [itemId, itemTitle, itemArtist, itemPoster, videoRef]);

  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    navigator.mediaSession.playbackState = isPlaying ? 'playing' : 'paused';
  }, [isPlaying]);

  useEffect(() => {
    if (
      typeof navigator === 'undefined' ||
      !('mediaSession' in navigator) ||
      typeof navigator.mediaSession.setPositionState !== 'function' ||
      !duration ||
      !Number.isFinite(duration)
    ) {
      return;
    }

    const now = performance.now();
    const last = lastSyncRef.current;
    const jumped = Math.abs(currentTime - last.time) > 1.8;
    const configChanged = last.rate !== playbackRate || Math.abs(last.dur - duration) > 0.5;
    const intervalElapsed = now - last.at > 2500;

    if (!jumped && !configChanged && !intervalElapsed) return;

    lastSyncRef.current = {time: currentTime, at: now, rate: playbackRate, dur: duration};
    try {
      navigator.mediaSession.setPositionState({
        duration,
        playbackRate: Math.max(0.1, playbackRate),
        position: Math.min(Math.max(0, currentTime), duration),
      });
    } catch {
      // ignore out-of-range position state
    }
  }, [currentTime, duration, playbackRate]);
}
