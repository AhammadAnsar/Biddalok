/**
 * Dedicated Web Worker for On-Device Face Detection & Embedding Extraction
 *
 * Offloads YuNet + SFace ONNX Runtime Web inference off the main UI thread so
 * low-end smartphones, laptops, and desktop browsers remain smooth and responsive.
 * Receives an explicit trusted `assetBaseUrl` (and optional IPC-loaded model buffers)
 * from the main thread — never derives asset roots from worker location.
 */
import {
  initFaceAiEngine,
  resetFaceAiEngine,
  runFaceDetectionAndEmbeddingFromRgba,
  getFaceAiEngineStatus,
} from '../services/attendance/faceAiEngine';

self.onmessage = async (event: MessageEvent) => {
  const { id, type, payload } = event.data || {};
  try {
    if (type === 'init') {
      const detectorBytes = payload?.detectorBuffer ? new Uint8Array(payload.detectorBuffer) : undefined;
      const embedderBytes = payload?.embedderBuffer ? new Uint8Array(payload.embedderBuffer) : undefined;
      const status = await initFaceAiEngine({
        assetBaseUrl: typeof payload?.assetBaseUrl === 'string' ? payload.assetBaseUrl : undefined,
        detectorBytes,
        embedderBytes,
        preferWebGpu: payload?.preferWebGpu !== false,
      });
      self.postMessage({ id, ok: true, result: status });
      return;
    }
    if (type === 'reset') {
      resetFaceAiEngine();
      self.postMessage({ id, ok: true, result: { ok: true } });
      return;
    }
    if (type === 'status') {
      self.postMessage({ id, ok: true, result: getFaceAiEngineStatus() });
      return;
    }
    if (type === 'infer') {
      const rgba = new Uint8ClampedArray(payload.buffer);
      const res = await runFaceDetectionAndEmbeddingFromRgba({
        rgba,
        width: payload.width,
        height: payload.height,
        extractEmbedding: Boolean(payload.extractEmbedding),
        scoreThreshold: payload.scoreThreshold,
      });
      self.postMessage({ id, ok: true, result: res });
      return;
    }
    self.postMessage({ id, ok: false, error: `Unknown worker message type: ${type}` });
  } catch (err: any) {
    self.postMessage({ id, ok: false, error: err?.message || 'Face inference worker error' });
  }
};
