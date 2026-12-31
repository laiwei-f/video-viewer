import {useEffect} from 'react';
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
 * Integrates the W3C Media Session API so playback continues with lock-screen,
 * notification shade, and hardware media key controls during background playback.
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
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator) || !item) return;

    const artwork: MediaImage[] = item.poster
      ? [
          {
            src: new URL(item.poster, window.location.origin).href,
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
        title: item.title,
        artist: item.codecHint || item.format,
        album: '净影',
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
    safeAction('previoustrack', onPrev);
    safeAction('nexttrack', onNext);

    return () => {
      safeAction('play', null);
      safeAction('pause', null);
      safeAction('seekbackward', null);
      safeAction('seekforward', null);
      safeAction('seekto', null);
      safeAction('previoustrack', null);
      safeAction('nexttrack', null);
    };
  }, [item, videoRef, onPrev, onNext]);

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
