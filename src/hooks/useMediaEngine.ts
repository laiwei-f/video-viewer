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
  resumeTime?: number,
  onResumed?: (seconds: number) => void
): UseMediaEngineResult {
  const [engineName, setEngineName] = useState('原生解码');
  const [error, setError] = useState<string | null>(null);
  const [qualities, setQualities] = useState<QualityLevel[]>([]);
  const [activeQuality, setActiveQuality] = useState<number>(-1);

  const hlsRef = useRef<HlsType | null>(null);
  const dashRef = useRef<DashJsType.MediaPlayerClass | null>(null);
  const dashRepIdMapRef = useRef<Map<number, string>>(new Map());
  const mpegtsRef = useRef<MpegtsType.Player | null>(null);
  const resumeRef = useRef<number | undefined>(resumeTime);
  const onResumedRef = useRef(onResumed);
  const hasAppliedResumeRef = useRef<string | null>(null);

  resumeRef.current = resumeTime;
  onResumedRef.current = onResumed;

  const loadedSourceRef = useRef<string | null>(null);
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
    dashRepIdMapRef.current.clear();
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
    const video = videoRef.current;
    if (video && video.hasAttribute('src')) {
      video.pause();
      video.removeAttribute('src');
      video.load();
    }
  }, [videoRef]);

  const itemId = item?.id ?? null;
  const itemFormat = item?.format ?? 'UNKNOWN';
  const itemLocalPath = item?.localPath;

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !itemId || !resolvedSrc) return;

    const sourceKey = `${itemId}|${resolvedSrc}`;
    // Prevent tearing down and reloading the active hardware decoder if source didn't change
    if (loadedSourceRef.current === sourceKey) {
      return;
    }
    loadedSourceRef.current = sourceKey;

    let cancelled = false;
    cleanup();
    setError(null);
    setQualities([]);
    setActiveQuality(-1);

    if (hasAppliedResumeRef.current !== sourceKey) {
      hasAppliedResumeRef.current = null;
    }

    const applyResume = () => {
      if (cancelled || hasAppliedResumeRef.current === sourceKey) return;
      const target = resumeRef.current;
      if (!target || target < 1.5 || !Number.isFinite(target)) {
        hasAppliedResumeRef.current = sourceKey;
        return;
      }
      const dur = video.duration;
      if (Number.isFinite(dur) && dur > 0) {
        if (target < dur - 1.5) {
          try {
            video.currentTime = target;
            hasAppliedResumeRef.current = sourceKey;
            onResumedRef.current?.(target);
          } catch {
            // retry on canplay
          }
        } else {
          hasAppliedResumeRef.current = sourceKey;
        }
      }
    };

    const handleNativeError = () => {
      if (cancelled) return;
      const code = video.error?.code;
      if (itemFormat === 'MKV' || itemFormat === 'AVI') {
        setError(`当前播放器内核无法直接解码该 ${itemFormat} 文件中的视频或音频编码（常见于 HEVC / AC3 / DTS）。建议转为 MP4 (H.264/AAC) 后观看。`);
      } else if (code === MediaError.MEDIA_ERR_NETWORK) {
        setError('网络请求中断或地址受跨域限制，请检查网络或确认本地文件未被移动。');
      } else if (code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED) {
        setError(`不支持的媒体源或文件位置失效（${itemFormat}），请确认文件未被移动或更换编码。`);
      } else {
        setError('视频解码出现异常，请重试或更换片源。');
      }
    };

    if (itemFormat === 'HLS' && !resolvedSrc.startsWith('blob:') && !itemLocalPath) {
      import('hls.js')
        .then(({default: Hls}) => {
          if (cancelled) return;
          if (Hls.isSupported()) {
            setEngineName('hls.js');
            const hls = new Hls({
              enableWorker: true,
              lowLatencyMode: false,
              maxBufferLength: 30,
              maxMaxBufferLength: 60,
              backBufferLength: 60,
            });
            hlsRef.current = hls;
            hls.attachMedia(video);
            hls.on(Hls.Events.MEDIA_ATTACHED, () => {
              if (!cancelled) hls.loadSource(resolvedSrc);
            });
            hls.on(Hls.Events.MANIFEST_PARSED, (_event, data) => {
              if (cancelled) return;
              const levels: QualityLevel[] = data.levels.map((lvl, idx) => ({
                index: idx,
                label: lvl.height ? `${lvl.height}p` : `${Math.round(lvl.bitrate / 1000)} kbps`,
                height: lvl.height,
                bitrate: lvl.bitrate,
              }));
              setQualities(levels);
              video.addEventListener('loadedmetadata', applyResume, {once: true});
              video.addEventListener('canplay', applyResume, {once: true});
            });
            hls.on(Hls.Events.ERROR, (_event, data) => {
              if (cancelled || !data.fatal) return;
              if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
                setError('HLS 流媒体网络加载失败，请确认地址支持跨域访问（CORS）。');
              } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
                hls.recoverMediaError();
              } else {
                setError('HLS 解码失败，无法继续播放。');
                hls.destroy();
              }
            });
          } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
            setEngineName('原生 HLS');
            video.src = resolvedSrc;
            video.addEventListener('loadedmetadata', applyResume, {once: true});
            video.addEventListener('canplay', applyResume, {once: true});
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
        loadedSourceRef.current = null;
        video.removeEventListener('loadedmetadata', applyResume);
        video.removeEventListener('canplay', applyResume);
        video.removeEventListener('error', handleNativeError);
        cleanup();
      };
    }

    if (itemFormat === 'DASH' && !resolvedSrc.startsWith('blob:') && !itemLocalPath) {
      import('dashjs')
        .then((dashjs) => {
          if (cancelled) return;
          try {
            setEngineName('dash.js');
            const player = dashjs.MediaPlayer().create();
            dashRef.current = player;
            player.updateSettings({
              streaming: {
                abr: {
                  limitBitrateByPortal: false,
                  usePixelRatioInLimitBitrateByPortal: false,
                  initialBitrate: {
                    video: 50000,
                  },
                  autoSwitchBitrate: {
                    video: false,
                    audio: false,
                  },
                },
                buffer: {
                  fastSwitchEnabled: true,
                  bufferTimeAtTopQuality: 30,
                  bufferTimeDefault: 20,
                  bufferToKeep: 30,
                },
              },
            });
            player.initialize(video, resolvedSrc, false);
            video.addEventListener('loadedmetadata', applyResume);
            video.addEventListener('canplay', applyResume);
            player.on(dashjs.MediaPlayer.events.STREAM_INITIALIZED, () => {
              if (cancelled) return;
              applyResume();
              try {
                const list = player.getRepresentationsByType('video') || [];
                const repMap = new Map<number, string>();
                const mapped = list
                  .map((rep, idx) => {
                    const repIndex = typeof rep.index === 'number' ? rep.index : idx;
                    if (rep.id) {
                      repMap.set(repIndex, rep.id);
                    }
                    const bitrate = rep.bandwidth || 0;
                    const baseLabel = rep.height
                      ? `${rep.height}p`
                      : `${Math.round(bitrate / 1000)} kbps`;
                    return {
                      index: repIndex,
                      id: rep.id,
                      label: baseLabel,
                      height: rep.height,
                      bitrate,
                    };
                  })
                  .sort(
                    (a, b) =>
                      (b.height || 0) - (a.height || 0) || (b.bitrate || 0) - (a.bitrate || 0)
                  );
                dashRepIdMapRef.current = repMap;
                setQualities(
                  mapped.map(({index, label, height, bitrate}) => ({
                    index,
                    label,
                    height,
                    bitrate,
                  }))
                );
                if (mapped.length > 0) {
                  const best = mapped[0];
                  const curRep = player.getCurrentRepresentationForType('video');
                  if (best.id && curRep?.id !== best.id) {
                    player.setRepresentationForTypeById('video', best.id, true);
                  } else if (!best.id) {
                    player.setRepresentationForTypeByIndex('video', best.index, true);
                  }
                  setActiveQuality(best.index);
                }
              } catch {
                // ignore
              }
            });
            player.on(dashjs.MediaPlayer.events.ERROR, () => {
              if (!cancelled) {
                setError('DASH 流媒体加载失败，请确认地址有效且允许跨域访问。');
              }
            });
          } catch {
            if (!cancelled) setError('无法初始化 DASH 解码引擎。');
          }
        })
        .catch(() => {
          if (!cancelled) setError('DASH 解码引擎加载失败。');
        });
      return () => {
        cancelled = true;
        loadedSourceRef.current = null;
        video.removeEventListener('loadedmetadata', applyResume);
        video.removeEventListener('canplay', applyResume);
        cleanup();
      };
    }

    if (itemFormat === 'FLV' || itemFormat === 'TS') {
      import('mpegts.js')
        .then(({default: mpegts}) => {
          if (cancelled) return;
          if (!mpegts.getFeatureList().mseLivePlayback) {
            setError(`当前环境不支持 ${itemFormat} 解复用播放。`);
            return;
          }
          try {
            setEngineName('mpegts.js');
            const player = mpegts.createPlayer(
              {
                type: itemFormat === 'FLV' ? 'flv' : 'mpegts',
                url: resolvedSrc,
                isLive: false,
                hasAudio: true,
                hasVideo: true,
              },
              {
                enableWorker: true,
                enableStashBuffer: false,
                lazyLoad: false,
                autoCleanupSourceBuffer: true,
                autoCleanupMaxBackwardDuration: 60,
                autoCleanupMinBackwardDuration: 30,
              }
            );
            mpegtsRef.current = player;
            player.attachMediaElement(video);
            player.load();
            player.on(mpegts.Events.ERROR, () => {
              if (!cancelled) {
                setError(`${itemFormat} 解复用失败，请检查文件编码是否为 H.264 / AAC。`);
              }
            });
            video.addEventListener('loadedmetadata', applyResume, {once: true});
            video.addEventListener('canplay', applyResume, {once: true});
          } catch {
            if (!cancelled) setError(`无法初始化 ${itemFormat} 解码器。`);
          }
        })
        .catch(() => {
          if (!cancelled) setError(`${itemFormat} 解码引擎加载失败。`);
        });
      return () => {
        cancelled = true;
        loadedSourceRef.current = null;
        video.removeEventListener('loadedmetadata', applyResume);
        video.removeEventListener('canplay', applyResume);
        cleanup();
      };
    }

    // Native HTML5 playback (direct disk asset URL, MP4, WebM, MOV, M4V, OGG, MKV fallback, cached Blob)
    setEngineName(
      itemLocalPath
        ? '本地路径直读'
        : resolvedSrc.startsWith('blob:')
          ? '本地直读'
          : '原生硬件解码'
    );
    video.src = resolvedSrc;
    video.load();
    video.addEventListener('loadedmetadata', applyResume);
    video.addEventListener('canplay', applyResume);
    video.addEventListener('error', handleNativeError);

    return () => {
      cancelled = true;
      loadedSourceRef.current = null;
      video.removeEventListener('loadedmetadata', applyResume);
      video.removeEventListener('canplay', applyResume);
      video.removeEventListener('error', handleNativeError);
      cleanup();
    };
  }, [videoRef, itemId, itemFormat, itemLocalPath, resolvedSrc, cleanup]);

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
          const repId = dashRepIdMapRef.current.get(index);
          if (repId) {
            dashRef.current.setRepresentationForTypeById('video', repId, true);
          } else {
            dashRef.current.setRepresentationForTypeByIndex('video', index, true);
          }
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
