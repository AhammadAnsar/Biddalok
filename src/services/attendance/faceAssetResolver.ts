/**
 * Shared Trusted Asset Resolver for On-Device Face Models & ONNX Runtime WASM
 *
 * Works identically across:
 * - Packaged Electron (`file:///.../app.asar/dist/index.html#/attendance`)
 * - Vite dev server (`http://localhost:5173/#/attendance`)
 * - Production web / subpath hosting (`https://school.example.com/app/#/attendance`)
 * - LAN Mobile Scanner PWA (`https://192.168.1.10:3443/mobile-scanner.html`)
 * - Bundled Web Workers (receives explicit `assetBaseUrl` from main thread instead of guessing from worker location)
 */

export const ALLOWLISTED_FACE_MODEL_ASSETS = new Set<string>([
  'models/face/manifest.json',
  'models/face/face_detection_yunet_2023mar.onnx',
  'models/face/face_recognition_sface_2021dec_int8.onnx',
  'models/ort/ort-wasm-simd-threaded.mjs',
  'models/ort/ort-wasm-simd-threaded.wasm',
  'models/ort/ort-wasm-simd-threaded.jsep.mjs',
  'models/ort/ort-wasm-simd-threaded.jsep.wasm',
]);

/**
 * Normalizes a window/document URL into the exact directory root that serves
 * `/models/face/*` and `/models/ort/*`.
 *
 * Critical fix: strips `#...` HashRouter fragments and `?....` query strings BEFORE
 * removing filenames or `/assets/*` segments so Electron `file:///.../dist/index.html#/attendance`
 * resolves to `file:///.../dist` instead of `file:///.../dist/index.html#`.
 */
export function resolveTrustedAssetBaseUrl(explicitHref?: string): string {
  const rawHref =
    typeof explicitHref === 'string' && explicitHref.trim()
      ? explicitHref.trim()
      : typeof self !== 'undefined' && typeof (self as any).location?.href === 'string'
        ? String((self as any).location.href)
        : '';

  if (!rawHref) return '';

  // Never derive a base URL from a blob: or data: worker URL
  if (rawHref.startsWith('blob:') || rawHref.startsWith('data:')) {
    return '';
  }

  // Strip hash fragment (#/attendance?...) and query string (?pair=...) FIRST
  const withoutHash = rawHref.split('#')[0].split('?')[0];

  if (withoutHash.startsWith('http://') || withoutHash.startsWith('https://')) {
    try {
      const parsed = new URL(withoutHash);
      let pathname = parsed.pathname || '/';
      // If located inside /assets/<chunk>.js (e.g., module worker), strip /assets/...
      const assetsIdx = pathname.indexOf('/assets/');
      if (assetsIdx >= 0) {
        pathname = pathname.slice(0, assetsIdx);
      } else if (/\/[^/]+\.[a-zA-Z0-9]+$/.test(pathname)) {
        // Strip trailing file like /index.html or /mobile-scanner.html
        pathname = pathname.replace(/\/[^/]+$/, '');
      } else if (pathname === '/mobile-scanner' || pathname === '/mobile-scanner/') {
        pathname = '';
      } else {
        pathname = pathname.replace(/\/+$/, '');
      }
      return `${parsed.origin}${pathname}`;
    } catch {
      return '';
    }
  }

  if (withoutHash.startsWith('file://')) {
    let base = withoutHash;
    // Strip /assets/<chunk>.js if invoked from a bundled worker file:// URL
    const assetsIdx = base.indexOf('/assets/');
    if (assetsIdx >= 0) {
      base = base.slice(0, assetsIdx);
    } else if (/\/[^/]+\.[a-zA-Z0-9]+$/.test(base)) {
      // Strip trailing filename such as /index.html or /mobile-scanner.html
      base = base.replace(/\/[^/]+$/, '');
    }
    return base.replace(/\/+$/, '');
  }

  return '';
}

/**
 * Joins a relative asset path (e.g. `/models/face/face_detection_yunet_2023mar.onnx`
 * or `models/ort/`) onto a resolved trusted base URL.
 */
export function buildTrustedAssetUrl(relPath: string, explicitBaseUrl?: string): string {
  const cleanRel = relPath.replace(/^\/+/, '');
  const base =
    typeof explicitBaseUrl === 'string' && explicitBaseUrl.trim()
      ? explicitBaseUrl.trim().replace(/\/+$/, '')
      : resolveTrustedAssetBaseUrl();

  if (!base) {
    return `/${cleanRel}`;
  }
  return `${base}/${cleanRel}`;
}

/**
 * Guard against SPA HTML fallback responses (e.g. index.html returned with HTTP 200
 * for a misresolved model URL). Rejects both `text/html` MIME types and HTML byte signatures.
 */
export function assertNotHtmlAssetResponse(
  bytes: Uint8Array,
  contentType: string | null | undefined,
  url: string
): void {
  const ct = String(contentType || '').toLowerCase();
  if (ct.includes('text/html') || ct.includes('application/xhtml')) {
    throw new Error(`Invalid model response (received HTML content-type "${ct}") from ${url}`);
  }
  const probeLen = Math.min(bytes.byteLength, 64);
  if (probeLen > 0) {
    let head = '';
    for (let i = 0; i < probeLen; i += 1) {
      head += String.fromCharCode(bytes[i]);
    }
    const trimmed = head.trimStart().toLowerCase();
    if (trimmed.startsWith('<!doctype') || trimmed.startsWith('<html') || trimmed.startsWith('<head')) {
      throw new Error(`Invalid model payload (received HTML document bytes instead of model asset) from ${url}`);
    }
  }
}
