import {useCallback, useEffect, useRef, useState} from 'react';
import type {QualityLevel, VideoItem} from '../types/media';
import type HlsType from 'hls.js';
import type * as DashJsType from 'dashjs';
import type MpegtsType from 'mpegts.js';

interface UseMediaEngineResult {
  engineName: string;
  error: string | null;
  qualities: QualityLevel[];
  activeQuality: number; // -1 for auto
  setQuality: (index: number) => void;
  clearError: () => void;
}

export function useMediaEngine(
  videoRef: React.RefObject<HTMLVideoElement | null>,
  item: VideoItem | null,
  resolvedSrc: string | null,
  resumeTime?: number
): UseMediaEngineResult {
  const [engineName, setEngineName] = useState('原生解码');
  const [error, setError] = useState<string | null>(null);
  const [qualities, setQualities] = useState<QualityLevel[]>([]);
  const [activeQuality, setActiveQuality] = useState<number>(-1);

  const hlsRef = useRef<HlsType | null>(null);
  const dashRef = useRef<DashJsType.MediaPlayerClass | null>(null);
  const mpegtsRef = useRef<MpegtsType.Player | null>(null);

  const cleanup = useCallback(() => {
    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }
    if (dashRef.current) {
      try {
        dashRef.current.reset();
      } catch {
        // ignore teardown errors
      }
      dashRef.current = null;
    }
    if (mpegtsRef.current) {
      try {
        mpegtsRef.current.pause();
        mpegtsRef.current.unload();
        mpegtsRef.current.detachMediaElement();
        mpegtsRef.current.destroy();
      } catch {
        // ignore teardown errors
      }
      mpegtsRef.current = null;
    }
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !item || !resolvedSrc) return;

    let cancelled = false;
    cleanup();
    setError(null);
    setQualities([]);
    setActiveQuality(-1);

    const applyResume = () => {
      if (resumeTime && resumeTime > 1 && Number.isFinite(resumeTime)) {
        try {
          if (video.duration && resumeTime < video.duration - 2) {
            video.currentTime = resumeTime;
          }
        } catch {
          // ignore
        }
      }
    };

    const handleNativeError = () => {
      const code = video.error?.code;
      if (item.format === 'MKV' || item.format === 'AVI') {
        setError(`当前播放器内核无法直接解码该 ${item.format} 文件中的视频或音频编码（常见于 HEVC / AC3 / DTS）。建议转为 MP4 (H.264/AAC) 后观看。`);
      } else if (code === MediaError.MEDIA_ERR_NETWORK) {
        setError('网络请求中断或地址受跨域限制，请检查网络或先缓存至本地。');
      } else if (code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED) {
        setError(`不支持的媒体源或编码格式（${item.format}），请确认链接有效或尝试其他封装。`);
      } else {
        setError('视频解码出现异常，请重试或更换片源。');
      }
    };

    if (item.format === 'HLS' && !resolvedSrc.startsWith('blob:')) {
      import('hls.js')
        .then(({default: Hls}) => {
          if (cancelled) return;
          if (Hls.isSupported()) {
            setEngineName('hls.js');
            const hls = new Hls({
              enableWorker: true,
              lowLatencyMode: true,
              backBufferLength: 60,
            });
            hlsRef.current = hls;
            hls.attachMedia(video);
            hls.on(Hls.Events.MEDIA_ATTACHED, () => {
              hls.loadSource(resolvedSrc);
            });
            hls.on(Hls.Events.MANIFEST_PARSED, (_event, data) => {
              const levels: QualityLevel[] = data.levels.map((lvl, idx) => ({
                index: idx,
                label: lvl.height ? `${lvl.height}p` : `${Math.round(lvl.bitrate / 1000)} kbps`,
                height: lvl.height,
                bitrate: lvl.bitrate,
              }));
              setQualities(levels);
              applyResume();
            });
            hls.on(Hls.Events.ERROR, (_event, data) => {
              if (data.fatal) {
                if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
                  setError('HLS 流媒体网络加载失败，请确认地址支持跨域访问（CORS）。');
                } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
                  hls.recoverMediaError();
                } else {
                  setError('HLS 解码失败，无法继续播放。');
                  hls.destroy();
                }
              }
            });
          } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
            setEngineName('原生 HLS');
            video.src = resolvedSrc;
            video.addEventListener('loadedmetadata', applyResume, {once: true});
            video.addEventListener('error', handleNativeError);
          } else {
            setError('当前环境不支持 HLS (.m3u8) 播放。');
          }
        })
        .catch(() => {
          if (!cancelled) setError('HLS 解码引擎加载失败。');
        });
      return () => {
        cancelled = true;
        video.removeEventListener('error', handleNativeError);
        cleanup();
      };
    }

    if (item.format === 'DASH' && !resolvedSrc.startsWith('blob:')) {
      import('dashjs')
        .then((dashjs) => {
          if (cancelled) return;
          try {
            setEngineName('dash.js');
            const player = dashjs.MediaPlayer().create();
            dashRef.current = player;
            player.initialize(video, resolvedSrc, false);
            player.on(dashjs.MediaPlayer.events.STREAM_INITIALIZED, () => {
              applyResume();
              try {
                const list = player.getRepresentationsByType('video') || [];
                setQualities(
                  list.map((rep, idx) => ({
                    index: idx,
                    label: rep.height ? `${rep.height}p` : `${Math.round((rep.bandwidth || 0) / 1000)} kbps`,
                    height: rep.height,
                    bitrate: rep.bandwidth,
                  }))
                );
              } catch {
                // ignore
              }
            });
            player.on(dashjs.MediaPlayer.events.ERROR, () => {
              setError('DASH 流媒体加载失败，请确认地址有效且允许跨域访问。');
            });
          } catch {
            setError('无法初始化 DASH 解码引擎。');
          }
        })
        .catch(() => {
          if (!cancelled) setError('DASH 解码引擎加载失败。');
        });
      return () => {
        cancelled = true;
        cleanup();
      };
    }

    if (item.format === 'FLV' || item.format === 'TS') {
      import('mpegts.js')
        .then(({default: mpegts}) => {
          if (cancelled) return;
          if (!mpegts.getFeatureList().mseLivePlayback) {
            setError(`当前环境不支持 ${item.format} 解复用播放。`);
            return;
          }
          try {
            setEngineName('mpegts.js');
            const player = mpegts.createPlayer({
              type: item.format === 'FLV' ? 'flv' : 'mpegts',
              url: resolvedSrc,
              isLive: false,
              hasAudio: true,
              hasVideo: true,
            });
            mpegtsRef.current = player;
            player.attachMediaElement(video);
            player.load();
            player.on(mpegts.Events.ERROR, () => {
              setError(`${item.format} 解复用失败，请检查文件编码是否为 H.264 / AAC。`);
            });
            video.addEventListener('loadedmetadata', applyResume, {once: true});
          } catch {
            setError(`无法初始化 ${item.format} 解码器。`);
          }
        })
        .catch(() => {
          if (!cancelled) setError(`${item.format} 解码引擎加载失败。`);
        });
      return () => {
        cancelled = true;
        cleanup();
      };
    }

    // Native HTML5 playback (MP4, WebM, MOV, M4V, OGG, MKV fallback, cached Blob)
    setEngineName(resolvedSrc.startsWith('blob:') ? '本地/缓存直读' : '原生硬件解码');
    video.src = resolvedSrc;
    video.load();
    video.addEventListener('loadedmetadata', applyResume, {once: true});
    video.addEventListener('error', handleNativeError);

    return () => {
      cancelled = true;
      video.removeEventListener('error', handleNativeError);
      cleanup();
    };
  }, [videoRef, item, resolvedSrc, resumeTime, cleanup]);

  const setQuality = useCallback((index: number) => {
    setActiveQuality(index);
    if (hlsRef.current) {
      hlsRef.current.currentLevel = index;
    } else if (dashRef.current) {
      try {
        if (index === -1) {
          dashRef.current.updateSettings({
            streaming: {abr: {autoSwitchBitrate: {video: true}}},
          });
        } else {
          dashRef.current.updateSettings({
            streaming: {abr: {autoSwitchBitrate: {video: false}}},
          });
          dashRef.current.setRepresentationForTypeByIndex('video', index);
        }
      } catch {
        // ignore
      }
    }
  }, []);

  const clearError = useCallback(() => setError(null), []);

  return {
    engineName,
    error,
    qualities,
    activeQuality,
    setQuality,
    clearError,
  };
}
