import React, { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, Loader2, ShieldAlert, UserCheck, XCircle } from 'lucide-react';
import type { PersistentTrustedScannerSession } from '../../db/mobileScannerOutboxDb';
import {
  cancelMobileFaceEnrollmentFromPhone,
  submitMobileFaceEnrollmentResult,
  type MobileFaceEnrollmentRequest,
} from '../../services/attendance/mobileScannerService';
import {
  extractVideoFrameRgba,
  inferFaceFrame,
  initializeFaceEngine,
  resetFaceEngine,
} from '../../services/attendance/faceWorkerClient';
import {
  assessFaceFrameQuality,
  assessMultiFramePad,
  type PadFrameSample,
} from '../../services/attendance/faceQualityAndPad';
import { toBengaliNumber } from '../../utils/bengaliUtils';

interface MobileFaceEnrollmentBannerProps {
  isBn: boolean;
  session: PersistentTrustedScannerSession;
  request: MobileFaceEnrollmentRequest;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  cameraActive: boolean;
  onStartCameraIfNeeded: () => void;
  onFinished: (outcome: 'completed' | 'cancelled', message: string) => void;
}

const REQUIRED_SAMPLES = 3;

export const MobileFaceEnrollmentBanner: React.FC<MobileFaceEnrollmentBannerProps> = ({
  isBn,
  session,
  request,
  videoRef,
  cameraActive,
  onStartCameraIfNeeded,
  onFinished,
}) => {
  const fmtNum = useCallback((n: number | string) => (isBn ? toBengaliNumber(n) : String(n)), [isBn]);

  const [engineReady, setEngineReady] = useState(false);
  const [engineLoading, setEngineLoading] = useState(false);
  const [capturedCount, setCapturedCount] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [guidance, setGuidance] = useState<string>(
    isBn ? 'ফেস মডেল প্রস্তুত হচ্ছে...' : 'Preparing local face engine...'
  );
  const [errorText, setErrorText] = useState<string | null>(null);

  const workCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const timerRef = useRef<number | null>(null);
  const embeddingsRef = useRef<number[][]>([]);
  const padSamplesRef = useRef<PadFrameSample[]>([]);
  const qualityScoresRef = useRef<number[]>([]);
  const activeRef = useRef(true);

  const initModels = useCallback(
    async (forceReset = false) => {
      setErrorText(null);
      setEngineLoading(true);
      setGuidance(
        isBn ? 'স্থানীয় ফেস মডেল যাচাই করা হচ্ছে...' : 'Verifying local face models...'
      );
      try {
        if (forceReset) {
          await resetFaceEngine();
        }
        const st = await initializeFaceEngine();
        if (activeRef.current) {
          setEngineReady(st.initialized);
          setGuidance(
            isBn
              ? 'ক্যামেরার দিকে সোজা তাকান এবং হালকা নড়াচড়া করুন।'
              : 'Look directly at the camera with slight natural movement.'
          );
        }
      } catch (err: any) {
        if (activeRef.current) {
          setErrorText(
            err?.message || (isBn ? 'ফেস মডেল লোড ব্যর্থ হয়েছে।' : 'Failed to load face models.')
          );
        }
      } finally {
        if (activeRef.current) setEngineLoading(false);
      }
    },
    [isBn]
  );

  useEffect(() => {
    activeRef.current = true;
    embeddingsRef.current = [];
    padSamplesRef.current = [];
    qualityScoresRef.current = [];
    setCapturedCount(0);
    setErrorText(null);
    if (!cameraActive) {
      onStartCameraIfNeeded();
    }
    void initModels(false);
    return () => {
      activeRef.current = false;
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [request.enrollmentId, cameraActive, onStartCameraIfNeeded, initModels]);

  const submitToHost = useCallback(async () => {
    setSubmitting(true);
    setErrorText(null);
    setGuidance(
      isBn ? 'লাইভনেস যাচাই করে ডেস্কটপে পাঠানো হচ্ছে...' : 'Verifying liveness and submitting to host...'
    );
    try {
      const pad = assessMultiFramePad(padSamplesRef.current);
      if (!pad.passed) {
        embeddingsRef.current = [];
        padSamplesRef.current = [];
        qualityScoresRef.current = [];
        setCapturedCount(0);
        setErrorText(
          isBn
            ? 'লাইভনেস যাচাই হয়নি। সরাসরি ক্যামেরার সামনে হালকা নড়াচড়া করে আবার চেষ্টা করুন।'
            : 'Liveness check did not pass. Retry live with slight natural head movement.'
        );
        setSubmitting(false);
        return;
      }

      const avgQuality =
        qualityScoresRef.current.reduce((s, v) => s + v, 0) / Math.max(1, qualityScoresRef.current.length);

      const res = await submitMobileFaceEnrollmentResult(session, {
        enrollmentId: request.enrollmentId,
        nonce: request.nonce,
        institutionId: request.institutionId,
        personType: request.personType,
        personId: request.personId,
        templateVersion: request.templateVersion,
        embeddings: embeddingsRef.current,
        qualityScore: avgQuality,
        livenessScore: pad.livenessScore,
      });

      if (!res.ok) {
        setErrorText(
          res.error ||
            (isBn ? 'ডেস্কটপ হোস্ট এনরোলমেন্ট গ্রহণ করেনি।' : 'Host rejected face enrollment submission.')
        );
        embeddingsRef.current = [];
        padSamplesRef.current = [];
        qualityScoresRef.current = [];
        setCapturedCount(0);
        setSubmitting(false);
        return;
      }

      onFinished(
        'completed',
        isBn
          ? `${request.displayName}-এর ফেস এনরোলমেন্ট সফলভাবে সংরক্ষিত হয়েছে।`
          : `Face enrollment saved for ${request.displayName}.`
      );
    } catch (err: any) {
      setErrorText(
        err?.message || (isBn ? 'হোস্টে জমা দিতে ত্রুটি হয়েছে।' : 'Failed to submit to desktop host.')
      );
      setSubmitting(false);
    }
  }, [isBn, onFinished, request, session]);

  useEffect(() => {
    if (!engineReady || !cameraActive || submitting || errorText) return;
    if (!workCanvasRef.current) {
      workCanvasRef.current = document.createElement('canvas');
    }

    let running = true;
    const step = async () => {
      if (!running || !activeRef.current || !videoRef.current || !workCanvasRef.current) return;
      try {
        const frame = extractVideoFrameRgba(videoRef.current, workCanvasRef.current, 640);
        if (frame) {
          const inferRes = await inferFaceFrame(frame.rgba, frame.width, frame.height, true, 0.65);
          const qual = assessFaceFrameQuality(frame.rgba, frame.width, frame.height, inferRes.faces);
          const primary = inferRes.faces[0] || null;
          if (!qual.passed || !primary || !inferRes.embedding) {
            if (qual.reasons.includes('multiple_faces_detected')) {
              setGuidance(
                isBn ? 'একাধিক মুখ দেখা যাচ্ছে — শুধু একজন থাকুন।' : 'Multiple faces detected — one person only.'
              );
            } else if (qual.reasons.includes('no_face_detected')) {
              setGuidance(
                isBn ? 'মুখ ফ্রেমের মাঝখানে রাখুন।' : 'Position the face in the center of the frame.'
              );
            } else if (qual.reasons.includes('too_dark')) {
              setGuidance(
                isBn ? 'আলো কম — পর্যাপ্ত আলোয় আসুন।' : 'Too dark — move to brighter lighting.'
              );
            } else {
              setGuidance(
                isBn ? 'স্থির হয়ে ক্যামেরার দিকে তাকান।' : 'Hold steady and look straight at the camera.'
              );
            }
          } else {
            embeddingsRef.current.push(inferRes.embedding);
            qualityScoresRef.current.push(qual.qualityScore);
            padSamplesRef.current.push({
              face: primary,
              brightness: qual.brightness,
              sharpness: qual.sharpness,
              chrominanceVar: qual.chrominanceVar,
              glareRatio: qual.glareRatio,
              frameChecksum: qual.frameChecksum,
              timestampMs: Date.now(),
            });
            const count = embeddingsRef.current.length;
            setCapturedCount(count);
            setGuidance(
              isBn
                ? `${fmtNum(count)}/${fmtNum(REQUIRED_SAMPLES)}টি স্যাম্পল গৃহীত হয়েছে...`
                : `Captured ${count}/${REQUIRED_SAMPLES} samples...`
            );
            if (count >= REQUIRED_SAMPLES) {
              running = false;
              void submitToHost();
              return;
            }
          }
        }
      } catch (err: any) {
        setErrorText(err?.message || (isBn ? 'ফেস বিশ্লেষণে ত্রুটি।' : 'Face inference error.'));
        return;
      }
      if (running && activeRef.current) {
        timerRef.current = window.setTimeout(step, 380);
      }
    };

    timerRef.current = window.setTimeout(step, 350);
    return () => {
      running = false;
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [cameraActive, engineReady, errorText, fmtNum, isBn, submitToHost, submitting, videoRef]);

  const handleCancel = async () => {
    await cancelMobileFaceEnrollmentFromPhone(session, request.enrollmentId);
    onFinished(
      'cancelled',
      isBn ? 'ফেস এনরোলমেন্ট বাতিল করা হয়েছে।' : 'Face enrollment cancelled.'
    );
  };

  return (
    <div className="rounded-2xl border border-emerald-400/50 bg-emerald-950/80 p-3.5 text-white space-y-2.5 shadow-lg">
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-emerald-500/20 text-emerald-300">
            <UserCheck className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="text-xs font-bold text-emerald-200">
              {isBn ? 'অনুমোদিত ফেস এনরোলমেন্ট' : 'Authorized Face Enrollment'}
            </div>
            <div className="text-sm font-bold text-white truncate">{request.displayName}</div>
            {request.subtitle && (
              <div className="text-[11px] text-emerald-200/80 truncate">{request.subtitle}</div>
            )}
          </div>
        </div>
        <button
          type="button"
          onClick={() => void handleCancel()}
          className="inline-flex items-center gap-1 rounded-lg border border-rose-400/40 bg-rose-500/20 px-2.5 py-1.5 text-[11px] font-semibold text-rose-100 hover:bg-rose-500/30"
        >
          <XCircle className="h-3.5 w-3.5" />
          {isBn ? 'বাতিল' : 'Cancel'}
        </button>
      </div>

      {/* Progress Bar */}
      <div className="space-y-1">
        <div className="flex items-center justify-between text-[11px] text-emerald-100">
          <span className="inline-flex items-center gap-1.5">
            {engineLoading || submitting ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-300" />
            ) : (
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-300" />
            )}
            {guidance}
          </span>
          <span className="font-bold">
            {fmtNum(capturedCount)}/{fmtNum(REQUIRED_SAMPLES)}
          </span>
        </div>
        <div className="h-2 w-full rounded-full bg-slate-900 overflow-hidden">
          <div
            className="h-full bg-emerald-400 transition-all duration-300"
            style={{ width: `${Math.min(100, (capturedCount / REQUIRED_SAMPLES) * 100)}%` }}
          />
        </div>
      </div>

      {errorText && (
        <div className="rounded-xl border border-rose-400/50 bg-rose-950/70 px-3 py-2 text-xs text-rose-100 flex items-center justify-between gap-2">
          <div className="flex items-start gap-1.5">
            <ShieldAlert className="h-4 w-4 text-rose-300 shrink-0 mt-0.5" />
            <span>{errorText}</span>
          </div>
          <button
            type="button"
            onClick={() => void initModels(true)}
            className="shrink-0 rounded-lg bg-white/10 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-white/20"
          >
            {isBn ? 'পুনরায়' : 'Retry'}
          </button>
        </div>
      )}
    </div>
  );
};
