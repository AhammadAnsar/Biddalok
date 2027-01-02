import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Loader2,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  XCircle,
} from 'lucide-react';
import type {
  AttendancePersonType,
  FaceRecognitionMode,
  FaceRecognitionSettings,
} from '../../types';
import {
  identifyFace1ToN,
  verifyFace1To1,
  type DecryptedEnrolledTemplate,
} from '../../services/attendance/faceMatcher';
import {
  assessFaceFrameQuality,
  assessMultiFramePad,
  type PadFrameSample,
} from '../../services/attendance/faceQualityAndPad';
import {
  checkOfflineFaceAssetsReady,
  extractVideoFrameRgba,
  inferFaceFrame,
  initializeFaceEngine,
  resetFaceEngine,
} from '../../services/attendance/faceWorkerClient';
import { canProtectFaceTemplatesOnPlatform } from '../../services/attendance/faceTemplateCrypto';
import { toBengaliNumber } from '../../utils/bengaliUtils';

export interface PendingQrFaceTarget {
  personType: AttendancePersonType;
  personId: string;
  displayName: string;
  qrPayload: string;
}

export interface VerifiedFaceAttendanceEvent {
  identificationMethod: 'face_1to1' | 'face_1toN';
  personType: AttendancePersonType;
  personId: string;
  templateVersion: string;
  matchScore: number;
  livenessScore: number;
  humanReviewed: boolean;
  qrPayload?: string;
}

interface PendingHumanReview {
  identificationMethod: 'face_1to1' | 'face_1toN';
  personType: AttendancePersonType;
  personId: string;
  displayName: string;
  templateVersion: string;
  matchScore: number;
  livenessScore: number;
  qrPayload?: string;
}

interface FaceModeScannerPanelProps {
  isBn: boolean;
  faceSettings: FaceRecognitionSettings | null;
  templates: DecryptedEnrolledTemplate[];
  mode: FaceRecognitionMode;
  onModeChange: (mode: FaceRecognitionMode) => void;
  /** Shared live camera video element from the parent scanner */
  videoRef: React.RefObject<HTMLVideoElement | null>;
  cameraActive: boolean;
  /** For QR + Face (1:1): the person resolved from the just-scanned QR card */
  pendingQrTarget?: PendingQrFaceTarget | null;
  onClearQrTarget?: () => void;
  resolveDisplayName: (personType: AttendancePersonType, personId: string) => string;
  onFaceVerified: (ev: VerifiedFaceAttendanceEvent) => Promise<void>;
}

const FACE_HOLD_COOLDOWN_MS = 12_000;

export const FaceModeScannerPanel: React.FC<FaceModeScannerPanelProps> = ({
  isBn,
  faceSettings,
  templates,
  mode,
  onModeChange,
  videoRef,
  cameraActive,
  pendingQrTarget,
  onClearQrTarget,
  resolveDisplayName,
  onFaceVerified,
}) => {
  const [engineReady, setEngineReady] = useState(false);
  const [engineLoading, setEngineLoading] = useState(false);
  const [statusText, setStatusText] = useState<string>('');
  const [errorText, setErrorText] = useState<string>('');
  const [pendingReview, setPendingReview] = useState<PendingHumanReview | null>(null);

  const workCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const padWindowRef = useRef<PadFrameSample[]>([]);
  const timerRef = useRef<number | null>(null);
  const busyRef = useRef(false);
  const cooldownMapRef = useRef<Map<string, number>>(new Map());

  const platformProtected = canProtectFaceTemplatesOnPlatform();

  // Keep latest props in refs so continuous face loop never uses stale closures
  const latestRef = useRef({
    faceSettings,
    templates,
    mode,
    cameraActive,
    pendingQrTarget,
    pendingReview,
    resolveDisplayName,
    onFaceVerified,
    onClearQrTarget,
  });
  latestRef.current = {
    faceSettings,
    templates,
    mode,
    cameraActive,
    pendingQrTarget,
    pendingReview,
    resolveDisplayName,
    onFaceVerified,
    onClearQrTarget,
  };

  useEffect(() => {
    if (!faceSettings?.enabled || mode === 'qr_only' || !platformProtected) return;
    if (engineReady || engineLoading) return;
    let cancelled = false;
    setEngineLoading(true);
    initializeFaceEngine()
      .then((st) => {
        if (!cancelled) {
          setEngineReady(st.initialized);
          setEngineLoading(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setEngineLoading(false);
          setErrorText(err?.message || 'Failed to initialize local face models.');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [faceSettings?.enabled, mode, platformProtected, engineReady, engineLoading]);

  const stopLoop = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    padWindowRef.current = [];
  }, []);

  useEffect(() => {
    const shouldRun =
      Boolean(faceSettings?.enabled) &&
      platformProtected &&
      engineReady &&
      cameraActive &&
      (mode === 'face_only' || (mode === 'qr_plus_face' && Boolean(pendingQrTarget)));

    if (!shouldRun) {
      stopLoop();
      return;
    }

    if (!workCanvasRef.current) {
      workCanvasRef.current = document.createElement('canvas');
    }
    let active = true;

    const tick = async () => {
      if (!active) return;
      const cur = latestRef.current;
      if (
        !cur.cameraActive ||
        !cur.faceSettings?.enabled ||
        cur.pendingReview ||
        busyRef.current ||
        !videoRef.current ||
        !workCanvasRef.current
      ) {
        if (active) timerRef.current = window.setTimeout(tick, 420);
        return;
      }

      if (cur.mode === 'qr_plus_face' && !cur.pendingQrTarget) {
        if (active) timerRef.current = window.setTimeout(tick, 420);
        return;
      }

      busyRef.current = true;
      try {
        const frame = extractVideoFrameRgba(videoRef.current, workCanvasRef.current, 640);
        if (frame) {
          const inferRes = await inferFaceFrame(frame.rgba, frame.width, frame.height, true, 0.65);
          const qual = assessFaceFrameQuality(frame.rgba, frame.width, frame.height, inferRes.faces);
          const primaryFace = inferRes.faces[0] || null;

          if (!qual.passed || !primaryFace || !inferRes.embedding) {
            if (qual.reasons.includes('multiple_faces_detected')) {
              setStatusText(
                isBn
                  ? 'একাধিক মুখ শনাক্ত হয়েছে — একসময়ে একজন দাঁড়ান'
                  : 'Multiple faces detected — one person at a time'
              );
              padWindowRef.current = [];
            } else if (qual.reasons.includes('no_face_detected')) {
              setStatusText(
                isBn ? 'ক্যামেরার দিকে সোজা তাকান...' : 'Look directly at the camera...'
              );
            } else {
              setStatusText(
                isBn
                  ? `ফ্রেম মান উন্নত করুন (${qual.reasons.join(', ')})`
                  : `Improve framing/lighting (${qual.reasons.join(', ')})`
              );
            }
          } else {
            padWindowRef.current.push({
              face: primaryFace,
              brightness: qual.brightness,
              sharpness: qual.sharpness,
              chrominanceVar: qual.chrominanceVar,
              glareRatio: qual.glareRatio,
              frameChecksum: qual.frameChecksum,
              timestampMs: Date.now(),
            });
            if (padWindowRef.current.length > 4) {
              padWindowRef.current.shift();
            }

            if (padWindowRef.current.length < 3) {
              setStatusText(
                isBn
                  ? `লাইভনেস যাচাই চলছে (${padWindowRef.current.length}/3)...`
                  : `Checking liveness (${padWindowRef.current.length}/3)...`
              );
            } else {
              const pad = assessMultiFramePad(padWindowRef.current);
              if (!pad.passed || pad.livenessScore < cur.faceSettings.minLivenessScore) {
                setStatusText(
                  isBn
                    ? 'লাইভনেস যাচাই ব্যর্থ (ছবি/ভিডিও অনুমোদিত নয়)'
                    : 'Liveness check failed (photo/screen replay blocked)'
                );
                padWindowRef.current = padWindowRef.current.slice(-1);
              } else if (cur.mode === 'qr_plus_face' && cur.pendingQrTarget) {
                const targetTpl = cur.templates.find(
                  (t) =>
                    t.personType === cur.pendingQrTarget!.personType &&
                    t.personId === cur.pendingQrTarget!.personId
                );
                if (!targetTpl) {
                  setErrorText(
                    isBn
                      ? 'এই ব্যক্তির সক্রিয় ফেস টেমপ্লেট নেই। প্রথমে ফেস এনরোল করুন।'
                      : 'No active face template enrolled for this person.'
                  );
                } else {
                  const res = verifyFace1To1(inferRes.embedding, targetTpl, cur.faceSettings);
                  if (res.decision === 'matched') {
                    padWindowRef.current = [];
                    setErrorText('');
                    setStatusText(
                      isBn
                        ? `যাচাই সফল (${Math.round(res.score * 100)}%)`
                        : `Verified (${Math.round(res.score * 100)}%)`
                    );
                    await cur.onFaceVerified({
                      identificationMethod: 'face_1to1',
                      personType: targetTpl.personType,
                      personId: targetTpl.personId,
                      templateVersion: targetTpl.templateVersion,
                      matchScore: res.score,
                      livenessScore: pad.livenessScore,
                      humanReviewed: false,
                      qrPayload: cur.pendingQrTarget.qrPayload,
                    });
                    cur.onClearQrTarget?.();
                  } else if (res.decision === 'human_review') {
                    padWindowRef.current = [];
                    setPendingReview({
                      identificationMethod: 'face_1to1',
                      personType: targetTpl.personType,
                      personId: targetTpl.personId,
                      displayName: cur.pendingQrTarget.displayName,
                      templateVersion: targetTpl.templateVersion,
                      matchScore: res.score,
                      livenessScore: pad.livenessScore,
                      qrPayload: cur.pendingQrTarget.qrPayload,
                    });
                  } else {
                    setStatusText(
                      isBn
                        ? 'মুখ মেলেনি — আবার চেষ্টা করুন'
                        : 'Face did not match QR card holder'
                    );
                  }
                }
              } else if (cur.mode === 'face_only' && cur.faceSettings.faceOnly1NEnabled) {
                const res = identifyFace1ToN(inferRes.embedding, cur.templates, cur.faceSettings);
                if (res.decision === 'matched' && res.personType && res.personId && res.templateVersion) {
                  const personKey = `${res.personType}:${res.personId}`;
                  const lastAt = cooldownMapRef.current.get(personKey) || 0;
                  if (Date.now() - lastAt < FACE_HOLD_COOLDOWN_MS) {
                    setStatusText(
                      isBn
                        ? 'সম্প্রতি গৃহীত হয়েছে (ডুপ্লিকেট প্রতিরোধ)'
                        : 'Already captured moments ago (duplicate hold guard)'
                    );
                  } else {
                    cooldownMapRef.current.set(personKey, Date.now());
                    padWindowRef.current = [];
                    setErrorText('');
                    await cur.onFaceVerified({
                      identificationMethod: 'face_1toN',
                      personType: res.personType,
                      personId: res.personId,
                      templateVersion: res.templateVersion,
                      matchScore: res.score,
                      livenessScore: pad.livenessScore,
                      humanReviewed: false,
                    });
                  }
                } else if (res.decision === 'human_review' && res.personType && res.personId && res.templateVersion) {
                  padWindowRef.current = [];
                  setPendingReview({
                    identificationMethod: 'face_1toN',
                    personType: res.personType,
                    personId: res.personId,
                    displayName: cur.resolveDisplayName(res.personType, res.personId),
                    templateVersion: res.templateVersion,
                    matchScore: res.score,
                    livenessScore: pad.livenessScore,
                  });
                } else if (res.decision === 'ambiguous') {
                  setStatusText(
                    isBn
                      ? 'অস্পষ্ট ম্যাচ প্রত্যাখ্যাত — QR কার্ড ব্যবহার করুন'
                      : 'Ambiguous match rejected — please scan QR card'
                  );
                } else {
                  setStatusText(
                    isBn ? 'অপরিচিত মুখ — হাজিরা গৃহীত হয়নি' : 'Unknown face — not accepted'
                  );
                }
              }
            }
          }
        }
      } catch (err: any) {
        setErrorText(err?.message || 'Face verification error');
      } finally {
        busyRef.current = false;
      }

      if (active) {
        timerRef.current = window.setTimeout(tick, 420);
      }
    };

    timerRef.current = window.setTimeout(tick, 380);
    return () => {
      active = false;
      stopLoop();
    };
  }, [faceSettings?.enabled, platformProtected, engineReady, cameraActive, mode, pendingQrTarget, stopLoop, isBn, videoRef]);

  if (!faceSettings?.enabled) {
    return null;
  }

  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50/90 p-3 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800">
          <UserCheck className="h-4 w-4 text-emerald-600" />
          <span>{isBn ? 'শনাক্তকরণ মোড' : 'Identification Mode'}</span>
        </div>

        <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5 text-[11px]">
          <button
            type="button"
            onClick={() => onModeChange('qr_only')}
            className={`rounded-md px-2.5 py-1 font-semibold transition ${
              mode === 'qr_only' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {isBn ? 'শুধু QR' : 'QR Only'}
          </button>
          <button
            type="button"
            disabled={!platformProtected}
            onClick={() => onModeChange('qr_plus_face')}
            className={`rounded-md px-2.5 py-1 font-semibold transition disabled:opacity-40 ${
              mode === 'qr_plus_face' ? 'bg-emerald-600 text-white' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {isBn ? 'QR + ফেস (1:1)' : 'QR + Face (1:1)'}
          </button>
          <button
            type="button"
            disabled={!platformProtected || !faceSettings.faceOnly1NEnabled}
            onClick={() => onModeChange('face_only')}
            title={
              faceSettings.faceOnly1NEnabled
                ? ''
                : isBn
                  ? 'অ্যাডমিন পাইলট যাচাইয়ের পর চালু করতে হবে'
                  : 'Disabled until enabled by admin after pilot validation'
            }
            className={`rounded-md px-2.5 py-1 font-semibold transition disabled:opacity-40 ${
              mode === 'face_only' ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {isBn ? 'শুধু ফেস (1:N)' : 'Face Only (1:N)'}
          </button>
        </div>
      </div>

      {!platformProtected && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-2 text-[11px] text-amber-900 flex items-center gap-1.5">
          <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-amber-600" />
          <span>
            {isBn
              ? 'এই অনিরাপদ সংযোগে এনক্রিপশন উপলব্ধ না থাকায় অফলাইন ফেস মোড বন্ধ রাখা হয়েছে। QR মোড ব্যবহার করুন।'
              : 'Offline Face Mode is disabled because WebCrypto is unavailable. Use QR mode.'}
          </span>
        </div>
      )}

      {mode !== 'qr_only' && platformProtected && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600">
            <span className="inline-flex items-center gap-1">
              {engineLoading ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-600" />
              ) : engineReady ? (
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
              ) : (
                <Camera className="h-3.5 w-3.5 text-slate-400" />
              )}
              {engineLoading
                ? isBn
                  ? 'স্থানীয় ফেস মডেল লোড হচ্ছে...'
                  : 'Loading local ONNX face models...'
                : isBn
                  ? `সক্রিয় টেমপ্লেট: ${templates.length}টি`
                  : `Active templates: ${templates.length}`}
            </span>
            {statusText && <span className="font-medium text-slate-800">{statusText}</span>}
          </div>

          {mode === 'qr_plus_face' && (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-xs text-emerald-900 flex items-center justify-between gap-2">
              {pendingQrTarget ? (
                <>
                  <span>
                    {isBn
                      ? `QR স্ক্যান হয়েছে: ${pendingQrTarget.displayName} — এখন ক্যামেরার দিকে তাকান...`
                      : `QR scanned: ${pendingQrTarget.displayName} — look at camera to verify face...`}
                  </span>
                  {onClearQrTarget && (
                    <button
                      type="button"
                      onClick={onClearQrTarget}
                      className="text-[11px] font-semibold text-emerald-800 underline"
                    >
                      {isBn ? 'বাতিল' : 'Cancel'}
                    </button>
                  )}
                </>
              ) : (
                <span>
                  {isBn
                    ? 'প্রথমে আইডি কার্ডের QR কোড স্ক্যান করুন, তারপর স্বয়ংক্রিয়ভাবে ফেস যাচাই হবে।'
                    : 'Scan an ID card QR code first; face verification starts automatically.'}
                </span>
              )}
            </div>
          )}

          {pendingReview && (
            <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950 space-y-2">
              <div className="flex items-start gap-2">
                <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
                <div>
                  <div className="font-bold">
                    {isBn ? 'অপারেটরের যাচাই প্রয়োজন' : 'Operator Review Required'}
                  </div>
                  <div className="text-[11px] text-amber-900">
                    {pendingReview.displayName} • {isBn ? 'ম্যাচ' : 'Match'}:{' '}
                    {isBn
                      ? toBengaliNumber(Math.round(pendingReview.matchScore * 100))
                      : Math.round(pendingReview.matchScore * 100)}
                    % • {isBn ? 'লাইভনেস' : 'Liveness'}:{' '}
                    {isBn
                      ? toBengaliNumber(Math.round(pendingReview.livenessScore * 100))
                      : Math.round(pendingReview.livenessScore * 100)}
                    %
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={async () => {
                    const rev = pendingReview;
                    setPendingReview(null);
                    await onFaceVerified({
                      identificationMethod: rev.identificationMethod,
                      personType: rev.personType,
                      personId: rev.personId,
                      templateVersion: rev.templateVersion,
                      matchScore: rev.matchScore,
                      livenessScore: rev.livenessScore,
                      humanReviewed: true,
                      qrPayload: rev.qrPayload,
                    });
                    onClearQrTarget?.();
                  }}
                  className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  {isBn ? 'নিশ্চিত করুন' : 'Confirm'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPendingReview(null);
                    onClearQrTarget?.();
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-rose-300 bg-white px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-50"
                >
                  <XCircle className="h-3.5 w-3.5" />
                  {isBn ? 'প্রত্যাখ্যান' : 'Reject'}
                </button>
              </div>
            </div>
          )}

          {errorText && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-2 text-[11px] text-rose-800 flex items-center justify-between gap-2">
              <span>{errorText}</span>
              <button
                type="button"
                onClick={async () => {
                  setErrorText('');
                  setEngineReady(false);
                  await resetFaceEngine();
                  setEngineLoading(true);
                  try {
                    const offlineCheck =
                      typeof navigator !== 'undefined' && !navigator.onLine
                        ? await checkOfflineFaceAssetsReady()
                        : { ready: true, missing: [] };
                    if (!offlineCheck.ready) {
                      throw new Error(
                        isBn
                          ? 'অফলাইন ফেস মডেল এখনো ক্যাশ হয়নি। অনলাইনে এসে একবার সিঙ্ক করুন।'
                          : 'Offline face models are not cached yet. Connect once to provision offline assets.'
                      );
                    }
                    const st = await initializeFaceEngine();
                    setEngineReady(st.initialized);
                  } catch (err: any) {
                    setErrorText(err?.message || (isBn ? 'ফেস মডেল লোড ব্যর্থ হয়েছে।' : 'Failed to load face models.'));
                  } finally {
                    setEngineLoading(false);
                  }
                }}
                className="shrink-0 rounded-md border border-rose-300 bg-white px-2 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-100"
              >
                {isBn ? 'পুনরায় চেষ্টা' : 'Retry'}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
