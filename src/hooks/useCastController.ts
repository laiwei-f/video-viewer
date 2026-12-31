import {useCallback, useEffect, useState} from 'react';

type RemotePlaybackState = 'connecting' | 'connected' | 'disconnected';

interface WebKitVideoElement extends Omit<HTMLVideoElement, 'remote'> {
  webkitShowPlaybackTargetPicker?: () => void;
  remote?: RemotePlayback;
}

export interface CastController {
  canRemotePlayback: boolean;
  canAirPlay: boolean;
  deviceAvailable: boolean;
  castState: RemotePlaybackState;
  lastError: string | null;
  promptRemoteCast: () => Promise<boolean>;
  promptAirPlay: () => boolean;
  clearCastError: () => void;
}

export function useCastController(videoRef: React.RefObject<HTMLVideoElement | null>): CastController {
  const [canRemotePlayback, setCanRemotePlayback] = useState(false);
  const [canAirPlay, setCanAirPlay] = useState(false);
  const [deviceAvailable, setDeviceAvailable] = useState(false);
  const [castState, setCastState] = useState<RemotePlaybackState>('disconnected');
  const [lastError, setLastError] = useState<string | null>(null);

  useEffect(() => {
    const video = videoRef.current as WebKitVideoElement | null;
    if (!video) return;

    const hasRemote = typeof video.remote !== 'undefined' && typeof video.remote.prompt === 'function';
    const hasAirPlay = typeof video.webkitShowPlaybackTargetPicker === 'function';
    setCanRemotePlayback(hasRemote);
    setCanAirPlay(hasAirPlay);

    if (!hasRemote || !video.remote) return;

    const remote = video.remote;
    let watchId: number | undefined;
    let active = true;

    const syncState = () => {
      if (active) setCastState(remote.state);
    };

    remote.addEventListener('connecting', syncState);
    remote.addEventListener('connect', syncState);
    remote.addEventListener('disconnect', syncState);
    syncState();

    remote
      .watchAvailability((available) => {
        if (active) setDeviceAvailable(available);
      })
      .then((id) => {
        watchId = id;
      })
      .catch(() => {
        // Availability monitoring is blocked in some desktop browsers; prompt may still work
      });

    return () => {
      active = false;
      remote.removeEventListener('connecting', syncState);
      remote.removeEventListener('connect', syncState);
      remote.removeEventListener('disconnect', syncState);
      if (watchId !== undefined) {
        remote.cancelWatchAvailability(watchId).catch(() => {});
      }
    };
  }, [videoRef]);

  const promptRemoteCast = useCallback(async () => {
    setLastError(null);
    const video = videoRef.current as WebKitVideoElement | null;
    if (!video?.remote?.prompt) {
      setLastError('当前浏览器暂不支持原生 Remote Playback 投屏，请使用下方局域网链接或 Chrome 浏览器投屏。');
      return false;
    }
    try {
      await video.remote.prompt();
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (/cancel|abort/i.test(msg)) {
        return false;
      }
      setLastError('未在局域网内发现可投屏电视设备，请确认电视与本设备处于同一 Wi-Fi 网络。');
      return false;
    }
  }, [videoRef]);

  const promptAirPlay = useCallback(() => {
    setLastError(null);
    const video = videoRef.current as WebKitVideoElement | null;
    if (!video?.webkitShowPlaybackTargetPicker) {
      setLastError('AirPlay 仅在 Safari（iPhone / iPad / Mac）环境下可用。');
      return false;
    }
    try {
      video.webkitShowPlaybackTargetPicker();
      return true;
    } catch {
      setLastError('无法打开 AirPlay 设备选择器。');
      return false;
    }
  }, [videoRef]);

  const clearCastError = useCallback(() => setLastError(null), []);

  return {
    canRemotePlayback,
    canAirPlay,
    deviceAvailable,
    castState,
    lastError,
    promptRemoteCast,
    promptAirPlay,
    clearCastError,
  };
}
