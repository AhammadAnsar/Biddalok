/**
 * Central Image & Reference Document Pipeline (C-09 & Student Master §7).
 *
 * Owner-mandated invariants:
 * 1. Final stored reference image/photo format: safely generated inert `.svg` wrapper
 *    containing an optimized raster (WebP preferred, JPEG fallback), with TOTAL UTF-8
 *    byte count STRICTLY <= 150,000 bytes inclusive of SVG wrapper & base64 payload.
 * 2. Arbitrary uploaded SVG files with active/executable content (<script>, event handlers,
 *    <foreignObject>, javascript:, external href/xlink:href) are strictly REJECTED.
 * 3. EXIF metadata is automatically stripped via canvas re-encoding.
 * 4. NO raw/uncompressed oversized fallback on decode or compression failure — reject
 *    and ask the operator for a clearer/valid scan.
 */

export const MAX_FINAL_REFERENCE_BYTES = 150_000;
export const MAX_INPUT_DECODE_PIXELS = 4096 * 4096; // 16.7M pixel guard against decompression bombs

const DANGEROUS_SVG_PATTERNS: RegExp[] = [
  /<\s*script[\s>]/i,
  /<\s*foreignObject[\s>]/i,
  /<\s*iframe[\s>]/i,
  /<\s*object[\s>]/i,
  /<\s*embed[\s>]/i,
  /\bon[a-z]+\s*=/i,
  /javascript\s*:/i,
  /data\s*:\s*text\/html/i,
  /(?:xlink:)?href\s*=\s*["']\s*https?:/i,
  /url\s*\(\s*["']?\s*https?:/i,
];

/**
 * Computes exact UTF-8 byte length of a string (works in browser and Node).
 */
export function getUtf8ByteLength(input: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(input).length;
  }
  return unescape(encodeURIComponent(input)).length;
}

/**
 * Validates that an SVG markup string contains zero active/executable elements,
 * event handlers, foreignObjects, or external remote references.
 */
export function validateInertSvgMarkup(svgMarkup: string): { valid: boolean; reason?: string } {
  if (!svgMarkup || typeof svgMarkup !== 'string') {
    return { valid: false, reason: 'SVG markup is empty.' };
  }
  const trimmed = svgMarkup.trim();
  if (!trimmed.startsWith('<svg') && !trimmed.startsWith('<?xml')) {
    return { valid: false, reason: 'Invalid SVG root element.' };
  }
  for (const pattern of DANGEROUS_SVG_PATTERNS) {
    if (pattern.test(trimmed)) {
      return { valid: false, reason: `Unsafe/active SVG content blocked (${pattern.source}).` };
    }
  }
  const byteSize = getUtf8ByteLength(trimmed);
  if (byteSize > MAX_FINAL_REFERENCE_BYTES) {
    return {
      valid: false,
      reason: `SVG file size (${byteSize} bytes) exceeds hard limit of ${MAX_FINAL_REFERENCE_BYTES} bytes.`,
    };
  }
  return { valid: true };
}

/**
 * Wraps a validated optimized raster data URL (image/webp, image/jpeg, or image/png)
 * inside a strictly inert, fixed-geometry static SVG container and verifies the final
 * inclusive UTF-8 byte count is <= 150,000 bytes.
 */
export function buildInertSvgWrapper(
  rasterDataUrl: string,
  width: number,
  height: number
): { svgMarkup: string; dataUrl: string; byteLength: number } {
  const safeW = Math.max(1, Math.min(2048, Math.round(width)));
  const safeH = Math.max(1, Math.min(2048, Math.round(height)));

  if (!/^data:image\/(webp|jpeg|png);base64,[A-Za-z0-9+/=]+$/.test(rasterDataUrl)) {
    throw new Error('Only base64-encoded WebP, JPEG, or PNG rasters may be wrapped in inert SVG.');
  }

  const svgMarkup =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${safeW}" height="${safeH}" viewBox="0 0 ${safeW} ${safeH}">` +
    `<image href="${rasterDataUrl}" width="${safeW}" height="${safeH}" preserveAspectRatio="xMidYMid meet"/>` +
    `</svg>`;

  const byteLength = getUtf8ByteLength(svgMarkup);
  if (byteLength > MAX_FINAL_REFERENCE_BYTES) {
    throw new Error(
      `Generated SVG (${byteLength} bytes) exceeds the ${MAX_FINAL_REFERENCE_BYTES}-byte hard cap. Please provide a clearer or cropped scan.`
    );
  }

  const check = validateInertSvgMarkup(svgMarkup);
  if (!check.valid) {
    throw new Error(check.reason || 'Generated SVG failed safety validation.');
  }

  const base64Svg =
    typeof btoa === 'function'
      ? btoa(unescape(encodeURIComponent(svgMarkup)))
      : Buffer.from(svgMarkup, 'utf8').toString('base64');

  return {
    svgMarkup,
    dataUrl: `data:image/svg+xml;base64,${base64Svg}`,
    byteLength,
  };
}

export interface ReferenceImageOptions {
  maxWidth?: number;
  maxHeight?: number;
  initialQuality?: number;
  minQuality?: number;
  maxBytes?: number;
  wrapAsInertSvg?: boolean;
}

/**
 * Compresses an uploaded image locally before storage/upload, strips EXIF via canvas,
 * enforces pixel bounds, iteratively optimizes quality/dimensions to guarantee
 * final output <= 150,000 bytes (inclusive of inert SVG wrapper when enabled),
 * and rejects instead of falling back to oversized/unverified originals.
 */
export async function compressImageBase64(
  file: File,
  maxWidth: number = 600,
  maxHeight: number = 600,
  quality: number = 0.82,
  options: ReferenceImageOptions = {}
): Promise<string> {
  const maxBytes = Math.min(options.maxBytes ?? MAX_FINAL_REFERENCE_BYTES, MAX_FINAL_REFERENCE_BYTES);
  const minQuality = options.minQuality ?? 0.35;
  const wrapAsInertSvg = options.wrapAsInertSvg ?? true;

  // Strictly validate uploaded SVG files — NEVER pass through arbitrary executable SVGs
  const isSvg = file.type.includes('svg') || file.name.toLowerCase().endsWith('.svg');
  if (isSvg) {
    const rawText = await file.text();
    const check = validateInertSvgMarkup(rawText);
    if (!check.valid) {
      throw new Error(check.reason || 'Uploaded SVG file was rejected for security or size violation.');
    }
    const base64Svg =
      typeof btoa === 'function'
        ? btoa(unescape(encodeURIComponent(rawText)))
        : Buffer.from(rawText, 'utf8').toString('base64');
    return `data:image/svg+xml;base64,${base64Svg}`;
  }

  const isPng = file.type.includes('png') || file.name.toLowerCase().endsWith('.png');
  const isWebp = file.type.includes('webp') || file.name.toLowerCase().endsWith('.webp');

  const rawDataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => resolve(String(e.target?.result || ''));
    reader.onerror = () => reject(new Error('Failed to read image file.'));
    reader.readAsDataURL(file);
  });

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Image decode failed. Please upload a valid JPEG, PNG, or WebP image.'));
    image.src = rawDataUrl;
  });

  if (img.width * img.height > MAX_INPUT_DECODE_PIXELS) {
    throw new Error('Image pixel dimensions exceed safe decode limit. Please resize or crop the scan first.');
  }

  let width = img.width;
  let height = img.height;
  if (width > maxWidth || height > maxHeight) {
    if (width > height) {
      height = Math.max(1, Math.round((height * maxWidth) / width));
      width = maxWidth;
    } else {
      width = Math.max(1, Math.round((width * maxHeight) / height));
      height = maxHeight;
    }
  }

  // Iteratively compress (WebP preferred, JPEG fallback) until final inclusive bytes <= maxBytes
  let curW = width;
  let curH = height;
  for (let scaleStep = 0; scaleStep < 4; scaleStep++) {
    const canvas = document.createElement('canvas');
    canvas.width = curW;
    canvas.height = curH;
    const ctx = canvas.getContext('2d', { alpha: isPng || isWebp });
    if (!ctx) {
      throw new Error('Canvas 2D context unavailable; cannot safely compress image.');
    }

    ctx.clearRect(0, 0, curW, curH);
    if (!isPng && !isWebp) {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, curW, curH);
    }
    ctx.drawImage(img, 0, 0, curW, curH);

    // Try WebP first, then JPEG
    const mimeCandidates: Array<'image/webp' | 'image/jpeg'> = ['image/webp', 'image/jpeg'];
    for (const mime of mimeCandidates) {
      for (let q = quality; q >= minQuality - 0.001; q -= 0.1) {
        const clampedQ = Math.max(minQuality, Number(q.toFixed(2)));
        const rasterUrl = canvas.toDataURL(mime, clampedQ);
        // Verify browser actually encoded to requested format
        if (!rasterUrl.startsWith(`data:${mime};base64,`)) continue;

        if (wrapAsInertSvg) {
          const svgCandidate =
            `<svg xmlns="http://www.w3.org/2000/svg" width="${curW}" height="${curH}" viewBox="0 0 ${curW} ${curH}">` +
            `<image href="${rasterUrl}" width="${curW}" height="${curH}" preserveAspectRatio="xMidYMid meet"/>` +
            `</svg>`;
          if (getUtf8ByteLength(svgCandidate) <= maxBytes) {
            return buildInertSvgWrapper(rasterUrl, curW, curH).dataUrl;
          }
        } else {
          if (getUtf8ByteLength(rasterUrl) <= maxBytes) {
            return rasterUrl;
          }
        }
      }
    }

    // Downscale by 20% and retry while keeping legible minimum (>= 180px)
    if (Math.max(curW, curH) <= 180) break;
    curW = Math.max(120, Math.round(curW * 0.8));
    curH = Math.max(120, Math.round(curH * 0.8));
  }

  throw new Error(
    `ছবি/ডকুমেন্টটি স্পষ্ট রেখে ${Math.round(maxBytes / 1000)} KB সীমার মধ্যে সংরক্ষণ করা সম্ভব হয়নি। অনুগ্রহ করে আরও পরিষ্কার ও ক্রপ করা স্ক্যান আপলোড করুন।`
  );
}
