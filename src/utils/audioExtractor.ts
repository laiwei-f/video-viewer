// Client-side lossless PCM WAV audio extractor using Web Audio API (zero server upload)

export interface WebAudioExtractOptions {
  startSec?: number;
  endSec?: number;
  onProgress?: (percent: number, stage: string) => void;
}

const MAX_BROWSER_BYTES = 250 * 1024 * 1024; // 250 MB safety cap to avoid OOM in browser tabs

function writeString(view: DataView, offset: number, str: string) {
  for (let i = 0; i < str.length; i++) {
    view.setUint8(offset + i, str.charCodeAt(i));
  }
}

function encodeAudioBufferToWav(
  buffer: AudioBuffer,
  startSec = 0,
  endSec = buffer.duration
): Blob {
  const sampleRate = buffer.sampleRate;
  const numChannels = Math.min(2, buffer.numberOfChannels);
  const safeStart = Math.max(0, Math.min(buffer.duration, startSec));
  const safeEnd = Math.max(safeStart + 0.05, Math.min(buffer.duration, endSec));
  const startFrame = Math.floor(safeStart * sampleRate);
  const endFrame = Math.floor(safeEnd * sampleRate);
  const frameCount = Math.max(1, endFrame - startFrame);

  const bytesPerSample = 2; // 16-bit signed PCM
  const blockAlign = numChannels * bytesPerSample;
  const dataSize = frameCount * blockAlign;
  const arrayBuffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(arrayBuffer);

  writeString(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeString(view, 8, 'WAVE');
  writeString(view, 12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true);  // linear PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true); // bits per sample
  writeString(view, 36, 'data');
  view.setUint32(40, dataSize, true);

  const channels: Float32Array[] = [];
  for (let ch = 0; ch < numChannels; ch++) {
    channels.push(buffer.getChannelData(ch));
  }

  let offset = 44;
  for (let i = startFrame; i < endFrame; i++) {
    for (let ch = 0; ch < numChannels; ch++) {
      const sample = Math.max(-1, Math.min(1, channels[ch][i] ?? 0));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += 2;
    }
  }

  return new Blob([arrayBuffer], {type: 'audio/wav'});
}

function sanitizeFileName(name: string): string {
  return name.replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '_').trim().slice(0, 100) || 'audio';
}

export async function extractWavInBrowser(
  source: {file?: File; url?: string; title: string},
  options: WebAudioExtractOptions = {}
): Promise<{blob: Blob; fileName: string; duration: number}> {
  const {startSec, endSec, onProgress} = options;

  let arrayBuffer: ArrayBuffer;
  if (source.file) {
    if (source.file.size > MAX_BROWSER_BYTES) {
      throw new Error('文件超过 250MB，网页端内存可能不足，建议使用 Windows 桌面版（ffmpeg）快速提取');
    }
    onProgress?.(20, '正在读取视频文件…');
    arrayBuffer = await source.file.arrayBuffer();
  } else if (source.url) {
    onProgress?.(15, '正在读取视频数据…');
    const resp = await fetch(source.url);
    if (!resp.ok) {
      throw new Error('无法读取该视频资源（可能受跨域限制）');
    }
    const lenHeader = Number(resp.headers.get('content-length') || 0);
    if (lenHeader > MAX_BROWSER_BYTES) {
      throw new Error('视频超过 250MB，网页端内存可能不足，建议使用 Windows 桌面版提取');
    }
    arrayBuffer = await resp.arrayBuffer();
  } else {
    throw new Error('当前视频没有可用的数据源');
  }

  onProgress?.(55, '正在解码音轨…');
  const AudioCtx = window.AudioContext || (window as unknown as {webkitAudioContext: typeof AudioContext}).webkitAudioContext;
  if (!AudioCtx) {
    throw new Error('当前浏览器不支持 Web Audio 解码');
  }

  const ctx = new AudioCtx();
  try {
    const decoded = await ctx.decodeAudioData(arrayBuffer.slice(0));
    onProgress?.(82, '正在封装无损 WAV 文件…');
    const safeStart = startSec !== undefined && startSec >= 0 ? startSec : 0;
    const safeEnd = endSec !== undefined && endSec > safeStart ? endSec : decoded.duration;
    const blob = encodeAudioBufferToWav(decoded, safeStart, safeEnd);

    const suffix =
      startSec !== undefined && endSec !== undefined
        ? `_${Math.floor(safeStart)}-${Math.floor(safeEnd)}s`
        : '_audio';
    const fileName = `${sanitizeFileName(source.title)}${suffix}.wav`;
    onProgress?.(100, '提取完成');

    return {
      blob,
      fileName,
      duration: Math.max(0, Math.min(decoded.duration, safeEnd) - safeStart),
    };
  } catch {
    throw new Error('未能解码该视频的音轨（可能为静音视频或浏览器不支持该编码）');
  } finally {
    ctx.close().catch(() => {});
  }
}

export function triggerBlobDownload(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
