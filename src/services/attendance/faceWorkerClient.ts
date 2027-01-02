/**
 * Main-Thread Client for the Dedicated Face Inference Web Worker
 *
 * - Resolves the trusted `assetBaseUrl` on the main thread (never from worker location).
 * - In packaged Electron desktop, reads allowlisted ONNX model bytes via secure IPC
 *   (`desktopApi.faceModels.readAsset`) and transfers them zero-copy to the worker,
 *   while still enforcing mandatory SHA-256 verification inside `faceAiEngine.ts`.
 * - Supports clean retry/error-state recovery via `resetFaceEngine()`.
 * - Provides `checkOfflineFaceAssetsReady()` so the mobile PWA never claims offline
 *   face readiness before all models and ORT runtime assets are cached.
 */
import {
  FACE_MODEL_MANIFEST_FALLBACK,
  initFaceAiEngine,
  resetFaceAiEngine,
  runFaceDetectionAndEmbeddingFromRgba,
  type FaceEngineStatus,
  type FaceInferenceResult,
} from './faceAiEngine';
import { resolveTrustedAssetBaseUrl } from './faceAssetResolver';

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

async function tryReadDesktopModelBytes(): Promise<{
  detectorBytes?: Uint8Array;
  embedderBytes?: Uint8Array;
}> {
  const readAsset =
    typeof window !== 'undefined' ? (window as any)?.desktopApi?.faceModels?.readAsset : null;
  if (typeof readAsset !== 'function') {
    return {};
  }
  const [detRaw, embRaw] = await Promise.all([
    readAsset('models/face/face_detection_yunet_2023mar.onnx'),
    readAsset('models/face/face_recognition_sface_2021dec_int8.onnx'),
  ]);
  const toU8 = (v: any): Uint8Array => (v instanceof Uint8Array ? new Uint8Array(v) : new Uint8Array(v));
  return {
    detectorBytes: toU8(detRaw),
    embedderBytes: toU8(embRaw),
  };
}

export async function resetFaceEngine(): Promise<void> {
  resetFaceAiEngine();
  if (workerInstance) {
    try {
      await callWorker('reset', {});
    } catch {
      try {
        workerInstance.terminate();
      } catch {}
      workerInstance = null;
    }
  }
  workerFailed = false;
}

export async function initializeFaceEngine(): Promise<FaceEngineStatus> {
  const assetBaseUrl =
    typeof window !== 'undefined' && window.location?.href
      ? resolveTrustedAssetBaseUrl(window.location.href)
      : '';

  const ipcModels = await tryReadDesktopModelBytes().catch(() => ({} as {
    detectorBytes?: Uint8Array;
    embedderBytes?: Uint8Array;
  }));

  const w = getOrCreateWorker();
  if (w) {
    try {
      const transfer: Transferable[] = [];
      let detectorBuffer: ArrayBuffer | undefined;
      let embedderBuffer: ArrayBuffer | undefined;
      if (ipcModels.detectorBytes) {
        const copy = new Uint8Array(ipcModels.detectorBytes);
        detectorBuffer = copy.buffer;
        transfer.push(copy.buffer);
      }
      if (ipcModels.embedderBytes) {
        const copy = new Uint8Array(ipcModels.embedderBytes);
        embedderBuffer = copy.buffer;
        transfer.push(copy.buffer);
      }
      return await callWorker<FaceEngineStatus>(
        'init',
        { preferWebGpu: true, assetBaseUrl, detectorBuffer, embedderBuffer },
        transfer
      );
    } catch (workerErr: any) {
      // If SHA-256 or model integrity failed, surface the error directly — never mask integrity failures
      const msg = String(workerErr?.message || '');
      if (/SHA-256|integrity|HTML|size mismatch/i.test(msg)) {
        throw workerErr;
      }
      // Only fall back to main-thread execution if the Web Worker itself could not run
    }
  }

  return initFaceAiEngine({
    preferWebGpu: true,
    assetBaseUrl,
    detectorBytes: ipcModels.detectorBytes,
    embedderBytes: ipcModels.embedderBytes,
  });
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
  const imageData = ctx.getImageData(0, 0, targetW, targetH);
  return { rgba: imageData.data, width: targetW, height: targetH };
}

/**
 * Verifies whether all required ONNX models & ORT WASM runtime assets are cached
 * in Cache Storage (for offline PWA face readiness) or available locally on desktop.
 */
export async function checkOfflineFaceAssetsReady(): Promise<{
  ready: boolean;
  missing: string[];
}> {
  if (typeof window !== 'undefined' && (window as any)?.desktopApi?.faceModels?.readAsset) {
    return { ready: true, missing: [] };
  }
  const required = [
    FACE_MODEL_MANIFEST_FALLBACK.detector.url,
    FACE_MODEL_MANIFEST_FALLBACK.embedder.url,
    '/models/face/manifest.json',
    '/models/ort/ort-wasm-simd-threaded.mjs',
    '/models/ort/ort-wasm-simd-threaded.wasm',
  ];
  if (typeof caches === 'undefined') {
    return { ready: false, missing: required };
  }
  const missing: string[] = [];
  for (const url of required) {
    try {
      const hit = await caches.match(url);
      if (!hit || !hit.ok) missing.push(url);
    } catch {
      missing.push(url);
    }
  }
  return { ready: missing.length === 0, missing };
}
