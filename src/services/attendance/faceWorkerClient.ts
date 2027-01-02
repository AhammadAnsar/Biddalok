/**
 * Main-Thread Client for the Dedicated Face Inference Web Worker
 *
 * Uses zero-copy ArrayBuffer transfer to keep mobile/desktop UI at 60 FPS during
 * YuNet + SFace ONNX inference. Gracefully falls back to direct in-process execution
 * when Web Workers are unavailable (e.g. Node test environments).
 */
import {
  initFaceAiEngine,
  runFaceDetectionAndEmbeddingFromRgba,
  type FaceEngineStatus,
  type FaceInferenceResult,
} from './faceAiEngine';

let workerInstance: Worker | null = null;
let workerFailed = false;
let reqSeq = 1;
const pending = new Map<number, { resolve: (v: any) => void; reject: (e: any) => void }>();

function getOrCreateWorker(): Worker | null {
  if (workerFailed || typeof Worker === 'undefined') return null;
  if (workerInstance) return workerInstance;
  try {
    const w = new Worker(new URL('../../workers/faceInferenceWorker.ts', import.meta.url), {
      type: 'module',
    });
    w.onmessage = (ev: MessageEvent) => {
      const { id, ok, result, error } = ev.data || {};
      const entry = pending.get(id);
      if (!entry) return;
      pending.delete(id);
      if (ok) entry.resolve(result);
      else entry.reject(new Error(error || 'Face worker error'));
    };
    w.onerror = () => {
      workerFailed = true;
      for (const entry of pending.values()) {
        entry.reject(new Error('Face inference worker terminated'));
      }
      pending.clear();
      workerInstance = null;
    };
    workerInstance = w;
    return w;
  } catch {
    workerFailed = true;
    return null;
  }
}

function callWorker<T>(type: string, payload: any, transfer?: Transferable[]): Promise<T> {
  const w = getOrCreateWorker();
  if (!w) {
    return Promise.reject(new Error('WORKER_UNAVAILABLE'));
  }
  return new Promise<T>((resolve, reject) => {
    const id = reqSeq++;
    pending.set(id, { resolve, reject });
    if (transfer && transfer.length > 0) {
      w.postMessage({ id, type, payload }, transfer);
    } else {
      w.postMessage({ id, type, payload });
    }
  });
}

export async function initializeFaceEngine(): Promise<FaceEngineStatus> {
  try {
    return await callWorker<FaceEngineStatus>('init', { preferWebGpu: true });
  } catch {
    return initFaceAiEngine({ preferWebGpu: true });
  }
}

export async function inferFaceFrame(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  extractEmbedding = true,
  scoreThreshold = 0.65
): Promise<FaceInferenceResult> {
  const w = getOrCreateWorker();
  if (w) {
    try {
      const copy = new Uint8ClampedArray(rgba);
      return await callWorker<FaceInferenceResult>(
        'infer',
        { buffer: copy.buffer, width, height, extractEmbedding, scoreThreshold },
        [copy.buffer]
      );
    } catch {
      // Fallback to direct in-process inference if worker fails
    }
  }
  return runFaceDetectionAndEmbeddingFromRgba({
    rgba,
    width,
    height,
    extractEmbedding,
    scoreThreshold,
  });
}

export function extractVideoFrameRgba(
  video: HTMLVideoElement,
  canvas: HTMLCanvasElement,
  maxWidth = 640
): { rgba: Uint8ClampedArray; width: number; height: number } | null {
  if (!video || video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) {
    return null;
  }
  const targetW = Math.min(maxWidth, video.videoWidth);
  const scale = targetW / video.videoWidth;
  const targetH = Math.max(1, Math.round(video.videoHeight * scale));
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(video, 0, 0, targetW, targetH);
  const imgData = ctx.getImageData(0, 0, targetW, targetH);
  return { rgba: imgData.data, width: targetW, height: targetH };
}
