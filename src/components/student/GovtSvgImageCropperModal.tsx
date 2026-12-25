import React, { useEffect, useRef, useState, useCallback } from 'react';
import { X, RotateCw, ZoomIn, ZoomOut, Check, RefreshCcw } from 'lucide-react';
import { buildInertSvgWrapper, getUtf8ByteLength, MAX_FINAL_REFERENCE_BYTES } from '../../utils/imageUtils';
import { toast } from '../../utils/toast';

export type CropperPresetMode = 'govt_photo' | 'document';

interface GovtSvgImageCropperModalProps {
  isOpen: boolean;
  file: File | null;
  mode: CropperPresetMode;
  titleBn: string;
  titleEn: string;
  isBn: boolean;
  onClose: () => void;
  onConfirmSvg: (svgDataUrl: string, byteSize: number) => void;
}

const DOCUMENT_ASPECTS: Array<{ id: string; labelBn: string; labelEn: string; ratio: number }> = [
  { id: 'a4', labelBn: 'A4 সনদ (Portrait)', labelEn: 'A4 Document', ratio: 210 / 297 },
  { id: 'nid', labelBn: 'এনআইডি কার্ড (85.6×54mm)', labelEn: 'NID Card', ratio: 85.6 / 54 },
  { id: 'square', labelBn: 'বর্গাকার (1:1)', labelEn: 'Square (1:1)', ratio: 1 },
];

/**
 * Interactive in-system cropper & SVG encoder:
 * - Student Photo (`govt_photo`): Bangladesh Government official passport/student format (35mm × 45mm, 7:9 aspect).
 * - Supporting Documents (`document`): Official A4 / NID / 1:1 framing.
 * - Outputs strictly `.svg` (`data:image/svg+xml;base64,...`) <= 150 KB (150,000 bytes).
 */
export const GovtSvgImageCropperModal: React.FC<GovtSvgImageCropperModalProps> = ({
  isOpen,
  file,
  mode,
  titleBn,
  titleEn,
  isBn,
  onClose,
  onConfirmSvg,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);

  const [imgLoaded, setImgLoaded] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0); // 0, 90, 180, 270
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const dragStartRef = useRef({ x: 0, y: 0, panX: 0, panY: 0 });
  const [docAspectId, setDocAspectId] = useState<string>('a4');
  const [isSaving, setIsSaving] = useState(false);

  // BD Govt Official Photo = 35mm × 45mm (ratio 35/45 = 0.7778)
  const activeRatio =
    mode === 'govt_photo'
      ? 35 / 45
      : DOCUMENT_ASPECTS.find((a) => a.id === docAspectId)?.ratio || 210 / 297;

  const previewHeight = mode === 'govt_photo' ? 315 : 340;
  const previewWidth = Math.round(previewHeight * activeRatio);

  useEffect(() => {
    if (!isOpen || !file) {
      setImgLoaded(false);
      imgRef.current = null;
      return;
    }

    setZoom(1);
    setRotation(0);
    setPan({ x: 0, y: 0 });
    setImgLoaded(false);

    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      imgRef.current = img;
      setImgLoaded(true);
    };
    img.onerror = () => {
      toast.error(
        isBn
          ? 'ছবিটি লোড করা যায়নি। অনুগ্রহ করে JPG, PNG বা WebP ফাইল নির্বাচন করুন।'
          : 'Could not decode image file. Please select a valid JPG, PNG, or WebP image.'
      );
      onClose();
    };
    img.src = url;

    return () => {
      URL.revokeObjectURL(url);
    };
  }, [isOpen, file, isBn, onClose]);

  const drawCanvas = useCallback(
    (targetCanvas: HTMLCanvasElement, outW: number, outH: number) => {
      const img = imgRef.current;
      if (!img) return;
      targetCanvas.width = outW;
      targetCanvas.height = outH;
      const ctx = targetCanvas.getContext('2d');
      if (!ctx) return;

      // Clean white official background (required by BD Govt passport/student photo standard)
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, outW, outH);

      const isQuarterTurn = rotation % 180 !== 0;
      const srcW = isQuarterTurn ? img.naturalHeight : img.naturalWidth;
      const srcH = isQuarterTurn ? img.naturalWidth : img.naturalHeight;

      const baseScale = Math.max(outW / Math.max(1, srcW), outH / Math.max(1, srcH));
      const scale = baseScale * zoom;

      const scaleFactorX = outW / Math.max(1, previewWidth);
      const scaleFactorY = outH / Math.max(1, previewHeight);

      ctx.save();
      ctx.translate(outW / 2 + pan.x * scaleFactorX, outH / 2 + pan.y * scaleFactorY);
      ctx.rotate((rotation * Math.PI) / 180);
      ctx.scale(scale, scale);
      ctx.drawImage(img, -img.naturalWidth / 2, -img.naturalHeight / 2);
      ctx.restore();
    },
    [zoom, rotation, pan, previewWidth, previewHeight]
  );

  useEffect(() => {
    if (!imgLoaded || !canvasRef.current) return;
    drawCanvas(canvasRef.current, previewWidth, previewHeight);
  }, [imgLoaded, drawCanvas, previewWidth, previewHeight]);

  if (!isOpen || !file) return null;

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    dragStartRef.current = { x: e.clientX, y: e.clientY, panX: pan.x, panY: pan.y };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!dragging) return;
    setPan({
      x: dragStartRef.current.panX + (e.clientX - dragStartRef.current.x),
      y: dragStartRef.current.panY + (e.clientY - dragStartRef.current.y),
    });
  };

  const handlePointerUp = () => {
    setDragging(false);
  };

  const handleSaveAsSvg = async () => {
    if (!imgRef.current) return;
    setIsSaving(true);
    try {
      // Iterative resolution & quality ladder guaranteeing final .svg dataUrl <= 150,000 bytes
      const baseLongSide = mode === 'govt_photo' ? 450 : 960;
      const scaleSteps = [1, 0.85, 0.72, 0.6, 0.5];
      const qualitySteps = [0.84, 0.74, 0.64, 0.52, 0.42];
      const workCanvas = document.createElement('canvas');

      let finalSvgDataUrl = '';
      let finalBytes = 0;

      outer: for (const sFactor of scaleSteps) {
        const outH =
          activeRatio <= 1
            ? Math.max(180, Math.round(baseLongSide * sFactor))
            : Math.max(180, Math.round((baseLongSide * sFactor) / activeRatio));
        const outW =
          activeRatio <= 1
            ? Math.max(140, Math.round(outH * activeRatio))
            : Math.max(180, Math.round(baseLongSide * sFactor));

        drawCanvas(workCanvas, outW, outH);

        for (const q of qualitySteps) {
          let rasterUrl = workCanvas.toDataURL('image/webp', q);
          if (!rasterUrl.startsWith('data:image/webp')) {
            rasterUrl = workCanvas.toDataURL('image/jpeg', q);
          }

          try {
            const wrapped = buildInertSvgWrapper(rasterUrl, outW, outH);
            const totalDataUrlBytes = getUtf8ByteLength(wrapped.dataUrl);
            if (wrapped.byteLength <= MAX_FINAL_REFERENCE_BYTES && totalDataUrlBytes <= MAX_FINAL_REFERENCE_BYTES) {
              finalSvgDataUrl = wrapped.dataUrl;
              finalBytes = totalDataUrlBytes;
              break outer;
            }
          } catch {
            // Try next lower quality/scale step
          }
        }
      }

      if (!finalSvgDataUrl) {
        toast.error(
          isBn
            ? 'ছবিটি ১৫০ কেবির (.svg) মধ্যে সংকুচিত করা যায়নি। অনুগ্রহ করে পরিষ্কার ছবি নির্বাচন করুন।'
            : 'Could not compress into <= 150 KB .svg. Please try a cleaner image.'
        );
        return;
      }

      onConfirmSvg(finalSvgDataUrl, finalBytes);
      onClose();
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-70 bg-slate-900/75 flex items-center justify-center p-3 sm:p-5">
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-lg overflow-hidden flex flex-col">
        <div className="px-4 py-3 border-b border-slate-200 bg-slate-50 flex items-center justify-between">
          <div>
            <h3 className="text-sm sm:text-base font-bold text-slate-900">
              {isBn ? titleBn : titleEn}
            </h3>
            <p className="text-[11px] text-slate-500">
              {mode === 'govt_photo'
                ? isBn
                  ? 'বাংলাদেশ সরকারি পাসপোর্ট ফরম্যাট (৩৫×৪৫ মি.মি.) • ফরম্যাট: .svg (সর্বোচ্চ ১৫০ কেবি)'
                  : 'BD Govt Official Format (35×45 mm) • Stored as .svg (Max 150 KB)'
                : isBn
                ? 'ডকুমেন্ট ক্রপ ও সমন্বয় • ফরম্যাট: .svg (সর্বোচ্চ ১৫০ কেবি)'
                : 'Document Crop & Fit • Stored as .svg (Max 150 KB)'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-200 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-4">
          {mode === 'document' && (
            <div className="flex flex-wrap gap-1.5 justify-center">
              {DOCUMENT_ASPECTS.map((asp) => (
                <button
                  key={asp.id}
                  type="button"
                  onClick={() => {
                    setDocAspectId(asp.id);
                    setPan({ x: 0, y: 0 });
                  }}
                  className={`px-2.5 py-1 rounded-lg text-xs font-semibold border transition cursor-pointer ${
                    docAspectId === asp.id
                      ? 'bg-indigo-600 text-white border-indigo-600'
                      : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  {isBn ? asp.labelBn : asp.labelEn}
                </button>
              ))}
            </div>
          )}

          {/* Interactive Crop Viewport */}
          <div className="bg-slate-900 rounded-xl p-4 flex flex-col items-center justify-center relative select-none">
            <div
              className="relative rounded-lg overflow-hidden ring-2 ring-emerald-400 shadow-lg bg-white"
              style={{ width: previewWidth, height: previewHeight }}
            >
              <canvas
                ref={canvasRef}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onPointerCancel={handlePointerUp}
                className="w-full h-full cursor-move touch-none block"
              />
              {mode === 'govt_photo' && (
                <div className="pointer-events-none absolute inset-0 border border-dashed border-emerald-500/60">
                  <div className="absolute left-1/2 top-[12%] -translate-x-1/2 w-[58%] h-[62%] rounded-full border border-dashed border-white/75 shadow-2xs" />
                </div>
              )}
            </div>
            <span className="text-[11px] text-slate-300 mt-2">
              {isBn ? 'মাউস বা আঙুল দিয়ে টেনে অবস্থান ঠিক করুন' : 'Drag image to align within the frame'}
            </span>
          </div>

          {/* Controls */}
          <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-50 p-3 rounded-xl border border-slate-200">
            <div className="flex items-center gap-2 flex-1 min-w-[180px]">
              <ZoomOut className="w-4 h-4 text-slate-500 shrink-0" />
              <input
                type="range"
                min={0.6}
                max={3}
                step={0.05}
                value={zoom}
                onChange={(e) => setZoom(parseFloat(e.target.value))}
                className="w-full accent-indigo-600 cursor-pointer"
              />
              <ZoomIn className="w-4 h-4 text-slate-500 shrink-0" />
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setRotation((r) => (r + 90) % 360)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 hover:bg-slate-100 text-xs font-semibold text-slate-700 cursor-pointer"
              >
                <RotateCw className="w-3.5 h-3.5" />
                <span>90°</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setZoom(1);
                  setRotation(0);
                  setPan({ x: 0, y: 0 });
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 hover:bg-slate-100 text-xs font-semibold text-slate-700 cursor-pointer"
              >
                <RefreshCcw className="w-3.5 h-3.5" />
                <span>{isBn ? 'রিসেট' : 'Reset'}</span>
              </button>
            </div>
          </div>
        </div>

        <div className="px-4 py-3 border-t border-slate-200 bg-slate-50 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-xs font-semibold text-slate-700 cursor-pointer"
          >
            {isBn ? 'বাতিল' : 'Cancel'}
          </button>
          <button
            type="button"
            onClick={handleSaveAsSvg}
            disabled={isSaving || !imgLoaded}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-bold shadow-xs cursor-pointer"
          >
            <Check className="w-4 h-4" />
            <span>{isBn ? 'ক্রপ ও .SVG সংরক্ষণ করুন (≤১৫০ KB)' : 'Crop & Save .SVG (≤150 KB)'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
