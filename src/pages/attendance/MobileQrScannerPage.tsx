import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import {
  AlertTriangle,
  Camera,
  CameraOff,
  CheckCircle2,
  CloudOff,
  Flashlight,
  Image as ImageIcon,
  Keyboard,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  SwitchCamera,
  UserCheck,
  Volume2,
  VolumeX,
  Wifi,
  WifiOff,
  XCircle,
} from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import { useAuthStore } from '../../store/useAuthStore';
import type {
  AttendancePersonType,
  AttendanceScopeMode,
  MobileQueuedScan,
  MobileScanAck,
  MobileVerifiedIdentity,
} from '../../types';
import {
  decodeQrFromImageFile,
  decodeQrFromVideoFrame,
  disconnectConnectedMobileSession,
  enqueueMobileScan,
  generateMobileEventId,
  loadMobilePendingQueue,
  loadStoredConnectedSession,
  pollMobilePairingStatus,
  requestMobilePairing,
  saveStoredConnectedSession,
  sendMobileHeartbeatStatus,
  submitConnectedMobileScan,
  submitStandaloneMobileScan,
  syncConnectedMobileQueue,
  validateHostOrigin,
  type StoredConnectedScannerSession,
} from '../../services/attendance/mobileScannerService';
import { toBengaliNumber } from '../../utils/bengaliUtils';

interface HistoryEntry {
  id: string;
  time: string;
  status: 'ok' | 'duplicate' | 'queued' | 'error';
  message: string;
  identity?: MobileVerifiedIdentity;
}

function playScannerTone(type: 'ok' | 'duplicate' | 'error') {
  try {
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = type === 'ok' ? 920 : type === 'duplicate' ? 560 : 280;
    gain.gain.value = 0.09;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + (type === 'ok' ? 0.11 : type === 'duplicate' ? 0.16 : 0.28));
  } catch {
    // ignore audio restrictions
  }
}

function triggerVibration(type: 'ok' | 'duplicate' | 'error') {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(type === 'ok' ? 75 : type === 'duplicate' ? [50, 40, 50] : [120, 60, 120]);
    }
  } catch {}
}

export const MobileQrScannerPage: React.FC = () => {
  const location = useLocation();
  const { language, institution, students, staff, academicClasses, academicSections } = useAppStore();
  const { isAuthenticated, currentUser } = useAuthStore();
  const [localLang, setLocalLang] = useState<'bn' | 'en'>(() => (language === 'en' ? 'en' : 'bn'));
  const isBn = localLang !== 'en';

  const routerParams = new URLSearchParams(location.search);
  const windowParams =
    typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : new URLSearchParams();
  const pairTokenParam = routerParams.get('pair') || windowParams.get('pair') || '';
  const rawHostParam = routerParams.get('host') || windowParams.get('host') || '';
  const hostUrlParam =
    validateHostOrigin(rawHostParam) ||
    (pairTokenParam && typeof window !== 'undefined' ? validateHostOrigin(window.location.origin) || '' : '');

  const [connectedSession, setConnectedSession] = useState<StoredConnectedScannerSession | null>(() =>
    loadStoredConnectedSession()
  );
  const [pairingState, setPairingState] = useState<'idle' | 'requesting' | 'pending_approval' | 'approved' | 'error'>(
    pairTokenParam && hostUrlParam ? 'requesting' : 'idle'
  );
  const [pairingError, setPairingError] = useState<string | null>(null);
  const [hostReachable, setHostReachable] = useState(true);
  const [photoDecoding, setPhotoDecoding] = useState(false);
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const [deviceName] = useState(() => {
    const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
    if (/iPhone|iPad/i.test(ua)) return 'iOS Scanner';
    if (/Android/i.test(ua)) return 'Android Scanner';
    return 'Mobile QR Scanner';
  });

  const [personFilter, setPersonFilter] = useState<'auto' | AttendancePersonType>('auto');
  const [scanMode, setScanMode] = useState<'auto' | 'in' | 'out'>('auto');
  const [attendanceScope, setAttendanceScope] = useState<AttendanceScopeMode>('gate');
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [torchOn, setTorchOn] = useState(false);
  const [torchSupported, setTorchSupported] = useState(false);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [manualInput, setManualInput] = useState('');
  const [isOnline, setIsOnline] = useState(() => (typeof navigator !== 'undefined' ? navigator.onLine : true));
  const [pendingQueue, setPendingQueue] = useState<MobileQueuedScan[]>(() => loadMobilePendingQueue());
  const [syncingQueue, setSyncingQueue] = useState(false);
  const [lastResult, setLastResult] = useState<HistoryEntry | null>(null);
  const [history, setHistory] = useState<HistoryEntry[]>([]);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastFrameScanRef = useRef<{ payload: string; at: number }>({ payload: '', at: 0 });
  const busyScanRef = useRef(false);

  const isConnectedMode = Boolean(connectedSession);
  const isSecure = typeof window === 'undefined' ? true : window.isSecureContext;

  const reasonToText = useCallback(
    (reason?: string) => {
      const map: Record<string, { bn: string; en: string }> = {
        invalid_format: { bn: 'অবৈধ QR ফরম্যাট', en: 'Invalid QR format' },
        wrong_institution: { bn: 'ভিন্ন প্রতিষ্ঠানের আইডি কার্ড', en: 'Card belongs to another institution' },
        revoked: { bn: 'এই কার্ডটি বাতিল (Revoked) করা হয়েছে', en: 'This ID card has been revoked' },
        inactive_person: { bn: 'নিষ্ক্রিয়/বদলি শিক্ষার্থী বা স্টাফ', en: 'Inactive or withdrawn person' },
        wrong_person_type: { bn: 'নির্বাচিত ধরন (শিক্ষার্থী/স্টাফ) মেলেনি', en: 'Person type does not match selected filter' },
        class_not_permitted: { bn: 'এই শ্রেণির হাজিরার অনুমতি নেই', en: 'Class not permitted for this scanner' },
        ambiguous: { bn: 'একাধিক মিল পাওয়া গেছে — ভার্সনড কার্ড ব্যবহার করুন', en: 'Ambiguous ID — use versioned QR card' },
        unauthorized_session: { bn: 'স্ক্যানার সেশন বাতিল বা মেয়াদোত্তীর্ণ হয়েছে', en: 'Scanner session revoked or expired' },
        not_found: { bn: 'কোনো শিক্ষার্থী বা স্টাফ পাওয়া যায়নি', en: 'No matching student or staff found' },
      };
      return map[reason || 'not_found']?.[isBn ? 'bn' : 'en'] || (isBn ? 'স্ক্যান গ্রহণ করা যায়নি' : 'Scan rejected');
    },
    [isBn]
  );

  // Online/offline listeners + auto-sync pending queue on reconnect
  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      if (connectedSession && loadMobilePendingQueue().length > 0) {
        syncConnectedMobileQueue(connectedSession)
          .then(() => setPendingQueue(loadMobilePendingQueue()))
          .catch(() => {});
      }
    };
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [connectedSession]);

  // Periodic revocation-aware heartbeat & pending queue reconciliation in connected mode
  useEffect(() => {
    if (!connectedSession) return;
    let active = true;
    const runBeat = async () => {
      const res = await sendMobileHeartbeatStatus(connectedSession, loadMobilePendingQueue().length);
      if (!active) return;
      if (res.unauthorized) {
        saveStoredConnectedSession(null);
        setConnectedSession(null);
        setPairingState('error');
        setPairingError(
          isBn
            ? 'ডেস্কটপ হোস্ট থেকে এই স্ক্যানার সেশন বিচ্ছিন্ন বা বাতিল করা হয়েছে। নতুন পেয়ারিং QR স্ক্যান করুন।'
            : 'This scanner session was revoked or expired by the desktop host. Scan a new pairing QR.'
        );
        return;
      }
      setHostReachable(res.ok);
      if (res.ok && loadMobilePendingQueue().length > 0) {
        syncConnectedMobileQueue(connectedSession)
          .then(() => {
            if (active) setPendingQueue(loadMobilePendingQueue());
          })
          .catch(() => {});
      }
    };
    const timer = window.setInterval(() => {
      void runBeat();
    }, 12000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [connectedSession, isBn]);

  // Handle incoming pairing link (?pair=...&host=...)
  useEffect(() => {
    if (!pairTokenParam || !hostUrlParam) return;
    let cancelled = false;
    let pollTimer: number | null = null;

    const beginPairing = async () => {
      setPairingState('requesting');
      setPairingError(null);
      try {
        const res = await requestMobilePairing({
          hostUrl: hostUrlParam,
          pairingToken: pairTokenParam,
          deviceName,
        });
        if (cancelled) return;
        if (!res.ok || !res.scannerId || !res.pollSecret) {
          setPairingState('error');
          setPairingError(res.error || (isBn ? 'পেয়ারিং টোকেন অবৈধ বা মেয়াদোত্তীর্ণ' : 'Pairing token invalid or expired'));
          return;
        }
        setPairingState('pending_approval');

        const poll = async () => {
          if (cancelled) return;
          try {
            const st = await pollMobilePairingStatus({
              hostUrl: hostUrlParam,
              scannerId: res.scannerId!,
              pollSecret: res.pollSecret!,
            });
            if (cancelled) return;
            if (st.status === 'approved' && st.sessionToken) {
              const newSession: StoredConnectedScannerSession = {
                hostUrl: hostUrlParam,
                scannerId: res.scannerId!,
                sessionId: st.sessionId || res.sessionId || '',
                sessionToken: st.sessionToken,
                institutionName: st.institutionName || 'Biddalok',
                allowedPersonTypes: st.allowedPersonTypes || ['student', 'staff'],
                allowedScopes: st.allowedScopes || ['gate', 'class', 'staff_inout'],
                allowedClassIds: st.allowedClassIds,
                expiresAt: st.expiresAt || new Date(Date.now() + 12 * 3600_000).toISOString(),
              };
              saveStoredConnectedSession(newSession);
              setConnectedSession(newSession);
              setPairingState('approved');
              return;
            }
            if (st.status === 'revoked' || st.status === 'disconnected') {
              setPairingState('error');
              setPairingError(isBn ? 'হোস্ট এই স্ক্যানার অনুরোধ বাতিল করেছে।' : 'Host rejected or revoked this scanner.');
              return;
            }
          } catch {
            // keep polling briefly
          }
          pollTimer = window.setTimeout(poll, 2000);
        };
        pollTimer = window.setTimeout(poll, 1500);
      } catch (err: any) {
        if (!cancelled) {
          setPairingState('error');
          setPairingError(err?.message || (isBn ? 'হোস্টের সাথে সংযোগ করা যায়নি' : 'Could not reach desktop host'));
        }
      }
    };

    beginPairing();
    return () => {
      cancelled = true;
      if (pollTimer) window.clearTimeout(pollTimer);
    };
  }, [pairTokenParam, hostUrlParam, deviceName, isBn]);

  const handleDecodedPayload = useCallback(
    async (rawPayload: string) => {
      const trimmed = rawPayload.trim();
      if (!trimmed || busyScanRef.current) return;

      const nowMs = Date.now();
      if (lastFrameScanRef.current.payload === trimmed && nowMs - lastFrameScanRef.current.at < 2500) {
        return;
      }
      lastFrameScanRef.current = { payload: trimmed, at: nowMs };
      busyScanRef.current = true;

      const timeLabel = new Date().toLocaleTimeString(isBn ? 'bn-BD' : 'en-US', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
      const eventId = generateMobileEventId(connectedSession?.scannerId || 'standalone');
      const queuedItem: MobileQueuedScan = {
        eventId,
        qrPayload: trimmed,
        scanMode,
        personFilter,
        attendanceScope,
        scannedAt: new Date().toISOString(),
        retryCount: 0,
      };

      const recordFeed = (entry: HistoryEntry) => {
        setLastResult(entry);
        setHistory((prev) => [entry, ...prev.slice(0, 24)]);
      };

      try {
        let ack: MobileScanAck;
        if (connectedSession) {
          try {
            ack = await submitConnectedMobileScan(connectedSession, queuedItem);
          } catch {
            // Network dropped -> persist in durable pending queue for auto-reconciliation
            const nextQueue = enqueueMobileScan(queuedItem);
            setPendingQueue(nextQueue);
            if (soundEnabled) playScannerTone('duplicate');
            triggerVibration('duplicate');
            recordFeed({
              id: eventId,
              time: timeLabel,
              status: 'queued',
              message: isBn
                ? 'সংযোগ বিচ্ছিন্ন — অফলাইন কিউতে সংরক্ষিত হয়েছে (পুনঃসংযোগে সিঙ্ক হবে)'
                : 'Offline — saved to pending queue (auto-sync on reconnect)',
            });
            return;
          }
        } else {
          if (!isAuthenticated) {
            if (soundEnabled) playScannerTone('error');
            triggerVibration('error');
            recordFeed({
              id: eventId,
              time: timeLabel,
              status: 'error',
              message: isBn
                ? 'স্ট্যান্ডঅ্যালোন স্ক্যানের জন্য লগইন অথবা ডেস্কটপ পেয়ারিং প্রয়োজন।'
                : 'Login or pair with a Desktop Host to submit attendance.',
            });
            return;
          }
          ack = await submitStandaloneMobileScan({
            eventId,
            qrPayload: trimmed,
            scanMode,
            personFilter,
            attendanceScope,
            institution,
            students,
            staff,
            classes: academicClasses,
            sections: academicSections,
            operatorId: currentUser?.id,
          });
        }

        if (!ack.ok || !ack.committed) {
          if (ack.reason === 'unauthorized_session' && connectedSession) {
            saveStoredConnectedSession(null);
            setConnectedSession(null);
          }
          if (soundEnabled) playScannerTone('error');
          triggerVibration('error');
          recordFeed({
            id: eventId,
            time: timeLabel,
            status: 'error',
            message: reasonToText(ack.reason),
          });
          return;
        }

        if (ack.duplicate) {
          if (soundEnabled) playScannerTone('duplicate');
          triggerVibration('duplicate');
          recordFeed({
            id: eventId,
            time: timeLabel,
            status: 'duplicate',
            identity: ack.identity,
            message: isBn ? 'ডুপ্লিকেট স্ক্যান (ইতিমধ্যে নথিভুক্ত)' : 'Duplicate scan (already recorded)',
          });
          return;
        }

        if (soundEnabled) playScannerTone('ok');
        triggerVibration('ok');
        recordFeed({
          id: eventId,
          time: timeLabel,
          status: 'ok',
          identity: ack.identity,
          message: isBn ? 'হাজিরা সফলভাবে সংরক্ষিত হয়েছে' : 'Attendance committed successfully',
        });
      } finally {
        busyScanRef.current = false;
      }
    },
    [
      isBn,
      connectedSession,
      scanMode,
      personFilter,
      attendanceScope,
      soundEnabled,
      isAuthenticated,
      institution,
      students,
      staff,
      academicClasses,
      academicSections,
      currentUser?.id,
      reasonToText,
    ]
  );

  const stopCamera = useCallback(() => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setTorchOn(false);
    setTorchSupported(false);
    setCameraActive(false);
  }, []);

  const startCamera = useCallback(
    async (preferredFacing: 'environment' | 'user' = facingMode) => {
      stopCamera();
      setCameraError(null);
      if (!isSecure) {
        setCameraError(
          isBn
            ? 'ব্রাউজার নিরাপত্তার কারণে ক্যামেরা চালু করতে HTTPS (Secure Context) প্রয়োজন। নিচের ম্যানুয়াল/USB QR ইনপুট ব্যবহার করুন অথবা HTTPS-এ খুলুন।'
            : 'Browser security requires HTTPS (Secure Context) for camera access. Open via HTTPS or use manual/USB QR input below.'
        );
        return;
      }
      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        setCameraError(
          isBn
            ? 'এই ডিভাইসে ক্যামেরা অ্যাক্সেস পাওয়া যায়নি।'
            : 'Camera access is not available on this device.'
        );
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: preferredFacing } },
          audio: false,
        });
        streamRef.current = stream;
        const videoTrack = stream.getVideoTracks()[0];
        const caps = videoTrack && typeof videoTrack.getCapabilities === 'function' ? (videoTrack.getCapabilities() as any) : null;
        setTorchSupported(Boolean(caps?.torch));

        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
        }
        setCameraActive(true);

        const BarcodeDetectorCtor = (window as any).BarcodeDetector;
        const nativeDetector = BarcodeDetectorCtor ? new BarcodeDetectorCtor({ formats: ['qr_code'] }) : null;

        let lastTick = 0;
        const loop = async (ts: number) => {
          if (!streamRef.current || !videoRef.current || !canvasRef.current) return;
          if (ts - lastTick >= 180) {
            lastTick = ts;
            const decoded = await decodeQrFromVideoFrame(videoRef.current, canvasRef.current, nativeDetector);
            if (decoded) {
              await handleDecodedPayload(decoded);
            }
          }
          rafRef.current = requestAnimationFrame(loop);
        };
        rafRef.current = requestAnimationFrame(loop);
      } catch (err: any) {
        stopCamera();
        setCameraError(err?.message || (isBn ? 'ক্যামেরা চালু করা যায়নি' : 'Failed to start camera'));
      }
    },
    [facingMode, isSecure, isBn, stopCamera, handleDecodedPayload]
  );

  useEffect(() => () => stopCamera(), [stopCamera]);

  const toggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track || !torchSupported) return;
    try {
      const next = !torchOn;
      await track.applyConstraints({ advanced: [{ torch: next } as any] });
      setTorchOn(next);
    } catch {}
  };

  const handleSwitchCamera = () => {
    const next = facingMode === 'environment' ? 'user' : 'environment';
    setFacingMode(next);
    if (cameraActive) {
      startCamera(next);
    }
  };

  const handleManualSync = async () => {
    if (!connectedSession || syncingQueue) return;
    setSyncingQueue(true);
    try {
      await syncConnectedMobileQueue(connectedSession);
      setPendingQueue(loadMobilePendingQueue());
    } finally {
      setSyncingQueue(false);
    }
  };

  const handleDisconnectHost = async () => {
    stopCamera();
    if (connectedSession) {
      await disconnectConnectedMobileSession(connectedSession);
    } else {
      saveStoredConnectedSession(null);
    }
    setConnectedSession(null);
    setPairingState('idle');
  };

  const handlePhotoFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setPhotoDecoding(true);
    setCameraError(null);
    try {
      const decoded = await decodeQrFromImageFile(file);
      if (!decoded) {
        if (soundEnabled) playScannerTone('error');
        triggerVibration('error');
        setCameraError(
          isBn
            ? 'ছবিতে কোনো QR কোড শনাক্ত করা যায়নি। পরিষ্কার আলোতে কার্ডের QR-এর কাছাকাছি ছবি তুলুন।'
            : 'No QR code detected in photo. Hold the camera closer to the ID card QR in good lighting.'
        );
        return;
      }
      await handleDecodedPayload(decoded);
    } catch {
      setCameraError(
        isBn
          ? 'ছবি থেকে QR কোড পড়া যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।'
          : 'Could not decode QR from captured photo. Please try again.'
      );
    } finally {
      setPhotoDecoding(false);
    }
  };

  const activeInstTitle =
    connectedSession?.institutionName ||
    (isBn ? institution?.nameBn || institution?.name : institution?.name || institution?.nameBn) ||
    'বিদ্যালোক';

  const effectiveConnected = isOnline && (!isConnectedMode || hostReachable);

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
      {/* Compact Mobile Header */}
      <header className="px-4 py-3 bg-slate-900 border-b border-slate-800 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-lg bg-emerald-600/20 border border-emerald-500/40 flex items-center justify-center shrink-0">
            <Smartphone className="w-4 h-4 text-emerald-400" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-bold truncate">{activeInstTitle}</div>
            <div className="text-[11px] text-slate-400 flex items-center gap-1.5">
              <span>{isConnectedMode ? (isBn ? 'ডেস্কটপ সংযুক্ত' : 'Desktop Connected') : isBn ? 'স্ট্যান্ডঅ্যালোন' : 'Standalone'}</span>
              <span>•</span>
              {effectiveConnected ? (
                <span className="text-emerald-400 inline-flex items-center gap-0.5"><Wifi className="w-3 h-3" /> {isBn ? 'সংযুক্ত' : 'Connected'}</span>
              ) : (
                <span className="text-amber-400 inline-flex items-center gap-0.5"><WifiOff className="w-3 h-3" /> {isBn ? 'অফলাইন / কিউ মোড' : 'Offline / Queue'}</span>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          {pendingQueue.length > 0 && (
            <button
              type="button"
              onClick={handleManualSync}
              disabled={!connectedSession || syncingQueue}
              className="px-2.5 py-1.5 rounded-lg bg-amber-500/20 border border-amber-500/40 text-amber-200 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
            >
              <CloudOff className="w-3.5 h-3.5" />
              <span>{isBn ? toBengaliNumber(pendingQueue.length) : pendingQueue.length}</span>
              {syncingQueue && <RefreshCw className="w-3 h-3 animate-spin" />}
            </button>
          )}
          <button
            type="button"
            onClick={() => setLocalLang((l) => (l === 'bn' ? 'en' : 'bn'))}
            className="px-2 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-slate-200 text-[11px] font-bold cursor-pointer"
            aria-label="Switch Language"
          >
            {isBn ? 'EN' : 'বাং'}
          </button>
          <button
            type="button"
            onClick={() => setSoundEnabled((v) => !v)}
            className="p-2 rounded-lg bg-slate-800 border border-slate-700 text-slate-200 cursor-pointer"
            aria-label="Toggle Sound"
          >
            {soundEnabled ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
          </button>
          {isConnectedMode && (
            <button
              type="button"
              onClick={handleDisconnectHost}
              className="px-2.5 py-1.5 rounded-lg bg-rose-600/20 border border-rose-500/40 text-rose-200 text-xs font-semibold cursor-pointer"
            >
              {isBn ? 'বিচ্ছিন্ন' : 'Disconnect'}
            </button>
          )}
        </div>
      </header>

      <main className="flex-1 max-w-xl w-full mx-auto p-3.5 space-y-3.5">
        {/* Pairing Status Banner */}
        {pairingState === 'pending_approval' && (
          <div className="rounded-xl bg-amber-500/15 border border-amber-500/40 p-4 text-center space-y-2">
            <ShieldCheck className="w-8 h-8 text-amber-400 mx-auto animate-pulse" />
            <div className="text-sm font-bold text-amber-100">
              {isBn ? 'ডেস্কটপ হোস্টের অনুমোদনের অপেক্ষায়...' : 'Waiting for Desktop Host Approval...'}
            </div>
            <p className="text-xs text-amber-200/80">
              {isBn
                ? 'কম্পিউটারের Attendance Studio স্ক্রিনে গিয়ে এই মোবাইল স্ক্যানারটি অনুমোদন করুন।'
                : 'Please click Approve on the desktop Attendance Studio screen to activate this scanner.'}
            </p>
          </div>
        )}

        {pairingState === 'error' && pairingError && (
          <div className="rounded-xl bg-rose-500/15 border border-rose-500/40 p-3 text-xs text-rose-200 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
            <div>
              <div className="font-semibold">{pairingError}</div>
              <div className="text-[11px] text-rose-200/80 mt-0.5">
                {isBn
                  ? 'ডেস্কটপ Attendance Studio → QR স্ক্যানার থেকে "নতুন পেয়ারিং QR" তৈরি করে পুনরায় স্ক্যান করুন।'
                  : 'Generate a fresh pairing QR from Desktop Attendance Studio → QR Scanner and scan again.'}
              </div>
            </div>
          </div>
        )}

        {/* Mode & Scope Controls */}
        <div className="grid grid-cols-3 gap-2 text-xs">
          <select
            aria-label="Person Filter"
            value={personFilter}
            onChange={(e) => setPersonFilter(e.target.value as any)}
            className="px-2.5 py-2 rounded-lg bg-slate-900 border border-slate-700 text-slate-100 font-semibold"
          >
            <option value="auto">{isBn ? 'স্বয়ংক্রিয় (সবাই)' : 'Auto (All)'}</option>
            <option value="student">{isBn ? 'শুধু শিক্ষার্থী' : 'Students Only'}</option>
            <option value="staff">{isBn ? 'শুধু শিক্ষক/স্টাফ' : 'Staff Only'}</option>
          </select>

          <select
            aria-label="Attendance Scope"
            value={attendanceScope}
            onChange={(e) => setAttendanceScope(e.target.value as AttendanceScopeMode)}
            className="px-2.5 py-2 rounded-lg bg-slate-900 border border-slate-700 text-slate-100 font-semibold"
          >
            <option value="gate">{isBn ? 'গেট হাজিরা' : 'School Gate'}</option>
            <option value="class">{isBn ? 'শ্রেণিকক্ষ হাজিরা' : 'Class Attendance'}</option>
            <option value="staff_inout">{isBn ? 'স্টাফ IN/OUT' : 'Staff IN/OUT'}</option>
          </select>

          <select
            aria-label="Scan Mode"
            value={scanMode}
            onChange={(e) => setScanMode(e.target.value as any)}
            className="px-2.5 py-2 rounded-lg bg-slate-900 border border-slate-700 text-slate-100 font-semibold"
          >
            <option value="auto">{isBn ? 'Auto IN/OUT' : 'Auto IN/OUT'}</option>
            <option value="in">{isBn ? 'প্রবেশ (IN)' : 'Entry (IN)'}</option>
            <option value="out">{isBn ? 'প্রস্থান (OUT)' : 'Exit (OUT)'}</option>
          </select>
        </div>

        {/* Hidden Native Camera Photo Input (Offline Fallback on HTTP LAN for Android Chrome & iOS Safari) */}
        <input
          ref={photoInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          onChange={handlePhotoFileSelected}
          className="hidden"
        />

        {/* Camera Viewfinder */}
        <div className="relative rounded-2xl overflow-hidden bg-slate-900 border border-slate-800 aspect-[4/3] flex items-center justify-center">
          <video ref={videoRef} playsInline muted className={`w-full h-full object-cover ${cameraActive ? '' : 'hidden'}`} />
          <canvas ref={canvasRef} className="hidden" />

          {!cameraActive && (
            <div className="text-center p-5 space-y-3">
              <Camera className="w-10 h-10 text-slate-500 mx-auto" />
              <div className="text-xs text-slate-300 max-w-sm mx-auto">
                {isSecure
                  ? isBn
                    ? 'লাইভ ক্যামেরা চালু করে আইডি কার্ডের QR স্ক্যান করুন (কোনো ভিডিও রেকর্ড বা আপলোড হয় না)।'
                    : 'Start live camera to scan ID card QR codes (no video is ever recorded or uploaded).'
                  : isBn
                  ? 'লোকাল HTTP সংযোগে মোবাইল ব্রাউজার লাইভ ভিডিও ক্যামেরা বন্ধ রাখে। নিচের "ক্যামেরা ফটো QR স্ক্যান" (ফটো মোড) ব্যবহার করুন অথবা ডেস্কটপে বিশ্বস্ত HTTPS সার্টিফিকেট যুক্ত করুন।'
                  : 'Mobile browsers block continuous live camera over plain LAN HTTP. Use "Camera Photo QR Scan" (photo capture mode) below, or configure a trusted HTTPS certificate on the desktop host.'}
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2">
                {isSecure && (
                  <button
                    type="button"
                    onClick={() => startCamera('environment')}
                    className="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold inline-flex items-center gap-2 cursor-pointer"
                  >
                    <Camera className="w-4 h-4" />
                    <span>{isBn ? 'লাইভ ক্যামেরা চালু করুন' : 'Start Live Camera'}</span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={photoDecoding}
                  onClick={() => photoInputRef.current?.click()}
                  className={`px-4 py-2.5 rounded-xl text-xs font-bold inline-flex items-center gap-2 cursor-pointer disabled:opacity-50 ${
                    isSecure
                      ? 'bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100'
                      : 'bg-indigo-600 hover:bg-indigo-500 text-white'
                  }`}
                >
                  <ImageIcon className="w-4 h-4" />
                  <span>
                    {photoDecoding
                      ? isBn
                        ? 'QR পড়া হচ্ছে...'
                        : 'Decoding QR...'
                      : isBn
                      ? 'ক্যামেরা ফটো QR স্ক্যান (ফটো মোড)'
                      : 'Camera Photo QR Scan (Photo Mode)'}
                  </span>
                </button>
              </div>
            </div>
          )}

          {cameraActive && (
            <>
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <div className="w-52 h-52 rounded-2xl border-2 border-emerald-400/90 shadow-[0_0_0_9999px_rgba(2,6,23,0.45)]" />
              </div>
              <div className="absolute bottom-3 inset-x-3 flex items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={handleSwitchCamera}
                  className="px-3 py-2 rounded-xl bg-slate-900/85 border border-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <SwitchCamera className="w-4 h-4" />
                  <span>{isBn ? 'ক্যামেরা বদলান' : 'Switch'}</span>
                </button>
                {torchSupported && (
                  <button
                    type="button"
                    onClick={toggleTorch}
                    className={`px-3 py-2 rounded-xl border text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer ${
                      torchOn
                        ? 'bg-amber-500 text-slate-950 border-amber-400'
                        : 'bg-slate-900/85 text-slate-100 border-slate-700'
                    }`}
                  >
                    <Flashlight className="w-4 h-4" />
                    <span>{isBn ? 'টর্চ' : 'Torch'}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={stopCamera}
                  className="px-3 py-2 rounded-xl bg-rose-600/90 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <CameraOff className="w-4 h-4" />
                  <span>{isBn ? 'বন্ধ' : 'Stop'}</span>
                </button>
              </div>
            </>
          )}
        </div>

        {cameraError && (
          <div className="rounded-xl bg-amber-500/15 border border-amber-500/40 p-3 text-xs text-amber-200 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
            <span>{cameraError}</span>
          </div>
        )}

        {/* Operator Verification Card (Photo + Name + Roll/Class/Designation) */}
        {lastResult && (
          <div
            className={`rounded-2xl p-3.5 border flex items-center gap-3.5 ${
              lastResult.status === 'ok'
                ? 'bg-emerald-500/15 border-emerald-500/50'
                : lastResult.status === 'duplicate' || lastResult.status === 'queued'
                ? 'bg-amber-500/15 border-amber-500/50'
                : 'bg-rose-500/15 border-rose-500/50'
            }`}
          >
            {lastResult.identity?.photo ? (
              <img
                src={lastResult.identity.photo}
                alt={lastResult.identity.displayName}
                className="w-16 h-16 rounded-xl object-cover border-2 border-white/20 shrink-0"
              />
            ) : (
              <div className="w-14 h-14 rounded-xl bg-slate-800 border border-slate-700 flex items-center justify-center shrink-0">
                {lastResult.status === 'ok' ? (
                  <CheckCircle2 className="w-7 h-7 text-emerald-400" />
                ) : lastResult.status === 'duplicate' || lastResult.status === 'queued' ? (
                  <UserCheck className="w-7 h-7 text-amber-400" />
                ) : (
                  <XCircle className="w-7 h-7 text-rose-400" />
                )}
              </div>
            )}

            <div className="min-w-0 flex-1">
              {lastResult.identity && (
                <>
                  <div className="text-sm font-bold text-white truncate">{lastResult.identity.displayName}</div>
                  <div className="text-xs text-slate-300 truncate">
                    {lastResult.identity.personType === 'student'
                      ? `${isBn ? 'রোল' : 'Roll'}: ${lastResult.identity.code}${lastResult.identity.className ? ` • ${lastResult.identity.className}` : ''}${lastResult.identity.sectionName ? ` (${lastResult.identity.sectionName})` : ''}`
                      : `${lastResult.identity.designation || (isBn ? 'স্টাফ' : 'Staff')} • ${lastResult.identity.code}`}
                  </div>
                </>
              )}
              <div className="text-xs font-semibold mt-1 text-slate-200">{lastResult.message}</div>
              <div className="text-[10px] text-slate-400 mt-0.5">{lastResult.time}</div>
            </div>
          </div>
        )}

        {/* Manual / USB Fallback Input */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!manualInput.trim()) return;
            handleDecodedPayload(manualInput);
            setManualInput('');
          }}
          className="flex gap-2"
        >
          <div className="relative flex-1">
            <Keyboard className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={manualInput}
              onChange={(e) => setManualInput(e.target.value)}
              placeholder={isBn ? 'ম্যানুয়াল বা USB QR পেস্ট/স্ক্যান করুন...' : 'Paste or USB-scan QR payload...'}
              className="w-full pl-9 pr-3 py-2.5 rounded-xl bg-slate-900 border border-slate-700 text-xs text-slate-100 placeholder:text-slate-500"
            />
          </div>
          <button
            type="submit"
            className="px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold cursor-pointer"
          >
            {isBn ? 'জমা দিন' : 'Submit'}
          </button>
        </form>

        {/* Recent Scan History */}
        {history.length > 0 && (
          <div className="rounded-xl bg-slate-900 border border-slate-800 p-3 space-y-2">
            <div className="text-xs font-bold text-slate-300">
              {isBn ? `সাম্প্রতিক স্ক্যান (${toBengaliNumber(history.length)})` : `Recent Scans (${history.length})`}
            </div>
            <div className="divide-y divide-slate-800 max-h-48 overflow-y-auto">
              {history.map((item) => (
                <div key={item.id} className="py-1.5 flex items-center justify-between gap-2 text-xs">
                  <div className="min-w-0">
                    <span className="font-semibold text-slate-100">
                      {item.identity?.displayName || (isBn ? 'অস্বীকৃত' : 'Rejected')}
                    </span>
                    <span className="text-slate-400 ml-1.5 text-[11px]">{item.message}</span>
                  </div>
                  <span className="text-[10px] text-slate-500 shrink-0">{item.time}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </main>
    </div>
  );
};

export default MobileQrScannerPage;
