import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera,
  CameraOff,
  CheckCircle2,
  Keyboard,
  QrCode,
  Volume2,
  VolumeX,
  XCircle,
} from 'lucide-react';
import type { Institution, StaffMember, Student } from '../../../types';
import {
  recordQrAttendanceScan,
  type ResolvedQrPerson,
} from '../../../services/attendance/qrCredentialService';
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
  source: 'qr_camera' | 'qr_usb';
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

  const inputRef = useRef<HTMLInputElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastScannedRef = useRef<{ payload: string; at: number }>({ payload: '', at: 0 });

  const processPayload = useCallback(
    async (raw: string, source: 'qr_camera' | 'qr_usb') => {
      const trimmed = raw.trim();
      if (!trimmed || !canManage) return;

      // Cooldown 2.5s for identical camera frames to avoid rapid double triggers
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
    [canManage, scanMode, institution, students, staff, isBn, soundEnabled, onAttendanceRecorded]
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
    const BarcodeDetectorCtor = (window as any).BarcodeDetector;
    if (!BarcodeDetectorCtor) {
      setCameraError(
        isBn
          ? 'এই ব্রাউজারে বিল্ট-ইন ক্যামেরা QR ডিকোডার সমর্থিত নয়। USB QR স্ক্যানার (Keyboard Wedge) সরাসরি ব্যবহার করুন।'
          : 'Built-in camera BarcodeDetector is not supported in this runtime. Use a USB QR scanner directly.'
      );
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment' },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      setCameraActive(true);
      const detector = new BarcodeDetectorCtor({ formats: ['qr_code'] });

      const tick = async () => {
        if (!streamRef.current || !videoRef.current) return;
        try {
          if (videoRef.current.readyState >= 2) {
            const codes = await detector.detect(videoRef.current);
            if (Array.isArray(codes) && codes.length > 0 && codes[0]?.rawValue) {
              void processPayload(codes[0].rawValue, 'qr_camera');
            }
          }
        } catch {
          // Ignore transient frame decode errors
        }
        rafRef.current = requestAnimationFrame(() => {
          void tick();
        });
      };
      rafRef.current = requestAnimationFrame(() => {
        void tick();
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
                {isBn ? 'QR কোড হাজিরা স্ক্যানার (USB / ওয়েবক্যাম)' : 'QR Code Attendance Scanner (USB / Webcam)'}
              </h3>
              <p className="text-xs text-slate-500">
                {isBn
                  ? 'বিদ্যালোক আইডি কার্ডের QR স্ক্যান করে সরাসরি হাজিরা গ্রহণ করুন। কোনো ক্যামেরা ভিডিও সংরক্ষণ করা হয় না।'
                  : 'Scan Biddalok ID card QR codes directly into canonical attendance. No camera video is ever recorded.'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 text-xs">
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
                placeholder={isBn ? 'BDLK:1:... অথবা শিক্ষার্থী/স্টাফ আইডি' : 'BDLK:1:... or Student/Staff ID'}
                className="flex-1 px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white font-mono"
                autoFocus
              />
              <button
                type="submit"
                disabled={processing || !usbInput.trim()}
                className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                {isBn ? 'নথিভুক্ত করুন' : 'Record'}
              </button>
            </div>
          </form>

          {/* Webcam QR Scanner */}
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-bold text-slate-800">
                <Camera className="w-4 h-4 text-indigo-600" />
                <span>{isBn ? 'ওয়েবক্যাম QR স্ক্যানার' : 'Webcam QR Scanner'}</span>
              </div>
              {cameraActive ? (
                <button
                  type="button"
                  onClick={stopCamera}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold cursor-pointer"
                >
                  <CameraOff className="w-3.5 h-3.5" />
                  <span>{isBn ? 'ক্যামেরা বন্ধ করুন' : 'Stop Camera'}</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={startCamera}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer"
                >
                  <Camera className="w-3.5 h-3.5" />
                  <span>{isBn ? 'ক্যামেরা চালু করুন' : 'Start Camera'}</span>
                </button>
              )}
            </div>

            {cameraError && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                {cameraError}
              </div>
            )}

            <div className="relative rounded-lg overflow-hidden bg-slate-900 h-44 flex items-center justify-center">
              <video
                ref={videoRef}
                muted
                playsInline
                className={`w-full h-full object-cover ${cameraActive ? 'block' : 'hidden'}`}
              />
              {!cameraActive && (
                <span className="text-xs text-slate-400">
                  {isBn ? 'ক্যামেরা বন্ধ আছে' : 'Camera is off'}
                </span>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Live QR Scan Feed */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-4 py-2.5 border-b border-slate-200 text-xs font-semibold text-slate-700">
          {isBn
            ? `সাম্প্রতিক QR স্ক্যান (${toBengaliNumber(feed.length)})`
            : `Recent QR Scans (${feed.length})`}
        </div>
        {feed.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-400">
            {isBn ? 'এখনও কোনো QR স্ক্যান করা হয়নি।' : 'No QR scans recorded in this session yet.'}
          </div>
        ) : (
          <div className="divide-y divide-slate-100 max-h-64 overflow-y-auto">
            {feed.map((item) => (
              <div key={item.id} className="px-4 py-2.5 flex items-center justify-between gap-3 text-xs">
                <div className="flex items-center gap-2.5 min-w-0">
                  {item.status === 'ok' ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                  ) : item.status === 'duplicate' ? (
                    <CheckCircle2 className="w-4 h-4 text-amber-500 shrink-0" />
                  ) : (
                    <XCircle className="w-4 h-4 text-rose-600 shrink-0" />
                  )}
                  <div className="min-w-0">
                    <div className="font-semibold text-slate-900 truncate">
                      {item.person
                        ? `${item.person.displayName} (${item.person.code})`
                        : item.message}
                    </div>
                    <div className="text-[11px] text-slate-500 truncate">
                      {item.person ? item.message : ''}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0 font-mono text-[11px] text-slate-500">
                  <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">
                    {item.source === 'qr_camera' ? 'QR Camera' : 'QR USB'}
                  </span>
                  <span>{item.time}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
