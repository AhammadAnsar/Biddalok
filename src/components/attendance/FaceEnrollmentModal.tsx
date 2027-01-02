import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera,
  CheckCircle2,
  Loader2,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  UserCheck,
  X,
  XCircle,
} from 'lucide-react';
import type { AttendancePersonType, FaceConsentType, FaceTemplateRecord } from '../../types';
import {
  deletePersonFaceTemplatePermanently,
  enrollPersonFaceTemplate,
  revokePersonFaceTemplate,
} from '../../services/attendance/faceEnrollmentService';
import {
  extractVideoFrameRgba,
  inferFaceFrame,
  initializeFaceEngine,
} from '../../services/attendance/faceWorkerClient';
import {
  assessFaceFrameQuality,
  assessMultiFramePad,
  type PadFrameSample,
} from '../../services/attendance/faceQualityAndPad';
import { canProtectFaceTemplatesOnPlatform } from '../../services/attendance/faceTemplateCrypto';

export interface FaceEnrollmentTarget {
  personType: AttendancePersonType;
  personId: string;
  displayName: string;
  subtitle?: string;
  defaultGuardianName?: string;
}

interface FaceEnrollmentModalProps {
  open: boolean;
  institutionId: string;
  target: FaceEnrollmentTarget | null;
  existingTemplate?: FaceTemplateRecord | null;
  onClose: () => void;
  onCompleted?: (record: FaceTemplateRecord | null) => void;
}

const REQUIRED_EMBEDDINGS = 3;

export const FaceEnrollmentModal: React.FC<FaceEnrollmentModalProps> = ({
  open,
  institutionId,
  target,
  existingTemplate,
  onClose,
  onCompleted,
}) => {
  const [consentType, setConsentType] = useState<FaceConsentType>('staff_self');
  const [consentGivenBy, setConsentGivenBy] = useState('');
  const [consentChecked, setConsentChecked] = useState(false);

  const [engineReady, setEngineReady] = useState(false);
  const [engineBackend, setEngineBackend] = useState<string>('');
  const [engineLoading, setEngineLoading] = useState(false);
  const [cameraActive, setCameraActive] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string>('');
  const [errorMessage, setErrorMessage] = useState<string>('');
  const [capturedCount, setCapturedCount] = useState(0);
  const [qualityPct, setQualityPct] = useState(0);
  const [saving, setSaving] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const workCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const loopTimerRef = useRef<number | null>(null);
  const capturingRef = useRef(false);
  const embeddingsRef = useRef<number[][]>([]);
  const padSamplesRef = useRef<PadFrameSample[]>([]);
  const qualityScoresRef = useRef<number[]>([]);

  const platformProtected = canProtectFaceTemplatesOnPlatform();

  const stopCamera = useCallback(() => {
    if (loopTimerRef.current !== null) {
      window.clearTimeout(loopTimerRef.current);
      loopTimerRef.current = null;
    }
    capturingRef.current = false;
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraActive(false);
  }, []);

  useEffect(() => {
    if (!open || !target) {
      stopCamera();
      return;
    }
    setConsentType(target.personType === 'staff' ? 'staff_self' : 'guardian_minor');
    setConsentGivenBy(
      target.personType === 'staff'
        ? target.displayName
        : target.defaultGuardianName || ''
    );
    setConsentChecked(false);
    setCapturedCount(0);
    setQualityPct(0);
    setErrorMessage('');
    setStatusMessage('');
    embeddingsRef.current = [];
    padSamplesRef.current = [];
    qualityScoresRef.current = [];
    return () => {
      stopCamera();
    };
  }, [open, target, stopCamera]);

  const drawOverlay = useCallback(
    (box: { x: number; y: number; width: number; height: number; landmarks?: [number, number][] } | null, frameW: number, frameH: number, ok: boolean) => {
      const canvas = overlayCanvasRef.current;
      if (!canvas) return;
      if (canvas.width !== frameW || canvas.height !== frameH) {
        canvas.width = frameW;
        canvas.height = frameH;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.clearRect(0, 0, frameW, frameH);
      if (!box) return;
      ctx.strokeStyle = ok ? '#10b981' : '#f59e0b';
      ctx.lineWidth = 3;
      ctx.strokeRect(box.x, box.y, box.width, box.height);
      if (box.landmarks) {
        ctx.fillStyle = ok ? '#34d399' : '#fbbf24';
        for (const [lx, ly] of box.landmarks) {
          ctx.beginPath();
          ctx.arc(lx, ly, 3.5, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    },
    []
  );

  const finalizeEnrollment = useCallback(async () => {
    if (!target) return;
    stopCamera();
    setSaving(true);
    setErrorMessage('');
    setStatusMessage('লাইভনেস যাচাই ও এনক্রিপ্টেড টেমপ্লেট সংরক্ষণ করা হচ্ছে... / Verifying liveness & saving encrypted template...');
    try {
      const pad = assessMultiFramePad(padSamplesRef.current);
      if (!pad.passed) {
        setErrorMessage(
          `লাইভনেস যাচাই ব্যর্থ হয়েছে (${pad.reasons.join(', ')})। সরাসরি ক্যামেরার সামনে হালকা মাথা ঘুরিয়ে আবার চেষ্টা করুন। / Liveness check failed (${pad.reasons.join(', ')}). Please retry live in front of camera.`
        );
        setSaving(false);
        return;
      }
      const avgQuality =
        qualityScoresRef.current.reduce((s, v) => s + v, 0) / Math.max(1, qualityScoresRef.current.length);

      const saved = await enrollPersonFaceTemplate({
        institutionId,
        personType: target.personType,
        personId: target.personId,
        embeddings: embeddingsRef.current,
        qualityScore: avgQuality,
        livenessScore: pad.livenessScore,
        consentType,
        consentGivenBy: consentGivenBy.trim(),
        isLiveCameraCapture: true,
      });

      setStatusMessage('ফেস এনরোলমেন্ট সফলভাবে সম্পন্ন হয়েছে। / Face enrollment completed securely.');
      onCompleted?.(saved);
    } catch (err: any) {
      setErrorMessage(err?.message || 'Face enrollment failed.');
    } finally {
      setSaving(false);
    }
  }, [consentGivenBy, consentType, institutionId, onCompleted, stopCamera, target]);

  const startLiveEnrollment = useCallback(async () => {
    if (!target) return;
    if (!platformProtected) {
      setErrorMessage('এই ব্রাউজার/ডিভাইসে WebCrypto এনক্রিপশন পাওয়া যায়নি। / WebCrypto encryption is unavailable on this platform.');
      return;
    }
    if (!consentChecked || !consentGivenBy.trim()) {
      setErrorMessage('অনুগ্রহ করে সম্মতি প্রদানকারীর নাম লিখুন এবং সম্মতি চেকবক্সে টিক দিন। / Please enter consent signer name and confirm consent.');
      return;
    }

    setErrorMessage('');
    setCapturedCount(0);
    setQualityPct(0);
    embeddingsRef.current = [];
    padSamplesRef.current = [];
    qualityScoresRef.current = [];

    try {
      if (!engineReady) {
        setEngineLoading(true);
        setStatusMessage('স্থানীয় AI মডেল লোড ও SHA-256 যাচাই করা হচ্ছে... / Loading & verifying local ONNX models...');
        const st = await initializeFaceEngine();
        setEngineReady(st.initialized);
        setEngineBackend(st.executionProvider);
        setEngineLoading(false);
      }

      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('Camera API unavailable (HTTPS or localhost required).');
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      setCameraActive(true);
      capturingRef.current = true;
      setStatusMessage('ক্যামেরার দিকে সোজা তাকান এবং হালকা নড়াচড়া করুন... / Look directly at the camera with natural movement...');

      if (!workCanvasRef.current) {
        workCanvasRef.current = document.createElement('canvas');
      }

      const stepFrame = async () => {
        if (!capturingRef.current || !videoRef.current || !workCanvasRef.current) return;
        try {
          const frame = extractVideoFrameRgba(videoRef.current, workCanvasRef.current, 640);
          if (frame) {
            const res = await inferFaceFrame(frame.rgba, frame.width, frame.height, true, 0.65);
            const qual = assessFaceFrameQuality(frame.rgba, frame.width, frame.height, res.faces);
            setQualityPct(Math.round(qual.qualityScore * 100));
            const primary = res.faces[0] || null;
            drawOverlay(primary, frame.width, frame.height, qual.passed);

            if (!qual.passed) {
              if (qual.reasons.includes('no_face_detected')) {
                setStatusMessage('কোনো মুখ শনাক্ত হয়নি — ক্যামেরার সামনে আসুন / No face detected');
              } else if (qual.reasons.includes('multiple_faces_detected')) {
                setStatusMessage('একাধিক মুখ দেখা যাচ্ছে — ফ্রেমে শুধু একজন থাকুন / Multiple faces detected — one person only');
              } else if (qual.reasons.includes('too_dark')) {
                setStatusMessage('আলো কম — পর্যাপ্ত আলোয় দাঁড়ান / Lighting too dark');
              } else if (qual.reasons.includes('too_blurry')) {
                setStatusMessage('ছবি ঝাপসা — স্থির হয়ে তাকান / Image too blurry');
              } else if (qual.reasons.includes('face_too_small')) {
                setStatusMessage('ক্যামেরার আরেকটু কাছে আসুন / Move closer to camera');
              } else {
                setStatusMessage(`ফ্রেম মান ঠিক নয় (${qual.reasons.join(', ')})`);
              }
            } else if (primary && res.embedding && res.embedding.length === 128) {
              embeddingsRef.current.push(res.embedding);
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
              setStatusMessage(
                `সফলভাবে ${count}/${REQUIRED_EMBEDDINGS}টি লাইভ স্যাম্পল গৃহীত হয়েছে... / Captured ${count}/${REQUIRED_EMBEDDINGS} live samples...`
              );
              if (count >= REQUIRED_EMBEDDINGS) {
                capturingRef.current = false;
                void finalizeEnrollment();
                return;
              }
            }
          }
        } catch (err: any) {
          setErrorMessage(err?.message || 'Face inference error');
        }

        if (capturingRef.current) {
          loopTimerRef.current = window.setTimeout(stepFrame, 380);
        }
      };

      loopTimerRef.current = window.setTimeout(stepFrame, 350);
    } catch (err: any) {
      setEngineLoading(false);
      stopCamera();
      setErrorMessage(err?.message || 'Unable to start camera or face engine.');
    }
  }, [consentChecked, consentGivenBy, drawOverlay, engineReady, finalizeEnrollment, platformProtected, stopCamera, target]);

  const handleRevoke = async (withdrawConsent: boolean) => {
    if (!target) return;
    setActionBusy(true);
    setErrorMessage('');
    try {
      await revokePersonFaceTemplate({
        institutionId,
        personType: target.personType,
        personId: target.personId,
        reason: withdrawConsent ? 'Consent withdrawn by user/guardian' : 'Revoked by administrator',
        withdrawConsent,
      });
      setStatusMessage(
        withdrawConsent
          ? 'সম্মতি প্রত্যাহার ও বায়োমেট্রিক টেমপ্লেট বাতিল করা হয়েছে। / Consent withdrawn and template revoked.'
          : 'ফেস টেমপ্লেট বাতিল করা হয়েছে। / Face template revoked.'
      );
      onCompleted?.(null);
    } catch (err: any) {
      setErrorMessage(err?.message || 'Failed to revoke template.');
    } finally {
      setActionBusy(false);
    }
  };

  const handlePermanentDelete = async () => {
    if (!target) return;
    setActionBusy(true);
    setErrorMessage('');
    try {
      await deletePersonFaceTemplatePermanently({
        institutionId,
        personType: target.personType,
        personId: target.personId,
        reason: 'Permanent biometric deletion requested',
      });
      setStatusMessage('ফেস টেমপ্লেট স্থায়ীভাবে মুছে ফেলা হয়েছে। / Face template permanently deleted.');
      onCompleted?.(null);
    } catch (err: any) {
      setErrorMessage(err?.message || 'Failed to delete template.');
    } finally {
      setActionBusy(false);
    }
  };

  if (!open || !target) return null;

  const isActiveTemplate = existingTemplate?.status === 'active';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-3 sm:p-4">
      <div className="w-full max-w-2xl rounded-2xl border border-slate-200 bg-white shadow-2xl overflow-hidden flex flex-col max-h-[92vh]">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-5 py-3.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-100 text-emerald-700">
              <UserCheck className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h3 className="text-base font-bold text-slate-900 truncate">
                ফেস এনরোলমেন্ট স্টুডিও / Face Enrollment
              </h3>
              <p className="text-xs text-slate-600 truncate">
                {target.displayName} {target.subtitle ? `• ${target.subtitle}` : ''}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              stopCamera();
              onClose();
            }}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-200/70 hover:text-slate-800"
            aria-label="Close"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        <div className="overflow-y-auto p-5 space-y-4">
          {!platformProtected && (
            <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 flex items-start gap-2">
              <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5 text-amber-600" />
              <span>
                এই ব্রাউজার বা অসুরক্ষিত HTTP সংযোগে WebCrypto এনক্রিপশন উপলব্ধ নয়। বায়োমেট্রিক টেমপ্লেট সংরক্ষণের জন্য HTTPS বা ডেস্কটপ অ্যাপ ব্যবহার করুন।
              </span>
            </div>
          )}

          {/* Existing Template Status */}
          {existingTemplate && (
            <div
              className={`rounded-xl border p-3.5 flex flex-wrap items-center justify-between gap-3 ${
                isActiveTemplate
                  ? 'border-emerald-200 bg-emerald-50/70'
                  : 'border-slate-200 bg-slate-50'
              }`}
            >
              <div className="text-xs space-y-0.5">
                <div className="flex items-center gap-1.5 font-semibold text-slate-800">
                  {isActiveTemplate ? (
                    <ShieldCheck className="h-4 w-4 text-emerald-600" />
                  ) : (
                    <XCircle className="h-4 w-4 text-slate-500" />
                  )}
                  <span>
                    অবস্থা / Status: {isActiveTemplate ? 'সক্রিয় (Active)' : 'বাতিল (Revoked)'}
                  </span>
                </div>
                <div className="text-slate-600">
                  সম্মতি / Consent: {existingTemplate.consentGivenBy} ({existingTemplate.consentType}) • সংস্করণ:{' '}
                  {existingTemplate.templateVersion}
                </div>
                {isActiveTemplate && (
                  <div className="text-slate-500">
                    মান (Quality): {Math.round(existingTemplate.qualityScore * 100)}% • লাইভনেস (PAD):{' '}
                    {Math.round(existingTemplate.livenessScore * 100)}% • স্যাম্পল: {existingTemplate.embeddingCount}
                  </div>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {isActiveTemplate && (
                  <>
                    <button
                      type="button"
                      disabled={actionBusy || cameraActive}
                      onClick={() => handleRevoke(false)}
                      className="rounded-lg border border-amber-300 bg-white px-2.5 py-1.5 text-xs font-medium text-amber-800 hover:bg-amber-50 disabled:opacity-50"
                    >
                      বাতিল (Revoke)
                    </button>
                    <button
                      type="button"
                      disabled={actionBusy || cameraActive}
                      onClick={() => handleRevoke(true)}
                      className="rounded-lg border border-rose-300 bg-white px-2.5 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                    >
                      সম্মতি প্রত্যাহার
                    </button>
                  </>
                )}
                <button
                  type="button"
                  disabled={actionBusy || cameraActive}
                  onClick={handlePermanentDelete}
                  className="inline-flex items-center gap-1 rounded-lg border border-rose-300 bg-rose-50 px-2.5 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-100 disabled:opacity-50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  স্থায়ীভাবে মুছুন
                </button>
              </div>
            </div>
          )}

          {/* Consent Section */}
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-3">
            <div className="text-xs font-semibold text-slate-800">
              ১. সুস্পষ্ট সম্মতি ও গোপনীয়তা নিশ্চিতকরণ / Explicit Consent & Privacy
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  সম্মতির ধরন / Consent Type
                </label>
                <select
                  value={consentType}
                  onChange={(e) => setConsentType(e.target.value as FaceConsentType)}
                  disabled={cameraActive}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-800"
                >
                  {target.personType === 'staff' ? (
                    <option value="staff_self">শিক্ষক/কর্মচারীর নিজস্ব সম্মতি (Staff Self Consent)</option>
                  ) : (
                    <>
                      <option value="guardian_minor">অভিভাবকের সম্মতি — অপ্রাপ্তবয়স্ক (Guardian Consent)</option>
                      <option value="student_adult">প্রাপ্তবয়স্ক শিক্ষার্থীর সম্মতি (Adult Student Consent)</option>
                    </>
                  )}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  সম্মতি প্রদানকারীর নাম / Consent Signer Name *
                </label>
                <input
                  type="text"
                  value={consentGivenBy}
                  onChange={(e) => setConsentGivenBy(e.target.value)}
                  disabled={cameraActive}
                  placeholder={target.personType === 'staff' ? 'শিক্ষক/কর্মচারীর নাম' : 'অভিভাবকের পূর্ণ নাম'}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-800"
                />
              </div>
            </div>

            <label className="flex items-start gap-2.5 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={consentChecked}
                onChange={(e) => setConsentChecked(e.target.checked)}
                disabled={cameraActive}
                className="mt-0.5 h-4 w-4 rounded border-slate-300 text-emerald-600"
              />
              <span>
                আমি নিশ্চিত করছি যে এই ব্যক্তির (বা শিক্ষার্থীর অভিভাবকের) লিখিত/মৌখিক সম্মতি নেওয়া হয়েছে। কোনো ছবি বা ভিডিও সংরক্ষণ করা হবে না—শুধুমাত্র এনক্রিপ্টেড গাণিতিক ফেস টেমপ্লেট স্থানীয়ভাবে সংরক্ষিত হবে এবং যেকোনো সময় প্রত্যাহার করা যাবে।
              </span>
            </label>
          </div>

          {/* Live Camera Viewport */}
          <div className="rounded-xl border border-slate-200 bg-slate-950 overflow-hidden relative aspect-[4/3] max-h-72 flex items-center justify-center">
            <video
              ref={videoRef}
              playsInline
              muted
              className={`h-full w-full object-cover ${cameraActive ? 'block' : 'hidden'}`}
            />
            <canvas
              ref={overlayCanvasRef}
              className={`pointer-events-none absolute inset-0 h-full w-full object-cover ${
                cameraActive ? 'block' : 'hidden'
              }`}
            />
            {!cameraActive && (
              <div className="text-center px-6 py-8 text-slate-300 space-y-2">
                <Camera className="h-10 w-10 mx-auto text-slate-400" />
                <p className="text-xs font-medium">
                  সরাসরি লাইভ ক্যামেরা থেকে ৩টি যাচাইকৃত স্যাম্পল গ্রহণ করা হবে। প্রোফাইল ছবি থেকে স্বয়ংক্রিয় এনরোলমেন্ট নিষিদ্ধ।
                </p>
                <p className="text-[11px] text-slate-400">
                  Live camera capture only (3 verified embeddings + PAD liveness). Profile photos are never used.
                </p>
              </div>
            )}

            {cameraActive && (
              <div className="absolute bottom-2 left-2 right-2 flex items-center justify-between rounded-lg bg-slate-900/80 px-3 py-1.5 text-[11px] text-white backdrop-blur-sm">
                <span>
                  স্যাম্পল: <strong>{capturedCount}/{REQUIRED_EMBEDDINGS}</strong>
                </span>
                <span>
                  ফ্রেম মান: <strong>{qualityPct}%</strong>
                </span>
                {engineBackend && <span className="uppercase text-emerald-300">{engineBackend}</span>}
              </div>
            )}
          </div>

          {/* Status & Error Banners */}
          {statusMessage && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-900 flex items-center gap-2">
              {saving || engineLoading ? (
                <Loader2 className="h-4 w-4 animate-spin text-emerald-700 shrink-0" />
              ) : (
                <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
              )}
              <span>{statusMessage}</span>
            </div>
          )}
          {errorMessage && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-900 flex items-start gap-2">
              <ShieldAlert className="h-4 w-4 text-rose-600 shrink-0 mt-0.5" />
              <span>{errorMessage}</span>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50 px-5 py-3">
          <button
            type="button"
            onClick={() => {
              stopCamera();
              onClose();
            }}
            className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100"
          >
            বন্ধ করুন / Close
          </button>

          {!cameraActive ? (
            <button
              type="button"
              disabled={!platformProtected || !consentChecked || !consentGivenBy.trim() || engineLoading || saving}
              onClick={startLiveEnrollment}
              className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              {engineLoading || saving ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : isActiveTemplate ? (
                <RefreshCw className="h-4 w-4" />
              ) : (
                <Camera className="h-4 w-4" />
              )}
              {isActiveTemplate ? 'পুনরায় এনরোল করুন / Re-enroll' : 'লাইভ ক্যামেরা শুরু করুন / Start Live Capture'}
            </button>
          ) : (
            <button
              type="button"
              onClick={stopCamera}
              className="inline-flex items-center gap-2 rounded-lg bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-700"
            >
              ক্যামেরা বন্ধ করুন / Stop Camera
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
