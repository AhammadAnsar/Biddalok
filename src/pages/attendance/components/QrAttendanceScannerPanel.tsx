import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera,
  CameraOff,
  CheckCircle2,
  Copy,
  ExternalLink,
  Keyboard,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Trash2,
  Volume2,
  VolumeX,
  XCircle,
} from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import type {
  AttendancePersonType,
  FaceRecognitionMode,
  FaceRecognitionSettings,
  Institution,
  MobilePairingOffer,
  MobileScannerSessionRecord,
  StaffMember,
  Student,
} from '../../../types';
import {
  getOrCreateInstitutionQrSecret,
  recordQrAttendanceScan,
  resolvePersonFromQrPayload,
  type ResolvedQrPerson,
} from '../../../services/attendance/qrCredentialService';
import {
  loadDecryptedActiveFaceTemplates,
  loadFaceRecognitionSettings,
  recordLocalFaceAttendance,
} from '../../../services/attendance/faceEnrollmentService';
import type { DecryptedEnrolledTemplate } from '../../../services/attendance/faceMatcher';
import {
  FaceModeScannerPanel,
  type PendingQrFaceTarget,
  type VerifiedFaceAttendanceEvent,
} from '../../../components/attendance/FaceModeScannerPanel';
import {
  approveHostMobileScanner,
  configureHostMobileTls,
  decodeQrFromVideoFrame,
  exportHostRootCa,
  getHostMobileTlsStatus,
  isDesktopMobileHostAvailable,
  listHostMobileScanners,
  provisionHostLocalHttps,
  revokeHostMobileScanner,
  startHostMobilePairing,
  type MobileScannerTlsStatus,
} from '../../../services/attendance/mobileScannerService';
import { toBengaliNumber } from '../../../utils/bengaliUtils';
import { toast } from '../../../utils/toast';

interface QrAttendanceScannerPanelProps {
  isBn: boolean;
  institution?: Institution | null;
  students: Student[];
  staff: StaffMember[];
  canManage: boolean;
  onAttendanceRecorded: () => Promise<void>;
}

interface ScanFeedItem {
  id: string;
  time: string;
  status: 'ok' | 'duplicate' | 'error';
  message: string;
  person?: ResolvedQrPerson;
  source: 'qr_camera' | 'qr_usb' | 'face_local';
}

function playFeedbackBeep(success: boolean) {
  try {
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = success ? 880 : 300;
    gain.gain.value = 0.08;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + (success ? 0.12 : 0.25));
  } catch {
    // Ignore audio context restriction
  }
}

export const QrAttendanceScannerPanel: React.FC<QrAttendanceScannerPanelProps> = ({
  isBn,
  institution,
  students,
  staff,
  canManage,
  onAttendanceRecorded,
}) => {
  const [scanMode, setScanMode] = useState<'auto' | 'in' | 'out'>('auto');
  const [usbInput, setUsbInput] = useState('');
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [processing, setProcessing] = useState(false);
  const [feed, setFeed] = useState<ScanFeedItem[]>([]);
  const [faceSettings, setFaceSettings] = useState<FaceRecognitionSettings | null>(null);
  const [faceMode, setFaceMode] = useState<FaceRecognitionMode>('qr_only');
  const [faceTemplates, setFaceTemplates] = useState<DecryptedEnrolledTemplate[]>([]);
  const [pendingQrFaceTarget, setPendingQrFaceTarget] = useState<PendingQrFaceTarget | null>(null);
  const institutionId = institution?.id || institution?.eiin || 'default_institution';

  useEffect(() => {
    let cancelled = false;
    loadFaceRecognitionSettings()
      .then(async (cfg) => {
        if (cancelled) return;
        setFaceSettings(cfg);
        if (cfg.enabled) {
          const decrypted = await loadDecryptedActiveFaceTemplates(institutionId).catch(() => []);
          if (!cancelled) setFaceTemplates(decrypted);
        } else {
          setFaceTemplates([]);
          setFaceMode('qr_only');
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [institutionId]);

  // Mobile QR Scanner Pairing & Multi-Scanner Host Management
  const [showPairingPanel, setShowPairingPanel] = useState(false);
  const [pairingOffer, setPairingOffer] = useState<MobilePairingOffer | null>(null);
  const [pairingBusy, setPairingBusy] = useState(false);
  const [mobileSessions, setMobileSessions] = useState<MobileScannerSessionRecord[]>([]);
  const [showTlsConfig, setShowTlsConfig] = useState(false);
  const [tlsStatus, setTlsStatus] = useState<MobileScannerTlsStatus | null>(null);
  const [tlsCertPath, setTlsCertPath] = useState('');
  const [tlsKeyPath, setTlsKeyPath] = useState('');
  const [tlsSaving, setTlsSaving] = useState(false);
  const isDesktopHost = isDesktopMobileHostAvailable();

  const inputRef = useRef<HTMLInputElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastScannedRef = useRef<{ payload: string; at: number }>({ payload: '', at: 0 });

  const refreshMobileSessions = useCallback(async () => {
    if (!isDesktopHost || !canManage) return;
    try {
      const [list, tls] = await Promise.all([
        listHostMobileScanners(),
        getHostMobileTlsStatus().catch(() => null),
      ]);
      setMobileSessions(list);
      if (tls) {
        setTlsStatus(tls);
        if (tls.certPath && !tlsCertPath) setTlsCertPath(tls.certPath);
        if (tls.keyPath && !tlsKeyPath) setTlsKeyPath(tls.keyPath);
      }
    } catch {
      // ignore transient poll errors
    }
  }, [isDesktopHost, canManage, tlsCertPath, tlsKeyPath]);

  useEffect(() => {
    if (!showPairingPanel || !isDesktopHost) return;
    void refreshMobileSessions();
    const timer = window.setInterval(() => {
      void refreshMobileSessions();
    }, 3000);
    return () => window.clearInterval(timer);
  }, [showPairingPanel, isDesktopHost, refreshMobileSessions]);

  const handleStartMobilePairing = async () => {
    setShowPairingPanel(true);
    if (!isDesktopHost) return;
    setPairingBusy(true);
    try {
      const offer = await startHostMobilePairing();
      setPairingOffer(offer);
      await refreshMobileSessions();
    } catch (err: any) {
      toast.error(err?.message || (isBn ? 'পেয়ারিং QR তৈরি করা যায়নি' : 'Failed to start mobile scanner pairing'));
    } finally {
      setPairingBusy(false);
    }
  };

  const handleSaveTlsConfig = async (enabled: boolean) => {
    setTlsSaving(true);
    try {
      const res = await configureHostMobileTls({
        enabled,
        certPath: tlsCertPath.trim(),
        keyPath: tlsKeyPath.trim(),
      });
      setTlsStatus(res);
      toast.success(
        enabled
          ? isBn
            ? 'HTTPS সার্টিফিকেট যাচাই ও সংরক্ষণ হয়েছে — নতুন পেয়ারিং QR তৈরি করা হচ্ছে।'
            : 'HTTPS certificate verified & saved — regenerating pairing QR.'
          : isBn
          ? 'HTTPS কনফিগারেশন বন্ধ করা হয়েছে।'
          : 'HTTPS configuration disabled.'
      );
      setShowTlsConfig(false);
      await handleStartMobilePairing();
    } catch (err: any) {
      toast.error(err?.message || (isBn ? 'TLS সার্টিফিকেট যাচাই ব্যর্থ হয়েছে' : 'TLS certificate validation failed'));
    } finally {
      setTlsSaving(false);
    }
  };

  const handleApproveScanner = async (scannerId: string) => {
    try {
      await approveHostMobileScanner(scannerId);
      toast.success(isBn ? 'মোবাইল স্ক্যানার অনুমোদিত হয়েছে' : 'Mobile scanner approved');
      await refreshMobileSessions();
    } catch (err: any) {
      toast.error(err?.message || 'Approval failed');
    }
  };

  const handleRevokeScanner = async (scannerId: string) => {
    try {
      await revokeHostMobileScanner(scannerId);
      toast.success(isBn ? 'মোবাইল স্ক্যানার বিচ্ছিন্ন/বাতিল করা হয়েছে' : 'Mobile scanner disconnected/revoked');
      await refreshMobileSessions();
    } catch (err: any) {
      toast.error(err?.message || 'Revoke failed');
    }
  };

  const processPayload = useCallback(
    async (raw: string, source: 'qr_camera' | 'qr_usb') => {
      const trimmed = raw.trim();
      if (!trimmed || !canManage) return;

      const nowMs = Date.now();
      if (
        source === 'qr_camera' &&
        lastScannedRef.current.payload === trimmed &&
        nowMs - lastScannedRef.current.at < 2500
      ) {
        return;
      }
      lastScannedRef.current = { payload: trimmed, at: nowMs };

      setProcessing(true);
      try {
        // In QR + Face (1:1) mode, resolve the QR person and hand off to live Face Verification
        if (faceMode === 'qr_plus_face' && faceSettings?.enabled) {
          const secret = await getOrCreateInstitutionQrSecret();
          const resolved = resolvePersonFromQrPayload({
            rawPayload: trimmed,
            institution,
            students,
            staff,
            institutionSecret: secret,
          });
          if (resolved.ok === false) {
            if (soundEnabled) playFeedbackBeep(false);
            setFeed((prev) => [
              {
                id: `${nowMs}`,
                time: new Date().toLocaleTimeString(isBn ? 'bn-BD' : 'en-US'),
                status: 'error',
                message: isBn ? `অবৈধ QR কার্ড (${resolved.reason})` : `Invalid QR card (${resolved.reason})`,
                source,
              },
              ...prev.slice(0, 29),
            ]);
            return;
          }
          setPendingQrFaceTarget({
            personType: resolved.person.personType,
            personId: resolved.person.personId,
            displayName: resolved.person.displayName,
            qrPayload: trimmed,
          });
          if (soundEnabled) playFeedbackBeep(true);
          return;
        }

        const res = await recordQrAttendanceScan({
          rawPayload: trimmed,
          source,
          scanMode,
          institution,
          students,
          staff,
        });

        const timeLabel = new Date().toLocaleTimeString(isBn ? 'bn-BD' : 'en-US', {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        });

        if (!res.ok) {
          const reasonMap: Record<string, { bn: string; en: string }> = {
            invalid_format: { bn: 'অবৈধ QR ফরম্যাট', en: 'Invalid QR format' },
            wrong_institution: { bn: 'ভিন্ন প্রতিষ্ঠানের আইডি কার্ড', en: 'ID card belongs to another institution' },
            revoked: { bn: 'এই আইডি কার্ডটি বাতিল (Revoked) করা হয়েছে', en: 'This ID card token has been revoked' },
            inactive_person: { bn: 'নিষ্ক্রিয় বা বদলি শিক্ষার্থী/স্টাফ', en: 'Inactive or withdrawn person' },
            ambiguous: { bn: 'একাধিক মিল পাওয়া গেছে — ভার্সনড কার্ড ব্যবহার করুন', en: 'Ambiguous ID — use versioned QR card' },
            not_found: { bn: 'ডাটাবেজে কোনো শিক্ষার্থী বা স্টাফ পাওয়া যায়নি', en: 'No matching student or staff found' },
          };
          const msg = reasonMap[res.reason || 'not_found']?.[isBn ? 'bn' : 'en'] || 'Scan rejected';
          if (soundEnabled) playFeedbackBeep(false);
          setFeed((prev) => [
            { id: `${nowMs}`, time: timeLabel, status: 'error', message: `${msg} (${trimmed.slice(0, 28)})`, source },
            ...prev.slice(0, 29),
          ]);
          return;
        }

        const isDup = (res.duplicates || 0) > 0 && (res.inserted || 0) === 0;
        if (soundEnabled) playFeedbackBeep(!isDup);
        setFeed((prev) => [
          {
            id: `${nowMs}`,
            time: timeLabel,
            status: isDup ? 'duplicate' : 'ok',
            person: res.person,
            source,
            message: isDup
              ? isBn
                ? 'ডুপ্লিকেট স্ক্যান (ইতিমধ্যে নথিভুক্ত)'
                : 'Duplicate scan (already recorded)'
              : isBn
              ? `হাজিরা সফলভাবে নথিভুক্ত হয়েছে (${scanMode === 'in' ? 'প্রবেশ' : scanMode === 'out' ? 'প্রস্থান' : 'স্বয়ংক্রিয়'})`
              : `Attendance recorded (${scanMode.toUpperCase()})`,
          },
          ...prev.slice(0, 29),
        ]);

        if (!isDup) {
          await onAttendanceRecorded();
        }
      } catch (err: any) {
        if (soundEnabled) playFeedbackBeep(false);
        toast.error(err?.message || (isBn ? 'QR হাজিরা সংরক্ষণ করা যায়নি' : 'Failed to record QR attendance'));
      } finally {
        setProcessing(false);
      }
    },
    [canManage, faceMode, faceSettings?.enabled, scanMode, institution, students, staff, isBn, soundEnabled, onAttendanceRecorded]
  );

  const resolveDisplayName = useCallback(
    (personType: AttendancePersonType, personId: string) => {
      if (personType === 'staff') {
        const stf = staff.find((s) => s.id === personId);
        return stf ? stf.nameBn || stf.name : personId;
      }
      const stu = students.find((s) => s.id === personId);
      return stu ? stu.nameBn || stu.name : personId;
    },
    [staff, students]
  );

  const handleFaceVerified = useCallback(
    async (ev: VerifiedFaceAttendanceEvent) => {
      const timeLabel = new Date().toLocaleTimeString(isBn ? 'bn-BD' : 'en-US', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
      try {
        const res = await recordLocalFaceAttendance({
          personType: ev.personType,
          personId: ev.personId,
          scanMode,
          attendanceScope: ev.personType === 'staff' ? 'staff_inout' : 'gate',
          matchScore: ev.matchScore,
          livenessScore: ev.livenessScore,
          humanReviewed: ev.humanReviewed,
        });
        const isDup = res.duplicates > 0 && res.inserted === 0;
        if (soundEnabled) playFeedbackBeep(!isDup);
        const name = resolveDisplayName(ev.personType, ev.personId);
        setFeed((prev) => [
          {
            id: `${Date.now()}`,
            time: timeLabel,
            status: isDup ? 'duplicate' : 'ok',
            source: 'face_local',
            person: {
              personType: ev.personType,
              personId: ev.personId,
              displayName: name,
              code: ev.personId,
              format: 'legacy_id',
              token: ev.personId,
            },
            message: isDup
              ? isBn
                ? 'ডুপ্লিকেট ফেস হাজিরা (ইতিমধ্যে নথিভুক্ত)'
                : 'Duplicate face scan (already recorded)'
              : isBn
                ? `অন-ডিভাইস ফেস হাজিরা নথিভুক্ত (${Math.round(ev.matchScore * 100)}%)`
                : `On-device face attendance recorded (${Math.round(ev.matchScore * 100)}%)`,
          },
          ...prev.slice(0, 29),
        ]);
        if (!isDup) {
          await onAttendanceRecorded();
        }
      } catch (err: any) {
        if (soundEnabled) playFeedbackBeep(false);
        toast.error(err?.message || (isBn ? 'ফেস হাজিরা সংরক্ষণ করা যায়নি' : 'Failed to record face attendance'));
      }
    },
    [institutionId, isBn, onAttendanceRecorded, resolveDisplayName, scanMode, soundEnabled]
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
    setCameraActive(false);
  }, []);

  const startCamera = useCallback(async () => {
    setCameraError(null);
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setCameraError(
        isBn
          ? 'এই ব্রাউজার বা ডিভাইসে ক্যামেরা অ্যাক্সেস পাওয়া যায়নি। USB QR স্ক্যানার ব্যবহার করুন।'
          : 'Camera access is not available on this device. Use a USB QR scanner instead.'
      );
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      setCameraActive(true);
      const BarcodeDetectorCtor = (window as any).BarcodeDetector;
      const nativeDetector = BarcodeDetectorCtor ? new BarcodeDetectorCtor({ formats: ['qr_code'] }) : null;

      let lastTick = 0;
      const tick = async (ts: number) => {
        if (!streamRef.current || !videoRef.current || !canvasRef.current) return;
        if (ts - lastTick >= 180) {
          lastTick = ts;
          try {
            const decoded = await decodeQrFromVideoFrame(videoRef.current, canvasRef.current, nativeDetector);
            if (decoded) {
              void processPayload(decoded, 'qr_camera');
            }
          } catch {
            // Ignore transient frame decode errors
          }
        }
        rafRef.current = requestAnimationFrame((nextTs) => {
          void tick(nextTs);
        });
      };
      rafRef.current = requestAnimationFrame((nextTs) => {
        void tick(nextTs);
      });
    } catch (err: any) {
      stopCamera();
      setCameraError(
        err?.message ||
          (isBn ? 'ক্যামেরা চালু করা যায়নি। অনুমতি পরীক্ষা করুন।' : 'Could not start camera. Check permissions.')
      );
    }
  }, [isBn, processPayload, stopCamera]);

  useEffect(() => {
    return () => {
      stopCamera();
    };
  }, [stopCamera]);

  const handleUsbSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const val = usbInput.trim();
    if (!val) return;
    setUsbInput('');
    await processPayload(val, 'qr_usb');
    inputRef.current?.focus();
  };

  if (!canManage) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-sm text-slate-500">
        {isBn ? 'QR হাজিরা গ্রহণের অনুমতি আপনার অ্যাকাউন্টে নেই।' : 'You do not have permission to record QR attendance.'}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
          <div className="flex items-center gap-2">
            <QrCode className="w-4 h-4 text-indigo-600" />
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                {isBn ? 'QR কোড হাজিরা স্ক্যানার (USB / ওয়েবক্যাম / মোবাইল)' : 'QR Code Attendance Scanner (USB / Webcam / Mobile)'}
              </h3>
              <p className="text-xs text-slate-500">
                {isBn
                  ? 'বিদ্যালোক আইডি কার্ডের QR স্ক্যান করে সরাসরি হাজিরা গ্রহণ করুন। কোনো ক্যামেরা ভিডিও সংরক্ষণ করা হয় না।'
                  : 'Scan Biddalok ID card QR codes directly into canonical attendance. No camera video is ever recorded.'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <button
              type="button"
              onClick={handleStartMobilePairing}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold cursor-pointer"
            >
              <Smartphone className="w-3.5 h-3.5" />
              <span>{isBn ? 'মোবাইল স্ক্যানার সংযুক্ত করুন' : 'Connect Mobile Scanner'}</span>
            </button>
            <a
              href="#/mobile-scanner"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 font-semibold"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              <span>{isBn ? 'মোবাইল ভিউ' : 'Mobile View'}</span>
            </a>
            <select
              value={scanMode}
              onChange={(e) => setScanMode(e.target.value as 'auto' | 'in' | 'out')}
              className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white font-semibold"
            >
              <option value="auto">{isBn ? 'স্বয়ংক্রিয় (প্রথম প্রবেশ / শেষ প্রস্থান)' : 'Auto (First IN / Last OUT)'}</option>
              <option value="in">{isBn ? 'শুধু প্রবেশ (IN)' : 'Explicit IN'}</option>
              <option value="out">{isBn ? 'শুধু প্রস্থান (OUT)' : 'Explicit OUT'}</option>
            </select>
            <button
              type="button"
              onClick={() => setSoundEnabled((v) => !v)}
              className="p-2 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-700 cursor-pointer"
              title={soundEnabled ? (isBn ? 'শব্দ বন্ধ করুন' : 'Mute beep') : isBn ? 'শব্দ চালু করুন' : 'Enable beep'}
            >
              {soundEnabled ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4 text-slate-400" />}
            </button>
          </div>
        </div>

        {/* Mobile Scanner Pairing & Multi-Scanner Host Management Panel */}
        {showPairingPanel && (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50/40 p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-emerald-700" />
                <h4 className="text-xs font-bold text-emerald-950">
                  {isBn
                    ? 'মোবাইল QR স্ক্যানার পেয়ারিং ও সংযুক্ত ডিভাইস নিয়ন্ত্রণ'
                    : 'Mobile QR Scanner Pairing & Connected Device Control'}
                </h4>
              </div>
              <div className="flex items-center gap-2">
                {isDesktopHost && (
                  <button
                    type="button"
                    disabled={pairingBusy}
                    onClick={handleStartMobilePairing}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-emerald-300 text-emerald-800 text-[11px] font-semibold cursor-pointer"
                  >
                    <RefreshCw className={`w-3 h-3 ${pairingBusy ? 'animate-spin' : ''}`} />
                    <span>{isBn ? 'নতুন QR তৈরি' : 'New Pairing QR'}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowPairingPanel(false)}
                  className="text-[11px] font-semibold text-slate-500 hover:text-slate-800 cursor-pointer"
                >
                  {isBn ? 'লুকান' : 'Hide'}
                </button>
              </div>
            </div>

            {!isDesktopHost ? (
              <div className="text-xs text-slate-700 bg-white border border-slate-200 rounded-lg p-3 space-y-1.5">
                <p className="font-semibold">
                  {isBn
                    ? 'ডেস্কটপ-কানেক্টেড LAN পেয়ারিংয়ের জন্য Biddalok Windows Desktop অ্যাপ প্রয়োজন।'
                    : 'Desktop-connected LAN pairing requires the Biddalok Windows Desktop app.'}
                </p>
                <p className="text-slate-500">
                  {isBn
                    ? 'ওয়েব/PWA মোডে যেকোনো Android বা iOS ফোনে সরাসরি "#/mobile-scanner" খুলে স্ট্যান্ডঅ্যালোন মোবাইল স্ক্যানার হিসেবে ব্যবহার করতে পারবেন (HTTPS-এ ক্যামেরা অটো কাজ করবে)।'
                    : 'In Web/PWA mode, open "#/mobile-scanner" directly on any Android/iOS smartphone for Standalone Mobile Scanner mode (camera requires HTTPS).'}
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                {pairingOffer && (
                  <div className="bg-white border border-emerald-200 rounded-xl p-3.5 flex flex-col items-center text-center space-y-2">
                    <QRCodeSVG value={pairingOffer.scannerUrl} size={156} level="M" includeMargin />
                    <div className="text-[11px] font-bold text-slate-800">
                      {isBn ? 'এককালীন পেয়ারিং QR (৫ মিনিট মেয়াদ)' : 'Single-Use Pairing QR (5 min TTL)'}
                    </div>
                    <div className="text-[10px] text-slate-500 font-mono break-all">
                      {pairingOffer.hostUrl}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard?.writeText(pairingOffer.scannerUrl);
                        toast.success(isBn ? 'স্ক্যানার লিংক কপি হয়েছে' : 'Scanner URL copied');
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-slate-100 hover:bg-slate-200 text-[11px] font-semibold text-slate-700 cursor-pointer"
                    >
                      <Copy className="w-3 h-3" />
                      <span>{isBn ? 'লিংক কপি' : 'Copy Link'}</span>
                    </button>
                    {pairingOffer.isHttps ? (
                      <div className="text-[10px] text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-md px-2 py-1 text-left w-full">
                        {isBn
                          ? 'HTTPS (TLS) সক্রিয় — লাইভ ক্যামেরা ও ফটো QR স্ক্যান সমর্থিত।'
                          : 'HTTPS (TLS) active — continuous live camera & photo QR supported.'}
                        {tlsStatus?.isSelfSigned && (
                          <div className="text-amber-700 mt-0.5">
                            {isBn
                              ? 'সতর্কতা: সেলফ-সাইনড সার্টিফিকেট — ফোনে রুট CA ইনস্টল না থাকলে ব্রাউজার ক্যামেরা ব্লক করতে পারে।'
                              : 'Warning: Self-signed certificate — install your local CA on mobile devices for trusted browser camera access.'}
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="text-[10px] text-amber-800 bg-amber-50 border border-amber-200 rounded-md p-1.5 text-left w-full space-y-1">
                        <p>
                          {isBn
                            ? 'লোকাল HTTP মোড: Android/iOS ফোনে "ক্যামেরা ফটো QR স্ক্যান" ও ম্যানুয়াল ইনপুট সরাসরি কাজ করবে। লাইভ ভিডিও ক্যামেরার জন্য নিচ থেকে বিশ্বস্ত HTTPS সার্টিফিকেট যুক্ত করুন।'
                            : 'Local HTTP mode: "Camera Photo QR Scan" & manual input work offline on Android/iOS. Configure a trusted HTTPS certificate below for continuous live camera.'}
                        </p>
                      </div>
                    )}
                    <button
                      type="button"
                      onClick={() => setShowTlsConfig((v) => !v)}
                      className="text-[11px] font-semibold text-indigo-700 hover:underline cursor-pointer"
                    >
                      {showTlsConfig
                        ? isBn
                          ? 'HTTPS সেটিংস লুকান'
                          : 'Hide HTTPS Settings'
                        : isBn
                        ? 'HTTPS (TLS) সার্টিফিকেট সেটআপ'
                        : 'Configure Trusted HTTPS (TLS)'}
                    </button>
                    {showTlsConfig && (
                      <div className="w-full text-left bg-slate-50 border border-slate-200 rounded-lg p-2.5 space-y-2 text-[11px]">
                        <div className="font-bold text-slate-800">
                          {isBn ? 'এক-ক্লিকে বিশ্বস্ত LAN HTTPS সেটআপ (অটো ক্যামেরা + অফলাইন PWA)' : 'One-Click Trusted LAN HTTPS Setup (Auto Camera + Offline PWA)'}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            disabled={tlsSaving}
                            onClick={async () => {
                              setTlsSaving(true);
                              try {
                                const res = await provisionHostLocalHttps();
                                setTlsStatus(res);
                                if (res.certPath) setTlsCertPath(res.certPath);
                                if (res.keyPath) setTlsKeyPath(res.keyPath);
                                const freshOffer = await startHostMobilePairing();
                                setPairingOffer(freshOffer);
                                toast.success(
                                  isBn
                                    ? 'বিশ্বস্ত লোকাল CA ও LAN HTTPS চালু হয়েছে! এখন ফোনে একবার Root CA ইনস্টল করুন।'
                                    : 'Local Trusted CA & LAN HTTPS enabled! Install the Root CA once on your scanner phone.'
                                );
                              } catch (err: any) {
                                toast.error(err?.message || 'Failed to provision local HTTPS');
                              } finally {
                                setTlsSaving(false);
                              }
                            }}
                            className="px-2.5 py-1.5 rounded bg-emerald-600 hover:bg-emerald-700 text-white font-bold cursor-pointer disabled:opacity-50"
                          >
                            {tlsStatus?.caCertAvailable
                              ? isBn
                                ? 'বর্তমান LAN IP-র জন্য HTTPS নবায়ন করুন'
                                : 'Refresh LAN HTTPS for Current IP'
                              : isBn
                              ? 'বিশ্বস্ত LAN HTTPS তৈরি ও চালু করুন'
                              : 'Generate & Enable Trusted LAN HTTPS'}
                          </button>
                          {tlsStatus?.caCertAvailable && (
                            <button
                              type="button"
                              onClick={async () => {
                                try {
                                  const res = await exportHostRootCa();
                                  if (res.saved) {
                                    toast.success(isBn ? 'Root CA (.crt) সংরক্ষিত হয়েছে।' : `Root CA saved to ${res.filePath}`);
                                  }
                                } catch (err: any) {
                                  toast.error(err?.message || 'Failed to export Root CA');
                                }
                              }}
                              className="px-2.5 py-1.5 rounded border border-indigo-300 bg-indigo-50 hover:bg-indigo-100 text-indigo-800 font-semibold cursor-pointer"
                            >
                              {isBn ? 'Root CA (.crt) সেভ করুন' : 'Save Root CA (.crt)'}
                            </button>
                          )}
                        </div>
                        {tlsStatus?.caDownloadUrl && (
                          <div className="text-[10px] text-slate-600 bg-white border border-slate-200 rounded p-1.5 space-y-0.5">
                            <div className="font-semibold text-slate-800">
                              {isBn ? 'ফোনে এককালীন Root CA ইনস্টল লিংক:' : 'One-time phone Root CA download URL:'}
                            </div>
                            <div className="font-mono break-all text-indigo-700">{tlsStatus.caDownloadUrl}</div>
                            <div>
                              {isBn
                                ? 'Android: Settings → Security → Install CA certificate | iOS: Profile ইনস্টল → About → Certificate Trust Settings চালু করুন।'
                                : 'Android: Settings → Security → Install CA certificate | iOS: Install Profile → General → About → Enable full trust.'}
                            </div>
                          </div>
                        )}
                        <div className="text-[10px] font-semibold text-slate-500 pt-1 border-t border-slate-200">
                          {isBn ? 'অথবা কাস্টম .pem ও .key ফাইল ব্যবহার করুন:' : 'Or configure custom external .pem & .key paths:'}
                        </div>
                        <input
                          type="text"
                          value={tlsCertPath}
                          onChange={(e) => setTlsCertPath(e.target.value)}
                          placeholder={isBn ? 'সার্টিফিকেট পাথ (যেমন C:\\certs\\lan.pem)' : 'Certificate path (e.g. C:\\certs\\lan.pem)'}
                          className="w-full px-2 py-1 border border-slate-300 rounded bg-white font-mono text-[10px]"
                        />
                        <input
                          type="text"
                          value={tlsKeyPath}
                          onChange={(e) => setTlsKeyPath(e.target.value)}
                          placeholder={isBn ? 'প্রাইভেট কী পাথ (যেমন C:\\certs\\lan-key.pem)' : 'Private key path (e.g. C:\\certs\\lan-key.pem)'}
                          className="w-full px-2 py-1 border border-slate-300 rounded bg-white font-mono text-[10px]"
                        />
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={tlsSaving || !tlsCertPath.trim() || !tlsKeyPath.trim()}
                            onClick={() => handleSaveTlsConfig(true)}
                            className="px-2.5 py-1 rounded bg-indigo-600 hover:bg-indigo-700 text-white font-semibold cursor-pointer disabled:opacity-50"
                          >
                            {isBn ? 'যাচাই ও সংরক্ষণ' : 'Validate & Enable'}
                          </button>
                          {tlsStatus?.configured && (
                            <button
                              type="button"
                              disabled={tlsSaving}
                              onClick={() => handleSaveTlsConfig(false)}
                              className="px-2 py-1 rounded border border-slate-300 bg-white text-slate-700 font-semibold cursor-pointer"
                            >
                              {isBn ? 'বন্ধ করুন' : 'Disable'}
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl p-3.5 space-y-2.5">
                  <div className="text-xs font-bold text-slate-800">
                    {isBn
                      ? `বিশ্বস্ত ও অপেক্ষমাণ মোবাইল স্ক্যানার (${toBengaliNumber(mobileSessions.length)})`
                      : `Trusted & Pending Mobile Scanners (${mobileSessions.length})`}
                  </div>
                  {mobileSessions.length === 0 ? (
                    <div className="text-xs text-slate-500 py-6 text-center">
                      {isBn
                        ? 'এখনো কোনো মোবাইল স্ক্যানার সংযুক্ত হয়নি। বামের QR কোড ফোন দিয়ে স্ক্যান করুন।'
                        : 'No mobile scanners paired yet. Scan the pairing QR on the left once with a smartphone.'}
                    </div>
                  ) : (
                    <div className="divide-y divide-slate-100">
                      {mobileSessions.map((s) => {
                        const health = (s as any).connectionHealth as string | undefined;
                        return (
                        <div key={s.scannerId} className="py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                          <div>
                            <div className="font-bold text-slate-900 flex items-center gap-1.5">
                              <span>{s.deviceName}</span>
                              <span
                                className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                  s.status === 'approved'
                                    ? 'bg-emerald-100 text-emerald-800'
                                    : s.status === 'pending_approval'
                                    ? 'bg-amber-100 text-amber-800'
                                    : 'bg-rose-100 text-rose-700'
                                }`}
                              >
                                {s.status === 'approved'
                                  ? isBn
                                    ? 'বিশ্বস্ত'
                                    : 'Trusted'
                                  : s.status === 'pending_approval'
                                  ? isBn
                                    ? 'অনুমোদনের অপেক্ষায়'
                                    : 'Pending'
                                  : isBn
                                  ? 'বাতিল'
                                  : 'Revoked'}
                              </span>
                              {s.status === 'approved' && health && (
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                                    health === 'online'
                                      ? 'bg-sky-50 text-sky-700'
                                      : health === 'stale'
                                      ? 'bg-amber-50 text-amber-700'
                                      : 'bg-slate-100 text-slate-600'
                                  }`}
                                >
                                  {health === 'online'
                                    ? isBn
                                      ? 'সক্রিয়'
                                      : 'Live'
                                    : health === 'stale'
                                    ? isBn
                                      ? 'নিষ্ক্রিয়/অফলাইন'
                                      : 'Idle / Offline'
                                    : isBn
                                    ? 'অফলাইন'
                                    : 'Offline'}
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-slate-500">
                              {isBn ? 'সফল স্ক্যান' : 'Scans'}: {s.successfulScans} • {isBn ? 'পেন্ডিং' : 'Pending'}: {s.pendingCount} •{' '}
                              {isBn ? 'সর্বশেষ' : 'Last'}: {new Date(s.lastActivityAt).toLocaleTimeString()}
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5">
                            {s.status === 'pending_approval' && (
                              <button
                                type="button"
                                onClick={() => handleApproveScanner(s.scannerId)}
                                className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold cursor-pointer"
                              >
                                {isBn ? 'অনুমোদন করুন' : 'Approve'}
                              </button>
                            )}
                            {s.status !== 'revoked' && (
                              <button
                                type="button"
                                onClick={() => handleRevokeScanner(s.scannerId)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-[11px] font-semibold cursor-pointer"
                              >
                                <Trash2 className="w-3 h-3" />
                                <span>{isBn ? 'স্থায়ী বাতিল' : 'Revoke'}</span>
                              </button>
                            )}
                          </div>
                        </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        <FaceModeScannerPanel
          isBn={isBn}
          faceSettings={faceSettings}
          templates={faceTemplates}
          mode={faceMode}
          onModeChange={(nextMode) => {
            setFaceMode(nextMode);
            setPendingQrFaceTarget(null);
          }}
          videoRef={videoRef}
          cameraActive={cameraActive}
          pendingQrTarget={pendingQrFaceTarget}
          onClearQrTarget={() => setPendingQrFaceTarget(null)}
          resolveDisplayName={resolveDisplayName}
          onFaceVerified={handleFaceVerified}
        />

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* USB HID / Manual QR Input */}
          <form onSubmit={handleUsbSubmit} className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-3">
            <div className="flex items-center gap-2 text-xs font-bold text-slate-800">
              <Keyboard className="w-4 h-4 text-indigo-600" />
              <span>{isBn ? 'USB QR স্ক্যানার / আইডি ইনপুট' : 'USB QR Scanner / Manual ID Input'}</span>
            </div>
            <p className="text-[11px] text-slate-500">
              {isBn
                ? 'এই ঘরে কার্সর রেখে USB বারকোড/QR স্ক্যানার দিয়ে কার্ড স্ক্যান করুন অথবা আইডি লিখে Enter চাপুন।'
                : 'Keep focus in this box and scan with a USB HID QR scanner, or type an ID and press Enter.'}
            </p>
            <div className="flex gap-2">
              <input
                ref={inputRef}
                type="text"
                value={usbInput}
                onChange={(e) => setUsbInput(e.target.value)}
                placeholder={isBn ? 'BDLK:2:... বা আইডি স্ক্যান করুন' : 'Scan BDLK:2:... or ID'}
                className="flex-1 px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white font-mono"
                autoComplete="off"
              />
              <button
                type="submit"
                disabled={processing || !usbInput.trim()}
                className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                {isBn ? 'জমা দিন' : 'Record'}
              </button>
            </div>
          </form>

          {/* Webcam QR Scanner (Native BarcodeDetector + Bundled jsQR Fallback) */}
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs font-bold text-slate-800">
                <Camera className="w-4 h-4 text-emerald-600" />
                <span>{isBn ? 'ক্যামেরা QR স্ক্যানার (অফলাইন ডিকোডারসহ)' : 'Camera QR Scanner (Bundled Offline Decoder)'}</span>
              </div>
              {cameraActive ? (
                <button
                  type="button"
                  onClick={stopCamera}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold cursor-pointer"
                >
                  <CameraOff className="w-3.5 h-3.5" />
                  <span>{isBn ? 'ক্যামেরা বন্ধ' : 'Stop Camera'}</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={startCamera}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold cursor-pointer"
                >
                  <Camera className="w-3.5 h-3.5" />
                  <span>{isBn ? 'ক্যামেরা চালু' : 'Start Camera'}</span>
                </button>
              )}
            </div>

            {cameraError && (
              <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                {cameraError}
              </div>
            )}

            <div className="relative rounded-lg overflow-hidden bg-slate-900 aspect-video max-h-52 flex items-center justify-center">
              <video ref={videoRef} playsInline muted className={`w-full h-full object-cover ${cameraActive ? '' : 'hidden'}`} />
              <canvas ref={canvasRef} className="hidden" />
              {!cameraActive && (
                <span className="text-xs text-slate-400">
                  {isBn ? 'ক্যামেরা চালু করতে উপরের বোতামে ক্লিক করুন' : 'Click Start Camera to scan ID cards'}
                </span>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Live Scan Feed */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-2">
        <div className="text-xs font-bold text-slate-700">
          {isBn
            ? `সাম্প্রতিক QR স্ক্যান (${toBengaliNumber(feed.length)})`
            : `Recent QR Scans (${feed.length})`}
        </div>
        {feed.length === 0 ? (
          <div className="text-xs text-slate-400 py-4 text-center">
            {isBn ? 'এখনো কোনো QR কার্ড স্ক্যান করা হয়নি।' : 'No QR cards scanned yet.'}
          </div>
        ) : (
          <div className="divide-y divide-slate-100 max-h-72 overflow-y-auto">
            {feed.map((item) => (
              <div key={item.id} className="py-2 flex items-center justify-between gap-3 text-xs">
                <div className="flex items-center gap-2.5 min-w-0">
                  {item.person?.photo ? (
                    <img
                      src={item.person.photo}
                      alt={item.person.displayName}
                      className="w-8 h-8 rounded-full object-cover border border-slate-200 shrink-0"
                    />
                  ) : item.status === 'ok' ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                  ) : item.status === 'duplicate' ? (
                    <CheckCircle2 className="w-4 h-4 text-amber-500 shrink-0" />
                  ) : (
                    <XCircle className="w-4 h-4 text-rose-600 shrink-0" />
                  )}
                  <div className="min-w-0">
                    {item.person && (
                      <div className="font-bold text-slate-900 truncate">
                        {item.person.displayName}{' '}
                        <span className="font-normal text-slate-500">
                          ({item.person.code} • {item.person.personType === 'student' ? (isBn ? 'শিক্ষার্থী' : 'Student') : isBn ? 'স্টাফ' : 'Staff'})
                        </span>
                      </div>
                    )}
                    <div
                      className={
                        item.status === 'error'
                          ? 'text-rose-700'
                          : item.status === 'duplicate'
                          ? 'text-amber-700'
                          : 'text-emerald-700'
                      }
                    >
                      {item.message}
                    </div>
                  </div>
                </div>
                <span className="text-[11px] font-mono text-slate-400 shrink-0">{item.time}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
