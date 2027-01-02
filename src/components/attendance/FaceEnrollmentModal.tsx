import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera,
  CheckCircle2,
  Loader2,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Trash2,
  UserCheck,
  X,
  XCircle,
} from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import type {
  AttendancePersonType,
  FaceConsentType,
  FaceTemplateRecord,
  MobileScannerSessionRecord,
} from '../../types';
import {
  deletePersonFaceTemplatePermanently,
  enrollPersonFaceTemplate,
  revokePersonFaceTemplate,
} from '../../services/attendance/faceEnrollmentService';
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
import { canProtectFaceTemplatesOnPlatform } from '../../services/attendance/faceTemplateCrypto';
import {
  cancelHostMobileFaceEnrollment,
  getHostMobileFaceEnrollmentStatus,
  isDesktopMobileHostAvailable,
  listHostMobileScanners,
  startHostMobileFaceEnrollment,
  type HostMobileFaceEnrollmentStatus,
} from '../../services/attendance/mobileScannerService';
import { toBengaliNumber } from '../../utils/bengaliUtils';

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
  /** Optional bulk progress indicator (e.g. 1 of 12) */
  bulkProgress?: { current: number; total: number } | null;
  /** Remembers preferred trusted phone across sequential bulk enrollment */
  preferredMobileScannerId?: string;
  onPreferredMobileScannerChange?: (scannerId: string) => void;
  onClose: () => void;
  onCompleted?: (record: FaceTemplateRecord | null) => void;
}

const REQUIRED_EMBEDDINGS = 3;

export const FaceEnrollmentModal: React.FC<FaceEnrollmentModalProps> = ({
  open,
  institutionId,
  target,
  existingTemplate,
  bulkProgress,
  preferredMobileScannerId,
  onPreferredMobileScannerChange,
  onClose,
  onCompleted,
}) => {
  const language = useAppStore((s) => s.language);
  const isBn = language === 'bn';
  const fmtNum = useCallback((n: number | string) => (isBn ? toBengaliNumber(n) : String(n)), [isBn]);

  const [consentType, setConsentType] = useState<FaceConsentType>('staff_self');
  const [consentGivenBy, setConsentGivenBy] = useState('');
  const [consentChecked, setConsentChecked] = useState(false);

  // Camera source: local webcam vs trusted connected mobile device
  const isDesktopHost = isDesktopMobileHostAvailable();
  const [captureSource, setCaptureSource] = useState<'webcam' | 'mobile'>('webcam');
  const [trustedPhones, setTrustedPhones] = useState<MobileScannerSessionRecord[]>([]);
  const [selectedScannerId, setSelectedScannerId] = useState<string>(preferredMobileScannerId || '');
  const [mobileEnrollSession, setMobileEnrollSession] = useState<HostMobileFaceEnrollmentStatus | null>(null);
  const [mobileBusy, setMobileBusy] = useState(false);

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
  const mobilePollTimerRef = useRef<number | null>(null);
  const capturingRef = useRef(false);
  const embeddingsRef = useRef<number[][]>([]);
  const padSamplesRef = useRef<PadFrameSample[]>([]);
  const qualityScoresRef = useRef<number[]>([]);

  const platformProtected = canProtectFaceTemplatesOnPlatform();

  const stopMobilePoll = useCallback(() => {
    if (mobilePollTimerRef.current !== null) {
      window.clearInterval(mobilePollTimerRef.current);
      mobilePollTimerRef.current = null;
    }
  }, []);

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

  // Load approved trusted phones when running on desktop host
  const refreshTrustedPhones = useCallback(async () => {
    if (!isDesktopHost) return;
    try {
      const list = await listHostMobileScanners();
      const approved = list.filter((s) => s.status === 'approved');
      setTrustedPhones(approved);
      if (approved.length > 0) {
        const isOnline = (s: MobileScannerSessionRecord) =>
          Date.now() - Date.parse(s.lastActivityAt || '') < 60_000;
        const preferred =
          approved.find((s) => s.scannerId === (preferredMobileScannerId || selectedScannerId)) ||
          approved.find(isOnline) ||
          approved[0];
        if (preferred) {
          setSelectedScannerId(preferred.scannerId);
          if (preferredMobileScannerId && preferred.scannerId === preferredMobileScannerId) {
            setCaptureSource('mobile');
          }
        }
      }
    } catch {
      setTrustedPhones([]);
    }
  }, [isDesktopHost, preferredMobileScannerId, selectedScannerId]);

  useEffect(() => {
    if (!open || !target) {
      stopCamera();
      stopMobilePoll();
      setMobileEnrollSession(null);
      return;
    }
    setConsentType(target.personType === 'staff' ? 'staff_self' : 'guardian_minor');
    setConsentGivenBy(
      target.personType === 'staff' ? target.displayName : target.defaultGuardianName || ''
    );
    setConsentChecked(false);
    setCapturedCount(0);
    setQualityPct(0);
    setErrorMessage('');
    setStatusMessage('');
    setMobileEnrollSession(null);
    embeddingsRef.current = [];
    padSamplesRef.current = [];
    qualityScoresRef.current = [];
    void refreshTrustedPhones();
    return () => {
      stopCamera();
      stopMobilePoll();
    };
  }, [open, target, stopCamera, stopMobilePoll, refreshTrustedPhones]);

  const drawOverlay = useCallback(
    (
      box: { x: number; y: number; width: number; height: number; landmarks?: [number, number][] } | null,
      frameW: number,
      frameH: number,
      ok: boolean
    ) => {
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

  const finalizeWebcamEnrollment = useCallback(async () => {
    if (!target) return;
    stopCamera();
    setSaving(true);
    setErrorMessage('');
    setStatusMessage(
      isBn
        ? 'লাইভনেস যাচাই ও এনক্রিপ্টেড টেমপ্লেট সংরক্ষণ করা হচ্ছে...'
        : 'Verifying liveness and saving encrypted template...'
    );
    try {
      const pad = assessMultiFramePad(padSamplesRef.current);
      if (!pad.passed) {
        setErrorMessage(
          isBn
            ? 'লাইভনেস যাচাই সম্পন্ন হয়নি। সরাসরি ক্যামেরার সামনে স্বাভাবিকভাবে নড়াচড়া করে আবার চেষ্টা করুন।'
            : 'Liveness verification did not pass. Please retry live in front of the camera with natural movement.'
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

      setStatusMessage(
        isBn ? 'ফেস এনরোলমেন্ট সফলভাবে সম্পন্ন হয়েছে।' : 'Face enrollment completed securely.'
      );
      onCompleted?.(saved);
    } catch (err: any) {
      setErrorMessage(
        err?.message || (isBn ? 'ফেস এনরোলমেন্ট সংরক্ষণ ব্যর্থ হয়েছে।' : 'Face enrollment failed.')
      );
    } finally {
      setSaving(false);
    }
  }, [consentGivenBy, consentType, institutionId, isBn, onCompleted, stopCamera, target]);

  const startLiveWebcamEnrollment = useCallback(
    async (forceReset = false) => {
      if (!target) return;
      if (!platformProtected) {
        setErrorMessage(
          isBn
            ? 'এই ব্রাউজারে এনক্রিপশন সুবিধা উপলব্ধ নয়। সুরক্ষিত HTTPS বা ডেস্কটপ অ্যাপ ব্যবহার করুন।'
            : 'Encryption is unavailable in this browser context. Use HTTPS or the desktop app.'
        );
        return;
      }
      if (!consentChecked || !consentGivenBy.trim()) {
        setErrorMessage(
          isBn
            ? 'সম্মতি প্রদানকারীর নাম লিখুন এবং সম্মতি নিশ্চিত করুন।'
            : 'Enter the consent signer name and confirm consent before proceeding.'
        );
        return;
      }

      setErrorMessage('');
      setCapturedCount(0);
      setQualityPct(0);
      embeddingsRef.current = [];
      padSamplesRef.current = [];
      qualityScoresRef.current = [];

      try {
        if (forceReset) {
          await resetFaceEngine();
          setEngineReady(false);
        }
        if (!engineReady || forceReset) {
          setEngineLoading(true);
          setStatusMessage(
            isBn
              ? 'স্থানীয় ফেস মডেল লোড ও নিরাপত্তা যাচাই করা হচ্ছে...'
              : 'Loading and verifying local face models...'
          );
          const st = await initializeFaceEngine();
          setEngineReady(st.initialized);
          setEngineBackend(st.executionProvider);
          setEngineLoading(false);
        }

        if (!navigator.mediaDevices?.getUserMedia) {
          throw new Error(
            isBn
              ? 'এই ডিভাইসে ক্যামেরা অ্যাক্সেস পাওয়া যায়নি।'
              : 'Camera access is unavailable on this device.'
          );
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
        setStatusMessage(
          isBn
            ? 'ক্যামেরার দিকে সোজা তাকান এবং স্বাভাবিকভাবে হালকা নড়াচড়া করুন।'
            : 'Look directly at the camera with slight natural movement.'
        );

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
                  setStatusMessage(
                    isBn ? 'মুখ শনাক্ত হয়নি — ক্যামেরার সামনে আসুন।' : 'No face detected — position face in frame.'
                  );
                } else if (qual.reasons.includes('multiple_faces_detected')) {
                  setStatusMessage(
                    isBn
                      ? 'একাধিক মুখ দেখা যাচ্ছে — ফ্রেমে শুধু একজন থাকুন।'
                      : 'Multiple faces detected — only one person at a time.'
                  );
                } else if (qual.reasons.includes('too_dark')) {
                  setStatusMessage(
                    isBn ? 'আলো কম — পর্যাপ্ত আলোয় দাঁড়ান।' : 'Lighting is too dark — move to brighter light.'
                  );
                } else if (qual.reasons.includes('too_blurry')) {
                  setStatusMessage(
                    isBn ? 'ছবি ঝাপসা — স্থির হয়ে ক্যামেরার দিকে তাকান।' : 'Frame is blurry — hold steady.'
                  );
                } else if (qual.reasons.includes('face_too_small')) {
                  setStatusMessage(
                    isBn ? 'ক্যামেরার আরেকটু কাছে আসুন।' : 'Move slightly closer to the camera.'
                  );
                } else {
                  setStatusMessage(
                    isBn ? 'মুখ মাঝখানে রেখে সোজা তাকান।' : 'Center your face and look straight ahead.'
                  );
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
                  isBn
                    ? `${fmtNum(count)}/${fmtNum(REQUIRED_EMBEDDINGS)}টি লাইভ স্যাম্পল গৃহীত হয়েছে...`
                    : `Captured ${count}/${REQUIRED_EMBEDDINGS} live samples...`
                );
                if (count >= REQUIRED_EMBEDDINGS) {
                  capturingRef.current = false;
                  void finalizeWebcamEnrollment();
                  return;
                }
              }
            }
          } catch (err: any) {
            setErrorMessage(
              err?.message || (isBn ? 'ফেস বিশ্লেষণে ত্রুটি হয়েছে।' : 'Face analysis error.')
            );
          }

          if (capturingRef.current) {
            loopTimerRef.current = window.setTimeout(stepFrame, 380);
          }
        };

        loopTimerRef.current = window.setTimeout(stepFrame, 350);
      } catch (err: any) {
        setEngineLoading(false);
        stopCamera();
        setErrorMessage(
          err?.message ||
            (isBn ? 'ক্যামেরা বা ফেস মডেল চালু করা যায়নি।' : 'Unable to start camera or face models.')
        );
      }
    },
    [
      consentChecked,
      consentGivenBy,
      drawOverlay,
      engineReady,
      finalizeWebcamEnrollment,
      fmtNum,
      isBn,
      platformProtected,
      stopCamera,
      target,
    ]
  );

  const startTrustedMobileEnrollment = useCallback(async () => {
    if (!target) return;
    if (!consentChecked || !consentGivenBy.trim()) {
      setErrorMessage(
        isBn
          ? 'সম্মতি প্রদানকারীর নাম লিখুন এবং সম্মতি নিশ্চিত করুন।'
          : 'Enter the consent signer name and confirm consent before proceeding.'
      );
      return;
    }
    if (!selectedScannerId) {
      setErrorMessage(
        isBn ? 'একটি সংযুক্ত বিশ্বস্ত মোবাইল নির্বাচন করুন।' : 'Select a connected trusted mobile device.'
      );
      return;
    }

    setMobileBusy(true);
    setErrorMessage('');
    setStatusMessage(
      isBn
        ? 'নির্বাচিত মোবাইলে এনরোলমেন্ট অনুরোধ পাঠানো হচ্ছে...'
        : 'Sending enrollment request to selected mobile device...'
    );
    try {
      onPreferredMobileScannerChange?.(selectedScannerId);
      const req = await startHostMobileFaceEnrollment({
        scannerId: selectedScannerId,
        institutionId,
        personType: target.personType,
        personId: target.personId,
        displayName: target.displayName,
        subtitle: target.subtitle,
        consentType,
        consentGivenBy: consentGivenBy.trim(),
      });
      setMobileEnrollSession(req);
      setStatusMessage(
        isBn
          ? 'মোবাইল স্ক্রিনে এনরোলমেন্ট নির্দেশনা চালু হয়েছে। ফোনে ক্যামেরার সামনে দাঁড়িয়ে সম্পন্ন করুন।'
          : 'Enrollment prompt sent to the phone. Complete live face capture on the mobile device.'
      );

      stopMobilePoll();
      mobilePollTimerRef.current = window.setInterval(async () => {
        try {
          const st = await getHostMobileFaceEnrollmentStatus(req.enrollmentId);
          if (!st) return;
          setMobileEnrollSession(st);
          if (st.status === 'completed') {
            stopMobilePoll();
            setStatusMessage(
              isBn
                ? 'মোবাইল থেকে ফেস এনরোলমেন্ট যাচাই ও সংরক্ষিত হয়েছে।'
                : 'Mobile face enrollment verified and saved.'
            );
            onCompleted?.(null);
          } else if (st.status === 'cancelled' || st.status === 'expired' || st.status === 'failed') {
            stopMobilePoll();
            setErrorMessage(
              st.error ||
                (st.status === 'expired'
                  ? isBn
                    ? 'এনরোলমেন্ট অনুরোধের সময় শেষ হয়েছে। পুনরায় পাঠান।'
                    : 'Enrollment request expired. Please send again.'
                  : isBn
                    ? 'মোবাইল এনরোলমেন্ট বাতিল হয়েছে।'
                    : 'Mobile enrollment was cancelled.')
            );
          }
        } catch {
          // ignore transient poll hiccup
        }
      }, 1200);
    } catch (err: any) {
      setErrorMessage(
        err?.message ||
          (isBn ? 'মোবাইলে এনরোলমেন্ট অনুরোধ পাঠানো যায়নি।' : 'Failed to send mobile enrollment request.')
      );
    } finally {
      setMobileBusy(false);
    }
  }, [
    consentChecked,
    consentGivenBy,
    consentType,
    institutionId,
    isBn,
    onCompleted,
    onPreferredMobileScannerChange,
    selectedScannerId,
    stopMobilePoll,
    target,
  ]);

  const handleCancelMobileEnrollment = async () => {
    stopMobilePoll();
    if (mobileEnrollSession?.enrollmentId) {
      await cancelHostMobileFaceEnrollment(mobileEnrollSession.enrollmentId).catch(() => {});
    }
    setMobileEnrollSession(null);
    setStatusMessage('');
  };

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
          ? isBn
            ? 'সম্মতি প্রত্যাহার ও ফেস টেমপ্লেট বাতিল করা হয়েছে।'
            : 'Consent withdrawn and face template revoked.'
          : isBn
            ? 'ফেস টেমপ্লেট বাতিল করা হয়েছে।'
            : 'Face template revoked.'
      );
      onCompleted?.(null);
    } catch (err: any) {
      setErrorMessage(err?.message || (isBn ? 'টেমপ্লেট বাতিল করা যায়নি।' : 'Failed to revoke template.'));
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
      setStatusMessage(
        isBn ? 'ফেস টেমপ্লেট স্থায়ীভাবে মুছে ফেলা হয়েছে।' : 'Face template permanently deleted.'
      );
      onCompleted?.(null);
    } catch (err: any) {
      setErrorMessage(err?.message || (isBn ? 'টেমপ্লেট মুছে ফেলা যায়নি।' : 'Failed to delete template.'));
    } finally {
      setActionBusy(false);
    }
  };

  if (!open || !target) return null;

  const isActiveTemplate = existingTemplate?.status === 'active';
  const isWaitingForMobile = mobileEnrollSession?.status === 'pending';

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
              <div className="flex items-center gap-2">
                <h3 className="text-base font-bold text-slate-900 truncate">
                  {isBn ? 'ফেস এনরোলমেন্ট' : 'Face Enrollment'}
                </h3>
                {bulkProgress && (
                  <span className="rounded-full bg-slate-200 px-2 py-0.5 text-[11px] font-semibold text-slate-700">
                    {fmtNum(bulkProgress.current)}/{fmtNum(bulkProgress.total)}
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-600 truncate">
                {target.displayName} {target.subtitle ? `• ${target.subtitle}` : ''}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              stopCamera();
              void handleCancelMobileEnrollment();
              onClose();
            }}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-200/70 hover:text-slate-800"
            aria-label={isBn ? 'বন্ধ করুন' : 'Close'}
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        <div className="overflow-y-auto p-5 space-y-4">
          {!platformProtected && captureSource === 'webcam' && (
            <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 flex items-start gap-2">
              <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5 text-amber-600" />
              <span>
                {isBn
                  ? 'এই ব্রাউজারে এনক্রিপশন সুবিধা নেই। বায়োমেট্রিক টেমপ্লেট সংরক্ষণের জন্য HTTPS বা ডেস্কটপ অ্যাপ ব্যবহার করুন।'
                  : 'WebCrypto encryption is unavailable in this browser context. Use HTTPS or the desktop app.'}
              </span>
            </div>
          )}

          {/* Existing Template Status */}
          {existingTemplate && (
            <div
              className={`rounded-xl border p-3.5 flex flex-wrap items-center justify-between gap-3 ${
                isActiveTemplate ? 'border-emerald-200 bg-emerald-50/70' : 'border-slate-200 bg-slate-50'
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
                    {isActiveTemplate
                      ? isBn
                        ? 'বর্তমান অবস্থা: সক্রিয়'
                        : 'Current status: Active'
                      : isBn
                        ? 'বর্তমান অবস্থা: বাতিল'
                        : 'Current status: Revoked'}
                  </span>
                </div>
                <div className="text-slate-600">
                  {isBn ? 'সম্মতিদাতা' : 'Consent'}: {existingTemplate.consentGivenBy}
                </div>
                {isActiveTemplate && (
                  <div className="text-slate-500">
                    {isBn
                      ? `মান ${fmtNum(Math.round(existingTemplate.qualityScore * 100))}% • লাইভনেস ${fmtNum(Math.round(existingTemplate.livenessScore * 100))}% • স্যাম্পল ${fmtNum(existingTemplate.embeddingCount)}`
                      : `Quality ${Math.round(existingTemplate.qualityScore * 100)}% • Liveness ${Math.round(existingTemplate.livenessScore * 100)}% • Samples ${existingTemplate.embeddingCount}`}
                  </div>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {isActiveTemplate && (
                  <>
                    <button
                      type="button"
                      disabled={actionBusy || cameraActive || isWaitingForMobile}
                      onClick={() => handleRevoke(false)}
                      className="rounded-lg border border-amber-300 bg-white px-2.5 py-1.5 text-xs font-medium text-amber-800 hover:bg-amber-50 disabled:opacity-50"
                    >
                      {isBn ? 'বাতিল করুন' : 'Revoke'}
                    </button>
                    <button
                      type="button"
                      disabled={actionBusy || cameraActive || isWaitingForMobile}
                      onClick={() => handleRevoke(true)}
                      className="rounded-lg border border-rose-300 bg-white px-2.5 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                    >
                      {isBn ? 'সম্মতি প্রত্যাহার' : 'Withdraw Consent'}
                    </button>
                  </>
                )}
                <button
                  type="button"
                  disabled={actionBusy || cameraActive || isWaitingForMobile}
                  onClick={handlePermanentDelete}
                  className="inline-flex items-center gap-1 rounded-lg border border-rose-300 bg-rose-50 px-2.5 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-100 disabled:opacity-50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  {isBn ? 'স্থায়ীভাবে মুছুন' : 'Delete Permanently'}
                </button>
              </div>
            </div>
          )}

          {/* Step 1: Consent */}
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-3">
            <div className="text-xs font-semibold text-slate-800">
              {isBn ? '১. সম্মতি নিশ্চিতকরণ' : '1. Confirm Consent'}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  {isBn ? 'সম্মতির ধরন' : 'Consent Type'}
                </label>
                <select
                  value={consentType}
                  onChange={(e) => setConsentType(e.target.value as FaceConsentType)}
                  disabled={cameraActive || isWaitingForMobile}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-800"
                >
                  {target.personType === 'staff' ? (
                    <option value="staff_self">
                      {isBn ? 'শিক্ষক/কর্মচারীর নিজস্ব সম্মতি' : 'Staff Self Consent'}
                    </option>
                  ) : (
                    <>
                      <option value="guardian_minor">
                        {isBn ? 'অভিভাবকের সম্মতি (অপ্রাপ্তবয়স্ক)' : 'Guardian Consent (Minor)'}
                      </option>
                      <option value="student_adult">
                        {isBn ? 'প্রাপ্তবয়স্ক শিক্ষার্থীর সম্মতি' : 'Adult Student Consent'}
                      </option>
                    </>
                  )}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  {isBn ? 'সম্মতি প্রদানকারীর নাম *' : 'Consent Signer Name *'}
                </label>
                <input
                  type="text"
                  value={consentGivenBy}
                  onChange={(e) => setConsentGivenBy(e.target.value)}
                  disabled={cameraActive || isWaitingForMobile}
                  placeholder={
                    target.personType === 'staff'
                      ? isBn
                        ? 'শিক্ষক/কর্মচারীর নাম'
                        : 'Staff member name'
                      : isBn
                        ? 'অভিভাবকের পূর্ণ নাম'
                        : 'Guardian full name'
                  }
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-800"
                />
              </div>
            </div>

            <label className="flex items-start gap-2.5 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={consentChecked}
                onChange={(e) => setConsentChecked(e.target.checked)}
                disabled={cameraActive || isWaitingForMobile}
                className="mt-0.5 h-4 w-4 rounded border-slate-300 text-emerald-600"
              />
              <span>
                {isBn
                  ? 'সংশ্লিষ্ট ব্যক্তি বা অভিভাবকের স্পষ্ট সম্মতি নেওয়া হয়েছে। কোনো ছবি বা ভিডিও সংরক্ষিত হবে না—শুধুমাত্র এনক্রিপ্টেড টেমপ্লেট স্থানীয়ভাবে সংরক্ষিত হবে এবং যেকোনো সময় প্রত্যাহার করা যাবে।'
                  : 'Explicit consent has been obtained from the person or guardian. No photos or videos are saved—only encrypted mathematical templates are stored locally and can be revoked anytime.'}
              </span>
            </label>
          </div>

          {/* Step 2: Camera Source Selector */}
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-semibold text-slate-800">
                {isBn ? '২. ক্যামেরা নির্বাচন' : '2. Select Camera'}
              </div>
              <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5 text-xs">
                <button
                  type="button"
                  disabled={cameraActive || isWaitingForMobile}
                  onClick={() => setCaptureSource('webcam')}
                  className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 font-semibold transition ${
                    captureSource === 'webcam'
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Camera className="h-3.5 w-3.5" />
                  {isBn ? 'কম্পিউটার ক্যামেরা' : 'Local Webcam'}
                </button>
                {isDesktopHost && (
                  <button
                    type="button"
                    disabled={cameraActive || isWaitingForMobile}
                    onClick={() => {
                      setCaptureSource('mobile');
                      void refreshTrustedPhones();
                    }}
                    className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 font-semibold transition ${
                      captureSource === 'mobile'
                        ? 'bg-emerald-600 text-white'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <Smartphone className="h-3.5 w-3.5" />
                    {isBn ? 'সংযুক্ত মোবাইল' : 'Trusted Mobile'}
                  </button>
                )}
              </div>
            </div>

            {captureSource === 'mobile' ? (
              <div className="space-y-3">
                {trustedPhones.length === 0 ? (
                  <div className="rounded-lg border border-slate-200 bg-white p-3 text-xs text-slate-600">
                    {isBn
                      ? 'কোনো অনুমোদিত মোবাইল ডিভাইস পাওয়া যায়নি। প্রথমে ডিভাইস ও সেটিংস থেকে একটি মোবাইল যুক্ত করুন।'
                      : 'No approved trusted mobile devices found. Pair a mobile companion under Devices & Settings first.'}
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={selectedScannerId}
                      onChange={(e) => setSelectedScannerId(e.target.value)}
                      disabled={isWaitingForMobile}
                      className="flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-800"
                    >
                      {trustedPhones.map((phone) => {
                        const online = Date.now() - Date.parse(phone.lastActivityAt || '') < 60_000;
                        return (
                          <option key={phone.scannerId} value={phone.scannerId}>
                            {phone.deviceName} ({online ? (isBn ? 'অনলাইন' : 'Online') : (isBn ? 'অপেক্ষমাণ' : 'Standby')})
                          </option>
                        );
                      })}
                    </select>
                    <button
                      type="button"
                      disabled={isWaitingForMobile}
                      onClick={() => void refreshTrustedPhones()}
                      className="rounded-lg border border-slate-300 bg-white p-2 text-slate-600 hover:bg-slate-100"
                      aria-label={isBn ? 'তালিকা রিফ্রেশ করুন' : 'Refresh devices'}
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}

                {isWaitingForMobile && (
                  <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-center space-y-2">
                    <Loader2 className="h-7 w-7 mx-auto animate-spin text-emerald-600" />
                    <div className="text-xs font-semibold text-emerald-900">
                      {isBn
                        ? 'মোবাইলে লাইভ ফেস ধারণের অপেক্ষায়...'
                        : 'Waiting for live face capture on the mobile device...'}
                    </div>
                    <p className="text-[11px] text-emerald-800">
                      {isBn
                        ? 'ফোনের স্ক্রিনে স্বয়ংক্রিয়ভাবে এনরোলমেন্ট ক্যামেরা চালু হবে এবং সম্পন্ন হলে এখানে নিশ্চিত করা হবে।'
                        : 'The enrollment camera opens automatically on the phone and confirms here once saved.'}
                    </p>
                  </div>
                )}
              </div>
            ) : (
              <div className="rounded-xl border border-slate-200 bg-slate-950 overflow-hidden relative aspect-[4/3] max-h-64 flex items-center justify-center">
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
                  <div className="text-center px-6 py-6 text-slate-300 space-y-1.5">
                    <Camera className="h-9 w-9 mx-auto text-slate-400" />
                    <p className="text-xs font-medium">
                      {isBn
                        ? 'সরাসরি লাইভ ক্যামেরা থেকে ৩টি যাচাইকৃত স্যাম্পল গ্রহণ করা হবে।'
                        : 'Captures 3 verified live camera samples with liveness verification.'}
                    </p>
                  </div>
                )}
                {cameraActive && (
                  <div className="absolute bottom-2 left-2 right-2 flex items-center justify-between rounded-lg bg-slate-900/80 px-3 py-1.5 text-[11px] text-white">
                    <span>
                      {isBn ? 'স্যাম্পল' : 'Samples'}:{' '}
                      <strong>
                        {fmtNum(capturedCount)}/{fmtNum(REQUIRED_EMBEDDINGS)}
                      </strong>
                    </span>
                    <span>
                      {isBn ? 'মান' : 'Quality'}: <strong>{fmtNum(qualityPct)}%</strong>
                    </span>
                    {engineBackend && <span className="uppercase text-emerald-300">{engineBackend}</span>}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Status & Error Banners */}
          {statusMessage && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-900 flex items-center gap-2">
              {saving || engineLoading || mobileBusy ? (
                <Loader2 className="h-4 w-4 animate-spin text-emerald-700 shrink-0" />
              ) : (
                <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
              )}
              <span>{statusMessage}</span>
            </div>
          )}
          {errorMessage && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-900 flex items-center justify-between gap-2">
              <div className="flex items-start gap-2">
                <ShieldAlert className="h-4 w-4 text-rose-600 shrink-0 mt-0.5" />
                <span>{errorMessage}</span>
              </div>
              {captureSource === 'webcam' && !cameraActive && (
                <button
                  type="button"
                  onClick={() => void startLiveWebcamEnrollment(true)}
                  className="shrink-0 rounded-lg border border-rose-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-50"
                >
                  {isBn ? 'পুনরায় চেষ্টা' : 'Retry'}
                </button>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50 px-5 py-3">
          <button
            type="button"
            onClick={() => {
              stopCamera();
              void handleCancelMobileEnrollment();
              onClose();
            }}
            className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100"
          >
            {isBn ? 'বন্ধ করুন' : 'Close'}
          </button>

          {captureSource === 'mobile' ? (
            isWaitingForMobile ? (
              <button
                type="button"
                onClick={() => void handleCancelMobileEnrollment()}
                className="inline-flex items-center gap-2 rounded-lg bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-700"
              >
                {isBn ? 'অনুরোধ বাতিল করুন' : 'Cancel Request'}
              </button>
            ) : (
              <button
                type="button"
                disabled={!consentChecked || !consentGivenBy.trim() || !selectedScannerId || mobileBusy}
                onClick={() => void startTrustedMobileEnrollment()}
                className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                {mobileBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Smartphone className="h-4 w-4" />}
                {isBn ? 'মোবাইলে এনরোল শুরু করুন' : 'Start on Mobile Device'}
              </button>
            )
          ) : !cameraActive ? (
            <button
              type="button"
              disabled={!platformProtected || !consentChecked || !consentGivenBy.trim() || engineLoading || saving}
              onClick={() => void startLiveWebcamEnrollment(false)}
              className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              {engineLoading || saving ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : isActiveTemplate ? (
                <RefreshCw className="h-4 w-4" />
              ) : (
                <Camera className="h-4 w-4" />
              )}
              {isActiveTemplate
                ? isBn
                  ? 'পুনরায় এনরোল করুন'
                  : 'Re-enroll Face'
                : isBn
                  ? 'ক্যামেরা চালু করুন'
                  : 'Start Live Capture'}
            </button>
          ) : (
            <button
              type="button"
              onClick={stopCamera}
              className="inline-flex items-center gap-2 rounded-lg bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-700"
            >
              {isBn ? 'ক্যামেরা বন্ধ করুন' : 'Stop Camera'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
