/**
 * Biddalok On-Device Face AI Engine (ONNX Runtime Web — WebGPU + WASM Baseline)
 *
 * Models (100% Open-Source, Redistributable, Zero Cloud Dependency):
 * - Face Detection + 5 Landmarks: OpenCV Zoo YuNet (`face_detection_yunet_2023mar.onnx`, MIT, 232 KB)
 * - Face Embedding (128-D): OpenCV Zoo SFace INT8 (`face_recognition_sface_2021dec_int8.onnx`, Apache-2.0, 9.9 MB)
 *
 * Security & Performance:
 * - Verifies SHA-256 integrity of both ONNX weights against `/models/face/manifest.json` before session creation.
 * - Uses local `/models/ort/` WASM binaries (never fetches from external CDNs).
 * - Prefers WebGPU when available, falling back automatically to WASM SIMD baseline.
 */

import * as ort from 'onnxruntime-web';
import { verifyBufferSha256 } from './faceTemplateCrypto';
import { l2Normalize } from './faceMatcher';
import type { DetectedFaceBox } from './faceQualityAndPad';

export const YUNET_INPUT_SIZE = 640;
export const SFACE_INPUT_SIZE = 112;

export const FACE_MODEL_MANIFEST_FALLBACK = {
  bundleVersion: '2026.01-yunet-sface-int8',
  templateVersion: 'sface_2021dec_int8_v1',
  detector: {
    id: 'yunet_2023mar',
    url: '/models/face/face_detection_yunet_2023mar.onnx',
    sha256: '8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4',
  },
  embedder: {
    id: 'sface_2021dec_int8',
    url: '/models/face/face_recognition_sface_2021dec_int8.onnx',
    sha256: '2b0e941e6f16cc048c20aee0c8e31f569118f65d702914540f7bfdc14048d78a',
  },
  wasmBasePath: '/models/ort/',
};

// Standard ArcFace/SFace 112x112 5-point reference coordinates:
// [rightEye, leftEye, noseTip, rightMouth, leftMouth]
const SFACE_REF_LANDMARKS: ReadonlyArray<[number, number]> = [
  [38.2946, 51.6963],
  [73.5318, 51.5014],
  [56.0252, 71.7366],
  [41.5493, 92.3655],
  [70.7299, 92.2041],
];

export interface FaceEngineStatus {
  initialized: boolean;
  executionProvider: 'webgpu' | 'wasm' | 'uninitialized';
  modelBundleVersion: string;
  templateVersion: string;
  detectorLoadMs: number;
  embedderLoadMs: number;
}

export interface FaceInferenceResult {
  faces: DetectedFaceBox[];
  embedding: number[] | null;
  detectMs: number;
  embedMs: number;
  executionProvider: 'webgpu' | 'wasm';
}

import {
  assertNotHtmlAssetResponse,
  buildTrustedAssetUrl,
  resolveTrustedAssetBaseUrl,
} from './faceAssetResolver';

let detectorSession: ort.InferenceSession | null = null;
let embedderSession: ort.InferenceSession | null = null;
let activeProvider: 'webgpu' | 'wasm' | 'uninitialized' = 'uninitialized';
let loadTimings = { detectorLoadMs: 0, embedderLoadMs: 0 };
let initPromise: Promise<FaceEngineStatus> | null = null;

export function resolveAssetBaseUrl(explicitHref?: string): string {
  return resolveTrustedAssetBaseUrl(explicitHref);
}

export function buildAssetUrl(relPath: string, explicitBaseUrl?: string): string {
  return buildTrustedAssetUrl(relPath, explicitBaseUrl);
}

export function resetFaceAiEngine(): void {
  initPromise = null;
  detectorSession = null;
  embedderSession = null;
  activeProvider = 'uninitialized';
  loadTimings = { detectorLoadMs: 0, embedderLoadMs: 0 };
}

async function fetchVerifiedModelBytes(
  url: string,
  expectedSha256: string,
  expectedSizeBytes?: number,
  localBytesOverride?: Uint8Array
): Promise<Uint8Array> {
  let bytes: Uint8Array;
  if (localBytesOverride) {
    bytes = localBytesOverride;
  } else {
    const resp = await fetch(url);
    if (!resp.ok) {
      throw new Error(`Failed to fetch face model ${url} (HTTP ${resp.status})`);
    }
    const ct = resp.headers?.get?.('content-type') || '';
    const buf = await resp.arrayBuffer();
    bytes = new Uint8Array(buf);
    assertNotHtmlAssetResponse(bytes, ct, url);
  }

  assertNotHtmlAssetResponse(bytes, null, url);

  if (typeof expectedSizeBytes === 'number' && expectedSizeBytes > 0 && bytes.byteLength !== expectedSizeBytes) {
    throw new Error(
      `Model size mismatch for ${url}: expected ${expectedSizeBytes} bytes, got ${bytes.byteLength} bytes`
    );
  }

  if (expectedSha256) {
    const ok = await verifyBufferSha256(bytes, expectedSha256);
    if (!ok) {
      throw new Error(`SHA-256 integrity verification failed for model asset: ${url}`);
    }
  }
  return bytes;
}

/**
 * Initializes YuNet + SFace ONNX Runtime sessions with mandatory SHA-256 integrity checks.
 * Accepts explicit `assetBaseUrl` (passed from main thread to Web Worker) and optional
 * pre-read `detectorBytes`/`embedderBytes` (e.g., from Electron allowlisted IPC or Node tests).
 */
export async function initFaceAiEngine(options?: {
  assetBaseUrl?: string;
  detectorBytes?: Uint8Array;
  embedderBytes?: Uint8Array;
  preferWebGpu?: boolean;
}): Promise<FaceEngineStatus> {
  if (detectorSession && embedderSession && activeProvider !== 'uninitialized') {
    return {
      initialized: true,
      executionProvider: activeProvider,
      modelBundleVersion: FACE_MODEL_MANIFEST_FALLBACK.bundleVersion,
      templateVersion: FACE_MODEL_MANIFEST_FALLBACK.templateVersion,
      ...loadTimings,
    };
  }
  if (initPromise) return initPromise;

  initPromise = (async () => {
    try {
      const trustedBase = options?.assetBaseUrl
        ? options.assetBaseUrl.replace(/\/+$/, '')
        : resolveTrustedAssetBaseUrl();

      // Configure local WASM binaries (zero CDN dependency)
      if (!options?.detectorBytes || trustedBase) {
        const wasmUrl = buildTrustedAssetUrl(FACE_MODEL_MANIFEST_FALLBACK.wasmBasePath, trustedBase);
        ort.env.wasm.wasmPaths = wasmUrl.endsWith('/') ? wasmUrl : `${wasmUrl}/`;
      }
      ort.env.wasm.numThreads = 1; // Reliable across iOS Safari, Android Chrome & Electron without COOP/COEP headers

      // Expected sizes matching bundled manifest.json
      const DETECTOR_EXPECTED_BYTES = 232589;
      const EMBEDDER_EXPECTED_BYTES = 9896933;

      const detectorBytes = await fetchVerifiedModelBytes(
        buildTrustedAssetUrl(FACE_MODEL_MANIFEST_FALLBACK.detector.url, trustedBase),
        FACE_MODEL_MANIFEST_FALLBACK.detector.sha256,
        DETECTOR_EXPECTED_BYTES,
        options?.detectorBytes
      );
      const embedderBytes = await fetchVerifiedModelBytes(
        buildTrustedAssetUrl(FACE_MODEL_MANIFEST_FALLBACK.embedder.url, trustedBase),
        FACE_MODEL_MANIFEST_FALLBACK.embedder.sha256,
        EMBEDDER_EXPECTED_BYTES,
        options?.embedderBytes
      );

      const hasWebGpu =
        Boolean(options?.preferWebGpu !== false) &&
        typeof navigator !== 'undefined' &&
        Boolean((navigator as any).gpu);

      const createPair = async (provider: 'webgpu' | 'wasm') => {
        const t0 = performance.now();
        const det = await ort.InferenceSession.create(detectorBytes, {
          executionProviders: [provider],
        });
        const t1 = performance.now();
        const emb = await ort.InferenceSession.create(embedderBytes, {
          executionProviders: [provider],
        });
        const t2 = performance.now();
        return {
          det,
          emb,
          detectorLoadMs: Math.round(t1 - t0),
          embedderLoadMs: Math.round(t2 - t1),
        };
      };

      if (hasWebGpu) {
        try {
          const pair = await createPair('webgpu');
          detectorSession = pair.det;
          embedderSession = pair.emb;
          activeProvider = 'webgpu';
          loadTimings = {
            detectorLoadMs: pair.detectorLoadMs,
            embedderLoadMs: pair.embedderLoadMs,
          };
        } catch {
          const pair = await createPair('wasm');
          detectorSession = pair.det;
          embedderSession = pair.emb;
          activeProvider = 'wasm';
          loadTimings = {
            detectorLoadMs: pair.detectorLoadMs,
            embedderLoadMs: pair.embedderLoadMs,
          };
        }
      } else {
        const pair = await createPair('wasm');
        detectorSession = pair.det;
        embedderSession = pair.emb;
        activeProvider = 'wasm';
        loadTimings = {
          detectorLoadMs: pair.detectorLoadMs,
          embedderLoadMs: pair.embedderLoadMs,
        };
      }

      return {
        initialized: true,
        executionProvider: activeProvider,
        modelBundleVersion: FACE_MODEL_MANIFEST_FALLBACK.bundleVersion,
        templateVersion: FACE_MODEL_MANIFEST_FALLBACK.templateVersion,
        ...loadTimings,
      };
    } catch (err) {
      resetFaceAiEngine();
      throw err;
    }
  })();

  return initPromise;
}

export function getFaceAiEngineStatus(): FaceEngineStatus {
  return {
    initialized: Boolean(detectorSession && embedderSession),
    executionProvider: activeProvider,
    modelBundleVersion: FACE_MODEL_MANIFEST_FALLBACK.bundleVersion,
    templateVersion: FACE_MODEL_MANIFEST_FALLBACK.templateVersion,
    ...loadTimings,
  };
}

// ============================================================================
// YuNet Preprocessing & Anchor-Free 3-Stride Decoder + NMS
// ============================================================================
function preprocessRgbaForYuNet(
  rgba: Uint8ClampedArray,
  srcW: number,
  srcH: number
): { tensor: ort.Tensor; scaleX: number; scaleY: number } {
  const dstW = YUNET_INPUT_SIZE;
  const dstH = YUNET_INPUT_SIZE;
  const plane = dstW * dstH;
  const data = new Float32Array(3 * plane);
  const scaleX = srcW / dstW;
  const scaleY = srcH / dstH;

  for (let y = 0; y < dstH; y += 1) {
    const sy = Math.min(srcH - 1, Math.floor(y * scaleY));
    const rowOff = sy * srcW;
    const dstRowOff = y * dstW;
    for (let x = 0; x < dstW; x += 1) {
      const sx = Math.min(srcW - 1, Math.floor(x * scaleX));
      const pIdx = (rowOff + sx) * 4;
      const outIdx = dstRowOff + x;
      // YuNet expects BGR channel order in 0..255 float32
      data[outIdx] = rgba[pIdx + 2]; // B
      data[plane + outIdx] = rgba[pIdx + 1]; // G
      data[2 * plane + outIdx] = rgba[pIdx]; // R
    }
  }

  return {
    tensor: new ort.Tensor('float32', data, [1, 3, dstH, dstW]),
    scaleX,
    scaleY,
  };
}

function iou(a: DetectedFaceBox, b: DetectedFaceBox): number {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.width, b.x + b.width);
  const y2 = Math.min(a.y + a.height, b.y + b.height);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  if (inter <= 0) return 0;
  const union = a.width * a.height + b.width * b.height - inter;
  return union > 0 ? inter / union : 0;
}

function decodeYuNetOutputs(
  outputs: Record<string, ort.Tensor>,
  scaleX: number,
  scaleY: number,
  scoreThreshold = 0.65,
  nmsThreshold = 0.3
): DetectedFaceBox[] {
  const strides = [8, 16, 32];
  const candidates: DetectedFaceBox[] = [];

  for (const stride of strides) {
    const cls = outputs[`cls_${stride}`]?.data as Float32Array | undefined;
    const obj = outputs[`obj_${stride}`]?.data as Float32Array | undefined;
    const bbox = outputs[`bbox_${stride}`]?.data as Float32Array | undefined;
    const kps = outputs[`kps_${stride}`]?.data as Float32Array | undefined;
    if (!cls || !obj || !bbox || !kps) continue;

    const cols = Math.floor(YUNET_INPUT_SIZE / stride);
    const rows = Math.floor(YUNET_INPUT_SIZE / stride);

    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        const idx = r * cols + c;
        const clsScore = Math.max(0, Math.min(1, cls[idx]));
        const objScore = Math.max(0, Math.min(1, obj[idx]));
        const score = Math.sqrt(clsScore * objScore);
        if (score < scoreThreshold) continue;

        const cx = (c + bbox[idx * 4]) * stride;
        const cy = (r + bbox[idx * 4 + 1]) * stride;
        const w = Math.exp(bbox[idx * 4 + 2]) * stride;
        const h = Math.exp(bbox[idx * 4 + 3]) * stride;
        const x1 = (cx - w / 2) * scaleX;
        const y1 = (cy - h / 2) * scaleY;

        const landmarks: Array<[number, number]> = [];
        for (let k = 0; k < 5; k += 1) {
          const lx = (c + kps[idx * 10 + k * 2]) * stride * scaleX;
          const ly = (r + kps[idx * 10 + k * 2 + 1]) * stride * scaleY;
          landmarks.push([lx, ly]);
        }

        candidates.push({
          x: Math.max(0, x1),
          y: Math.max(0, y1),
          width: Math.max(1, w * scaleX),
          height: Math.max(1, h * scaleY),
          score: Number(score.toFixed(4)),
          landmarks,
        });
      }
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  const kept: DetectedFaceBox[] = [];
  for (const cand of candidates) {
    if (kept.every((k) => iou(k, cand) < nmsThreshold)) {
      kept.push(cand);
    }
  }
  return kept;
}

// ============================================================================
// 5-Point Similarity Transform Alignment (112x112 BGR) for SFace
// ============================================================================
function estimateSimilarityTransform(
  srcPts: Array<[number, number]>,
  dstPts: ReadonlyArray<[number, number]>
): { a: number; b: number; tx: number; ty: number } {
  const n = Math.min(srcPts.length, dstPts.length);
  let srcMeanX = 0;
  let srcMeanY = 0;
  let dstMeanX = 0;
  let dstMeanY = 0;
  for (let i = 0; i < n; i += 1) {
    srcMeanX += srcPts[i][0];
    srcMeanY += srcPts[i][1];
    dstMeanX += dstPts[i][0];
    dstMeanY += dstPts[i][1];
  }
  srcMeanX /= n;
  srcMeanY /= n;
  dstMeanX /= n;
  dstMeanY /= n;

  let denom = 0;
  let numA = 0;
  let numB = 0;
  for (let i = 0; i < n; i += 1) {
    const sx = srcPts[i][0] - srcMeanX;
    const sy = srcPts[i][1] - srcMeanY;
    const dx = dstPts[i][0] - dstMeanX;
    const dy = dstPts[i][1] - dstMeanY;
    denom += sx * sx + sy * sy;
    numA += sx * dx + sy * dy;
    numB += sx * dy - sy * dx;
  }

  if (denom < 1e-6) {
    return { a: 1, b: 0, tx: dstMeanX - srcMeanX, ty: dstMeanY - srcMeanY };
  }
  const a = numA / denom;
  const b = numB / denom;
  const tx = dstMeanX - (a * srcMeanX - b * srcMeanY);
  const ty = dstMeanY - (b * srcMeanX + a * srcMeanY);
  return { a, b, tx, ty };
}

function alignAndPreprocessForSFace(
  rgba: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  face: DetectedFaceBox
): ort.Tensor {
  const outSize = SFACE_INPUT_SIZE;
  const plane = outSize * outSize;
  const data = new Float32Array(3 * plane);

  // Invert similarity transform (dst -> src) for clean bilinear sampling
  const { a, b, tx, ty } = estimateSimilarityTransform(face.landmarks, SFACE_REF_LANDMARKS);
  const det = a * a + b * b || 1;

  for (let y = 0; y < outSize; y += 1) {
    for (let x = 0; x < outSize; x += 1) {
      const dx = x - tx;
      const dy = y - ty;
      const sx = (a * dx + b * dy) / det;
      const sy = (-b * dx + a * dy) / det;

      const x0 = Math.max(0, Math.min(srcW - 1, Math.floor(sx)));
      const y0 = Math.max(0, Math.min(srcH - 1, Math.floor(sy)));
      const x1 = Math.min(srcW - 1, x0 + 1);
      const y1 = Math.min(srcH - 1, y0 + 1);
      const fx = Math.max(0, Math.min(1, sx - x0));
      const fy = Math.max(0, Math.min(1, sy - y0));

      const i00 = (y0 * srcW + x0) * 4;
      const i10 = (y0 * srcW + x1) * 4;
      const i01 = (y1 * srcW + x0) * 4;
      const i11 = (y1 * srcW + x1) * 4;

      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;

      const r = rgba[i00] * w00 + rgba[i10] * w10 + rgba[i01] * w01 + rgba[i11] * w11;
      const g = rgba[i00 + 1] * w00 + rgba[i10 + 1] * w10 + rgba[i01 + 1] * w01 + rgba[i11 + 1] * w11;
      const bl = rgba[i00 + 2] * w00 + rgba[i10 + 2] * w10 + rgba[i01 + 2] * w01 + rgba[i11 + 2] * w11;

      const outIdx = y * outSize + x;
      // SFace expects BGR float32 0..255
      data[outIdx] = bl;
      data[plane + outIdx] = g;
      data[2 * plane + outIdx] = r;
    }
  }

  return new ort.Tensor('float32', data, [1, 3, outSize, outSize]);
}

/**
 * Runs real on-device YuNet detection + optional SFace 128-D embedding extraction on an RGBA frame.
 */
export async function runFaceDetectionAndEmbeddingFromRgba(params: {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  extractEmbedding?: boolean;
  scoreThreshold?: number;
}): Promise<FaceInferenceResult> {
  if (!detectorSession || !embedderSession || activeProvider === 'uninitialized') {
    await initFaceAiEngine();
  }
  const detSess = detectorSession!;
  const embSess = embedderSession!;

  const { tensor: yTensor, scaleX, scaleY } = preprocessRgbaForYuNet(
    params.rgba,
    params.width,
    params.height
  );

  const t0 = performance.now();
  const yOut = await detSess.run({ [detSess.inputNames[0]]: yTensor });
  const t1 = performance.now();

  const faces = decodeYuNetOutputs(yOut, scaleX, scaleY, params.scoreThreshold ?? 0.65, 0.3);

  let embedding: number[] | null = null;
  let embedMs = 0;

  // Only extract embedding when requested AND exactly 1 face is present (single-person attendance rule)
  if (params.extractEmbedding && faces.length === 1) {
    const sTensor = alignAndPreprocessForSFace(params.rgba, params.width, params.height, faces[0]);
    const e0 = performance.now();
    const sOut = await embSess.run({ [embSess.inputNames[0]]: sTensor });
    const e1 = performance.now();
    embedMs = Math.round(e1 - e0);
    const raw = sOut[embSess.outputNames[0]]?.data as Float32Array | undefined;
    if (raw && raw.length === 128) {
      embedding = l2Normalize(raw);
    }
  }

  return {
    faces,
    embedding,
    detectMs: Math.round(t1 - t0),
    embedMs,
    executionProvider: activeProvider === 'webgpu' ? 'webgpu' : 'wasm',
  };
}
