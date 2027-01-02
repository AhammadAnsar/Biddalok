import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import {
  AlertTriangle,
  Camera,
  CameraOff,
  CheckCircle2,
  CloudOff,
  Download,
  Flashlight,
  Image as ImageIcon,
  Keyboard,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  SwitchCamera,
  Trash2,
  Upload,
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
  FaceRecognitionMode,
  MobileVerifiedIdentity,
} from '../../types';
import {
  dismissRejectedOutboxEvent,
  exportPendingOutboxForMigration,
  getOutboxStats,
  importPendingOutboxForMigration,
  listRejectedOrConflictOutbox,
  loadOfflineRosterCache,
  loadTrustedScannerSession,
  migrateLegacyLocalStorageScannerData,
  recoverInterruptedSyncingEvents,
  retryRejectedOutboxEvent,
  saveTrustedScannerSession,
  StoragePersistenceError,
  type MobileOutboxRecord,
  type MobileOutboxStats,
  type OfflineRosterCacheRecord,
  type PersistentTrustedScannerSession,
} from '../../db/mobileScannerOutboxDb';
import {
  captureMobileAttendanceToOutbox,
  captureMobileFaceAttendanceToOutbox,
  decodeQrFromImageFile,
  decodeQrFromVideoFrame,
  disconnectConnectedMobileSession,
  fetchPendingMobileFaceEnrollment,
  generateMobileEventId,
  pollMobilePairingStatus,
  pullIncrementalRosterBootstrap,
  requestMobilePairing,
  resolveOfflineProvisionedQr,
  runSingleFlightOutboxSync,
  submitStandaloneMobileScan,
  validateHostOrigin,
  type MobileFaceEnrollmentRequest,
} from '../../services/attendance/mobileScannerService';
import { decryptFaceVectors } from '../../services/attendance/faceTemplateCrypto';
import type { DecryptedEnrolledTemplate } from '../../services/attendance/faceMatcher';
import {
  FaceModeScannerPanel,
  type PendingQrFaceTarget,
  type VerifiedFaceAttendanceEvent,
} from '../../components/attendance/FaceModeScannerPanel';
import { MobileFaceEnrollmentBanner } from '../../components/attendance/MobileFaceEnrollmentBanner';
import { toBengaliNumber } from '../../utils/bengaliUtils';

type ConnectionMode = 'live' | 'offline' | 'reconnecting' | 'syncing' | 'revoked';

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

  const [trustedSession, setTrustedSession] = useState<PersistentTrustedScannerSession | null>(null);
  const [rosterCache, setRosterCache] = useState<OfflineRosterCacheRecord | null>(null);
  const [bootLoaded, setBootLoaded] = useState(false);

  const [pairingState, setPairingState] = useState<'idle' | 'requesting' | 'pending_approval' | 'approved' | 'error'>(
    pairTokenParam && hostUrlParam ? 'requesting' : 'idle'
  );
  const [pairingError, setPairingError] = useState<string | null>(null);
  const [connectionMode, setConnectionMode] = useState<ConnectionMode>(
    typeof navigator !== 'undefined' && !navigator.onLine ? 'offline' : 'live'
  );
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [storageError, setStorageError] = useState<string | null>(null);

  const [outboxStats, setOutboxStats] = useState<MobileOutboxStats>({
    totalCaptured: 0,
    pendingCount: 0,
    syncingCount: 0,
    hostConfirmedCount: 0,
    rejectedCount: 0,
    conflictCount: 0,
  });
  const [rejectedItems, setRejectedItems] = useState<MobileOutboxRecord[]>([]);
  const [showReviewDrawer, setShowReviewDrawer] = useState(false);
  const [showMigrationTools, setShowMigrationTools] = useState(false);
  const [migrationMessage, setMigrationMessage] = useState<string | null>(null);
  const [installPromptEvent, setInstallPromptEvent] = useState<any>(null);

  const [photoDecoding, setPhotoDecoding] = useState(false);
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const migrationImportRef = useRef<HTMLInputElement | null>(null);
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
  const [lastResult, setLastResult] = useState<HistoryEntry | null>(null);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [faceMode, setFaceMode] = useState<FaceRecognitionMode>('qr_only');
  const [pendingQrFaceTarget, setPendingQrFaceTarget] = useState<PendingQrFaceTarget | null>(null);
  const [decryptedFaceTemplates, setDecryptedFaceTemplates] = useState<DecryptedEnrolledTemplate[]>([]);
  const [activeEnrollmentRequest, setActiveEnrollmentRequest] = useState<MobileFaceEnrollmentRequest | null>(null);
  const enrollmentActiveRef = useRef(false);
  enrollmentActiveRef.current = Boolean(activeEnrollmentRequest);

  useEffect(() => {
    if (!trustedSession || connectionMode === 'offline' || connectionMode === 'revoked') return;
    if (activeEnrollmentRequest) return;
    let cancelled = false;
    const poll = async () => {
      if (cancelled) return;
      const res = await fetchPendingMobileFaceEnrollment(trustedSession);
      if (!cancelled && res.ok && res.request) {
        setActiveEnrollmentRequest(res.request);
      }
    };
    void poll();
    const timer = window.setInterval(() => {
      void poll();
    }, 2500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [trustedSession, connectionMode, activeEnrollmentRequest]);

  useEffect(() => {
    let cancelled = false;
    const enabled = Boolean(rosterCache?.faceSettings?.enabled);
    const entries = rosterCache?.faceTemplates || [];
    if (!enabled || entries.length === 0) {
      setDecryptedFaceTemplates([]);
      if (!enabled) setFaceMode('qr_only');
      return;
    }
    const instId = rosterCache?.institutionKey || trustedSession?.institutionKey || 'default_institution';
    Promise.all(
      entries.map(async (entry): Promise<DecryptedEnrolledTemplate | null> => {
        if (Array.isArray(entry.vectors) && entry.vectors.length > 0) {
          return {
            personType: entry.personType,
            personId: entry.personId,
            templateVersion: entry.templateVersion,
            vectors: entry.vectors,
          };
        }
        if (entry.encryptedVectors && entry.iv) {
          try {
            const vecs = await decryptFaceVectors({
              institutionId: instId,
              personType: entry.personType,
              personId: entry.personId,
              templateVersion: entry.templateVersion,
              encryptedPayload: entry.encryptedVectors,
              iv: entry.iv,
            });
            return {
              personType: entry.personType,
              personId: entry.personId,
              templateVersion: entry.templateVersion,
              vectors: vecs,
            };
          } catch {
            return null;
          }
        }
        return null;
      })
    )
      .then((list) => {
        if (!cancelled) {
          setDecryptedFaceTemplates(list.filter((x): x is DecryptedEnrolledTemplate => Boolean(x)));
        }
      })
      .catch(() => {
        if (!cancelled) setDecryptedFaceTemplates([]);
      });
    return () => {
      cancelled = true;
    };
  }, [rosterCache, trustedSession?.institutionKey]);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastFrameTimeRef = useRef<number>(0);
  const lastFrameScanRef = useRef<{ payload: string; at: number }>({ payload: '', at: 0 });
  const busyScanRef = useRef(false);
  const autoCameraAttemptedRef = useRef(false);
  const hidBufferRef = useRef<{ buf: string; lastTs: number }>({ buf: '', lastTs: 0 });

  // Stable refs prevent reactive sync loops and stale closures in continuous camera scanning
  const trustedSessionRef = useRef<PersistentTrustedScannerSession | null>(trustedSession);
  trustedSessionRef.current = trustedSession;
  const connectionModeRef = useRef<ConnectionMode>(connectionMode);
  connectionModeRef.current = connectionMode;
  const isBnRef = useRef<boolean>(isBn);
  isBnRef.current = isBn;
  const handleDecodedPayloadRef = useRef<(raw: string) => Promise<void>>(async () => {});
  const stopCameraRef = useRef<() => void>(() => {});
  const retryAttemptRef = useRef<number>(0);
  const syncTimerRef = useRef<number | null>(null);

  const [offlinePwaReady, setOfflinePwaReady] = useState(false);
  const [hostRecoveryUrl, setHostRecoveryUrl] = useState('');

  const isTrustedMode = Boolean(trustedSession);
  const isSecure = typeof window === 'undefined' ? true : window.isSecureContext;
  const canUseLiveCamera =
    isSecure && typeof navigator !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia);

  const refreshOutboxUi = useCallback(async () => {
    try {
      const [stats, rejected] = await Promise.all([
        getOutboxStats(),
        listRejectedOrConflictOutbox(),
      ]);
      setOutboxStats(stats);
      setRejectedItems(rejected);
    } catch {}
  }, []);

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
        unauthorized_session: { bn: 'স্ক্যানার সেশন নবায়ন প্রয়োজন', en: 'Scanner session needs renewal' },
        offline_auth_expired: {
          bn: 'অফলাইন অনুমোদনের মেয়াদ শেষ হয়েছে — হোস্টের সাথে পুনঃসংযোগ করুন',
          en: 'Offline authorization window expired — reconnect to host to refresh',
        },
        roster_not_provisioned: {
          bn: 'অফলাইন তালিকা এখনো সিঙ্ক হয়নি — প্রথমে হোস্টের সাথে সিঙ্ক করুন',
          en: 'Offline roster not provisioned yet — sync with host first',
        },
        premature_out: {
          bn: 'প্রবেশের পর ন্যূনতম সময় পার হয়নি — দুর্ঘটনাবশত প্রস্থান (OUT) আটকানো হয়েছে',
          en: 'Minimum interval after IN has not elapsed — accidental OUT blocked',
        },
        clock_drift_future: {
          bn: 'মোবাইলের ঘড়ির সময় পিসির চেয়ে অনেক এগিয়ে — রিভিউয়ের জন্য সংরক্ষিত',
          en: 'Device clock is ahead of host — preserved for review',
        },
        not_found: { bn: 'কোনো শিক্ষার্থী বা স্টাফ পাওয়া যায়নি', en: 'No matching student or staff found' },
      };
      return map[reason || 'not_found']?.[isBn ? 'bn' : 'en'] || (isBn ? 'স্ক্যান গ্রহণ করা যায়নি' : 'Scan rejected');
    },
    [isBn]
  );

  // Stable, non-looping single-flight sync callback (reads latest refs; never restarts camera unless revoked)
  const triggerSync = useCallback(
    async (
      sessionOverride?: PersistentTrustedScannerSession | null,
      pullRoster = true,
      overrideHostUrl?: string
    ): Promise<{ ok: boolean; revoked?: boolean; offline?: boolean }> => {
      const active = sessionOverride || trustedSessionRef.current;
      if (!active) return { ok: false, offline: true };
      if (connectionModeRef.current === 'revoked') return { ok: false, revoked: true };
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        setConnectionMode('offline');
        return { ok: false, offline: true };
      }

      setConnectionMode((prev) => (prev === 'revoked' ? 'revoked' : 'syncing'));
      try {
        const res = await runSingleFlightOutboxSync(active, {
          batchSize: 50,
          pullRoster,
          overrideHostUrl,
        });
        setOutboxStats(res.stats);
        setRejectedItems(await listRejectedOrConflictOutbox());
        if (res.roster) setRosterCache(res.roster);
        if (res.session) {
          trustedSessionRef.current = res.session;
          setTrustedSession(res.session);
        }

        if (res.revoked) {
          connectionModeRef.current = 'revoked';
          setConnectionMode('revoked');
          stopCameraRef.current();
          setPairingState('error');
          setPairingError(
            isBnRef.current
              ? 'ডেস্কটপ হোস্ট থেকে এই স্ক্যানারটি স্থায়ীভাবে বাতিল (Revoked) করা হয়েছে। অসিঙ্কড তথ্য সুরক্ষিত রয়েছে।'
              : 'This scanner was permanently revoked by the desktop host. Unsynced local records remain preserved.'
          );
          return { ok: false, revoked: true };
        }
        if (!res.ok || res.offline) {
          retryAttemptRef.current = Math.min(retryAttemptRef.current + 1, 5);
          setConnectionMode('offline');
          return { ok: false, offline: true };
        }

        retryAttemptRef.current = 0;
        if (res.lastSyncedAt) setLastSyncedAt(res.lastSyncedAt);
        setConnectionMode('live');
        return { ok: true };
      } catch {
        retryAttemptRef.current = Math.min(retryAttemptRef.current + 1, 5);
        setConnectionMode('offline');
        return { ok: false, offline: true };
      }
    },
    []
  );

  // 1. Cold-start bootstrap: migrate legacy localStorage -> IndexedDB, recover interrupted syncs, load trusted session & roster
  useEffect(() => {
    let active = true;
    const init = async () => {
      try {
        await migrateLegacyLocalStorageScannerData();
        await recoverInterruptedSyncingEvents();
      } catch (err: any) {
        if (active) setStorageError(err?.message || 'Storage initialization error');
      }
      const [sess, roster, stats, rejected] = await Promise.all([
        loadTrustedScannerSession(),
        loadOfflineRosterCache(),
        getOutboxStats(),
        listRejectedOrConflictOutbox(),
      ]);
      if (!active) return;
      if (sess) {
        trustedSessionRef.current = sess;
        setTrustedSession(sess);
        setHostRecoveryUrl(sess.hostUrl || '');
        if (sess.lastSyncedAt) setLastSyncedAt(sess.lastSyncedAt);
      }
      if (roster) setRosterCache(roster);
      setOutboxStats(stats);
      setRejectedItems(rejected);
      setBootLoaded(true);

      // Verify actual Service Worker precache completeness before declaring offline PWA ready
      if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
        try {
          const reg = await navigator.serviceWorker.ready;
          const sw = reg.active || navigator.serviceWorker.controller;
          if (sw && typeof MessageChannel !== 'undefined') {
            const ch = new MessageChannel();
            ch.port1.onmessage = (ev) => {
              if (active && ev.data?.ready) setOfflinePwaReady(true);
            };
            sw.postMessage({ type: 'BIDDALOK_CHECK_OFFLINE_READY' }, [ch.port2]);
          }
        } catch {}
      }
    };
    void init();
    return () => {
      active = false;
    };
  }, []);

  // Capture PWA install prompt (Android Chrome / Desktop Chromium)
  useEffect(() => {
    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setInstallPromptEvent(e);
    };
    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    return () => window.removeEventListener('beforeinstallprompt', onBeforeInstall);
  }, []);

  // 2. Non-looping background sync scheduler with exponential retry/backoff
  const trustedScannerId = trustedSession?.scannerId || null;
  useEffect(() => {
    if (!bootLoaded || !trustedScannerId) return;
    let cancelled = false;

    const scheduleNext = (delayMs: number) => {
      if (cancelled) return;
      if (syncTimerRef.current) window.clearTimeout(syncTimerRef.current);
      syncTimerRef.current = window.setTimeout(async () => {
        if (cancelled || connectionModeRef.current === 'revoked') return;
        const res = await triggerSync(undefined, true);
        if (cancelled || res.revoked) return;
        const nextDelay = res.ok
          ? 15_000
          : Math.min(30_000, 2000 * Math.pow(2, Math.max(0, retryAttemptRef.current - 1)));
        scheduleNext(nextDelay);
      }, delayMs);
    };

    // Initial sync once on boot/device pairing
    void (async () => {
      const res = await triggerSync(undefined, true);
      if (cancelled || res.revoked) return;
      scheduleNext(res.ok ? 15_000 : 4000);
    })();

    const onOnline = () => {
      if (connectionModeRef.current === 'revoked') return;
      retryAttemptRef.current = 0;
      setConnectionMode('reconnecting');
      void triggerSync(undefined, true);
    };
    const onOffline = () => {
      if (connectionModeRef.current !== 'revoked') setConnectionMode('offline');
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible' && connectionModeRef.current !== 'revoked') {
        void triggerSync(undefined, true);
      }
    };
    const onSwMessage = (ev: MessageEvent) => {
      if (ev.data?.type === 'BIDDALOK_TRIGGER_OUTBOX_SYNC' && connectionModeRef.current !== 'revoked') {
        void triggerSync(undefined, false);
      }
    };

    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    document.addEventListener('visibilitychange', onVisible);
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', onSwMessage);
    }

    return () => {
      cancelled = true;
      if (syncTimerRef.current) {
        window.clearTimeout(syncTimerRef.current);
        syncTimerRef.current = null;
      }
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      document.removeEventListener('visibilitychange', onVisible);
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('message', onSwMessage);
      }
    };
  }, [bootLoaded, trustedScannerId, triggerSync]);

  // 3. One-time pairing flow (?pair=...&host=...)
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
              const nextSession: PersistentTrustedScannerSession = {
                key: 'active',
                hostUrl: hostUrlParam,
                knownHosts: Array.from(new Set([hostUrlParam, ...(st.knownHosts || [])])),
                scannerId: res.scannerId!,
                deviceSecret: st.deviceSecret || '',
                sessionId: st.sessionId || res.sessionId || '',
                sessionToken: st.sessionToken,
                institutionName: st.institutionName || 'Biddalok',
                institutionKey: st.institutionKey || 'BDLK',
                allowedPersonTypes: st.allowedPersonTypes || ['student', 'staff'],
                allowedScopes: st.allowedScopes || ['gate', 'class', 'staff_inout'],
                allowedClassIds: st.allowedClassIds,
                expiresAt: st.expiresAt || new Date(Date.now() + 12 * 3600_000).toISOString(),
                updatedAt: new Date().toISOString(),
              };
              await saveTrustedScannerSession(nextSession);
              setTrustedSession(nextSession);
              setPairingState('approved');
              setConnectionMode('live');

              // Immediately provision minimal authorized roster & policy for offline PWA operation
              const boot = await pullIncrementalRosterBootstrap(nextSession).catch(() => null);
              if (boot?.ok && boot.roster && !cancelled) {
                setRosterCache(boot.roster);
              }
              // Clean ?pair=... from URL so reopening or installing PWA uses the stable /mobile-scanner URL
              try {
                window.history.replaceState({}, '', '/mobile-scanner');
              } catch {}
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
        pollTimer = window.setTimeout(poll, 1200);
      } catch (err: any) {
        if (!cancelled) {
          setPairingState('error');
          setPairingError(err?.message || (isBn ? 'হোস্টের সাথে সংযোগ করা যায়নি' : 'Could not reach desktop host'));
        }
      }
    };

    void beginPairing();
    return () => {
      cancelled = true;
      if (pollTimer) window.clearTimeout(pollTimer);
    };
  }, [pairTokenParam, hostUrlParam, deviceName, isBn]);

  // 4. Core QR Scan Handler (Offline-First Durable Outbox -> Non-blocking Sync)
  const handleDecodedPayload = useCallback(
    async (rawPayload: string) => {
      const trimmed = rawPayload.trim();
      if (!trimmed || busyScanRef.current) return;

      const nowMs = Date.now();
      // View-hold anti-duplicate cooldown while the same card remains in camera view
      if (lastFrameScanRef.current.payload === trimmed && nowMs - lastFrameScanRef.current.at < 3000) {
        return;
      }
      lastFrameScanRef.current = { payload: trimmed, at: nowMs };
      busyScanRef.current = true;
      setStorageError(null);

      const timeLabel = new Date().toLocaleTimeString(isBn ? 'bn-BD' : 'en-US', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });

      const recordFeed = (entry: HistoryEntry) => {
        setLastResult(entry);
        setHistory((prev) => [entry, ...prev.slice(0, 24)]);
      };

      try {
        if (trustedSession) {
          if (connectionMode === 'revoked') {
            if (soundEnabled) playScannerTone('error');
            triggerVibration('error');
            recordFeed({
              id: generateMobileEventId(trustedSession.scannerId),
              time: timeLabel,
              status: 'error',
              message: isBn
                ? 'এই স্ক্যানারটি বাতিল (Revoked) করা হয়েছে। নতুন করে অনুমোদন প্রয়োজন।'
                : 'This scanner has been revoked. Re-pairing is required.',
            });
            return;
          }

          // In QR + Face (1:1) mode, resolve the QR person locally and hand off to live Face Verification
          if (faceMode === 'qr_plus_face' && rosterCache?.faceSettings?.enabled) {
            const localCheck = resolveOfflineProvisionedQr(
              trimmed,
              rosterCache,
              trustedSession.allowedPersonTypes,
              trustedSession.allowedClassIds,
              personFilter
            );
            if (!localCheck.ok) {
              if (soundEnabled) playScannerTone('error');
              triggerVibration('error');
              recordFeed({
                id: generateMobileEventId(trustedSession.scannerId),
                time: timeLabel,
                status: 'error',
                message: reasonToText('reason' in localCheck ? localCheck.reason : 'not_found'),
              });
              return;
            }
            setPendingQrFaceTarget({
              personType: localCheck.identity.personType,
              personId: localCheck.identity.personId,
              displayName: localCheck.identity.displayName,
              qrPayload: trimmed,
            });
            if (soundEnabled) playScannerTone('ok');
            triggerVibration('ok');
            return;
          }

          // Persist locally into transactional IndexedDB FIRST (zero silent data loss)
          const captured = await captureMobileAttendanceToOutbox({
            session: trustedSession,
            qrPayload: trimmed,
            scanMode,
            personFilter,
            attendanceScope,
            roster: rosterCache,
          });

          if (captured.ok === false) {
            if (soundEnabled) playScannerTone('error');
            triggerVibration('error');
            recordFeed({
              id: generateMobileEventId(trustedSession.scannerId),
              time: timeLabel,
              status: 'error',
              message: reasonToText('reason' in captured ? captured.reason : undefined),
            });
            return;
          }

          await refreshOutboxUi();

          if (captured.duplicate) {
            if (soundEnabled) playScannerTone('duplicate');
            triggerVibration('duplicate');
            recordFeed({
              id: captured.record.eventId,
              time: timeLabel,
              status: 'duplicate',
              identity: captured.record.identity,
              message: isBn
                ? 'ডুপ্লিকেট স্ক্যান — ইতিমধ্যে হাজিরা সংরক্ষিত রয়েছে'
                : 'Duplicate scan — attendance already recorded',
            });
            return;
          }

          if (soundEnabled) playScannerTone('ok');
          triggerVibration('ok');
          const offlineNow = typeof navigator !== 'undefined' && !navigator.onLine;
          recordFeed({
            id: captured.record.eventId,
            time: timeLabel,
            status: offlineNow || connectionMode === 'offline' ? 'queued' : 'ok',
            identity: captured.record.identity,
            message:
              offlineNow || connectionMode === 'offline'
                ? isBn
                  ? 'লোকালি সংরক্ষিত হয়েছে (অফলাইন আউটবক্স — পুনঃসংযোগে সিঙ্ক হবে)'
                  : 'Captured locally (offline outbox — will auto-sync)'
                : isBn
                ? 'হাজিরা গৃহীত — হোস্টে সিঙ্ক হচ্ছে'
                : 'Captured — syncing with desktop host',
          });

          // Non-blocking background sync (never blocks or stops the camera)
          if (!offlineNow) {
            void triggerSync(trustedSession, false);
          }
          return;
        }

        // Mode A: Standalone (logged-in browser/desktop user)
        if (!isAuthenticated) {
          if (soundEnabled) playScannerTone('error');
          triggerVibration('error');
          recordFeed({
            id: generateMobileEventId('standalone'),
            time: timeLabel,
            status: 'error',
            message: isBn
              ? 'স্ক্যান করার জন্য ডেস্কটপ পেয়ারিং অথবা লগইন প্রয়োজন।'
              : 'Pair with a Desktop Host or log in to record attendance.',
          });
          return;
        }

        const ack = await submitStandaloneMobileScan({
          eventId: generateMobileEventId('standalone'),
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

        if (!ack.ok) {
          if (soundEnabled) playScannerTone('error');
          triggerVibration('error');
          recordFeed({
            id: ack.eventId,
            time: timeLabel,
            status: 'error',
            message: reasonToText(ack.reason),
          });
        } else if (ack.duplicate) {
          if (soundEnabled) playScannerTone('duplicate');
          triggerVibration('duplicate');
          recordFeed({
            id: ack.eventId,
            time: timeLabel,
            status: 'duplicate',
            identity: ack.identity,
            message: isBn ? 'ডুপ্লিকেট স্ক্যান — ইতিমধ্যে সংরক্ষিত' : 'Duplicate scan — already recorded',
          });
        } else {
          if (soundEnabled) playScannerTone('ok');
          triggerVibration('ok');
          recordFeed({
            id: ack.eventId,
            time: timeLabel,
            status: 'ok',
            identity: ack.identity,
            message: isBn ? 'হাজিরা সফলভাবে সংরক্ষিত হয়েছে' : 'Attendance recorded successfully',
          });
        }
      } catch (err: any) {
        if (soundEnabled) playScannerTone('error');
        triggerVibration('error');
        const isStorageErr = err instanceof StoragePersistenceError || err?.name === 'StoragePersistenceError';
        if (isStorageErr) {
          setStorageError(err.message);
        }
        recordFeed({
          id: generateMobileEventId('err'),
          time: timeLabel,
          status: 'error',
          message: isStorageErr
            ? isBn
              ? 'ডিভাইস স্টোরেজ পূর্ণ বা অকার্যকর — হাজিরা সংরক্ষিত হয়নি!'
              : 'Local storage failed — attendance was NOT saved!'
            : err?.message || (isBn ? 'স্ক্যান প্রক্রিয়াকরণে ত্রুটি হয়েছে' : 'Scan processing failed'),
        });
      } finally {
        busyScanRef.current = false;
      }
    },
    [
      trustedSession,
      connectionMode,
      scanMode,
      personFilter,
      attendanceScope,
      rosterCache,
      soundEnabled,
      isBn,
      isAuthenticated,
      institution,
      students,
      staff,
      academicClasses,
      academicSections,
      currentUser?.id,
      faceMode,
      reasonToText,
      refreshOutboxUi,
      triggerSync,
    ]
  );

  // Keep latest decoded handler & stopCamera in refs so continuous camera loop never uses stale closures
  handleDecodedPayloadRef.current = handleDecodedPayload;

  const resolveMobileDisplayName = useCallback(
    (personType: AttendancePersonType, personId: string) => {
      if (personType === 'staff') {
        const stf = rosterCache?.staff.find((s) => s.id === personId);
        return stf ? stf.nameBn || stf.name : personId;
      }
      const stu = rosterCache?.students.find((s) => s.id === personId);
      return stu ? stu.nameBn || stu.name : personId;
    },
    [rosterCache]
  );

  const handleMobileFaceVerified = useCallback(
    async (ev: VerifiedFaceAttendanceEvent) => {
      if (!trustedSession) return;
      const timeLabel = new Date().toLocaleTimeString(isBn ? 'bn-BD' : 'en-US', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
      const recordFeed = (entry: HistoryEntry) => {
        setLastResult(entry);
        setHistory((prev) => [entry, ...prev.slice(0, 24)]);
      };
      if (connectionMode === 'revoked') {
        if (soundEnabled) playScannerTone('error');
        triggerVibration('error');
        recordFeed({
          id: generateMobileEventId(trustedSession.scannerId),
          time: timeLabel,
          status: 'error',
          message: isBn ? 'এই স্ক্যানারটি বাতিল (Revoked) করা হয়েছে।' : 'This scanner has been revoked.',
        });
        return;
      }

      const displayName = resolveMobileDisplayName(ev.personType, ev.personId);
      const identity: MobileVerifiedIdentity = {
        personType: ev.personType,
        personId: ev.personId,
        displayName,
        code: ev.personId,
      };
      try {
        const captured = await captureMobileFaceAttendanceToOutbox({
          session: trustedSession,
          identificationMethod: ev.identificationMethod,
          personType: ev.personType,
          personId: ev.personId,
          identity,
          templateVersion: ev.templateVersion,
          matchScore: ev.matchScore,
          livenessScore: ev.livenessScore,
          humanReviewed: ev.humanReviewed,
          qrPayload: ev.qrPayload,
          scanMode,
          personFilter,
          attendanceScope,
          roster: rosterCache,
        });
        if (captured.ok === false) {
          if (soundEnabled) playScannerTone('error');
          triggerVibration('error');
          recordFeed({
            id: generateMobileEventId(trustedSession.scannerId),
            time: timeLabel,
            status: 'error',
            message: reasonToText('reason' in captured ? captured.reason : undefined),
          });
          return;
        }
        await refreshOutboxUi();
        if (captured.duplicate) {
          if (soundEnabled) playScannerTone('duplicate');
          triggerVibration('duplicate');
          recordFeed({
            id: captured.record.eventId,
            time: timeLabel,
            status: 'duplicate',
            identity,
            message: isBn ? 'ডুপ্লিকেট ফেস হাজিরা — ইতিমধ্যে সংরক্ষিত' : 'Duplicate face capture — already recorded',
          });
          return;
        }
        if (soundEnabled) playScannerTone('ok');
        triggerVibration('ok');
        const offlineNow = typeof navigator !== 'undefined' && !navigator.onLine;
        recordFeed({
          id: captured.record.eventId,
          time: timeLabel,
          status: offlineNow || connectionMode === 'offline' ? 'queued' : 'ok',
          identity,
          message:
            offlineNow || connectionMode === 'offline'
              ? isBn
                ? `অন-ডিভাইস ফেস হাজিরা লোকালি সংরক্ষিত (${Math.round(ev.matchScore * 100)}%)`
                : `On-device face captured locally (${Math.round(ev.matchScore * 100)}%)`
              : isBn
                ? `অন-ডিভাইস ফেস হাজিরা গৃহীত — হোস্টে সিঙ্ক হচ্ছে (${Math.round(ev.matchScore * 100)}%)`
                : `On-device face captured — syncing to host (${Math.round(ev.matchScore * 100)}%)`,
        });
        if (!offlineNow) {
          void triggerSync(trustedSession, false);
        }
      } catch (err: any) {
        if (soundEnabled) playScannerTone('error');
        triggerVibration('error');
        const isStorageErr = err instanceof StoragePersistenceError || err?.name === 'StoragePersistenceError';
        if (isStorageErr) setStorageError(err.message);
        recordFeed({
          id: generateMobileEventId('face_err'),
          time: timeLabel,
          status: 'error',
          message: isStorageErr
            ? isBn
              ? 'ডিভাইস স্টোরেজ পূর্ণ — ফেস হাজিরা সংরক্ষিত হয়নি!'
              : 'Local storage failed — face capture NOT saved!'
            : err?.message || 'Face capture failed',
        });
      }
    },
    [
      trustedSession,
      connectionMode,
      isBn,
      soundEnabled,
      resolveMobileDisplayName,
      scanMode,
      personFilter,
      attendanceScope,
      rosterCache,
      reasonToText,
      refreshOutboxUi,
      triggerSync,
    ]
  );

  // 5. Global USB / Bluetooth HID QR Scanner keyboard-wedge listener (zero manual click needed)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) {
        return;
      }
      const now = Date.now();
      if (now - hidBufferRef.current.lastTs > 120) {
        hidBufferRef.current.buf = '';
      }
      hidBufferRef.current.lastTs = now;

      if (e.key === 'Enter') {
        const candidate = hidBufferRef.current.buf.trim();
        hidBufferRef.current.buf = '';
        if (candidate.length >= 4) {
          e.preventDefault();
          void handleDecodedPayloadRef.current(candidate);
        }
        return;
      }
      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        hidBufferRef.current.buf += e.key;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // 6. Continuous Auto Camera Scanner Loop (adaptive frame pacing, zero stale closures, instant stop on revocation)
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
    setTorchOn(false);
    setTorchSupported(false);
  }, []);
  stopCameraRef.current = stopCamera;

  const startCamera = useCallback(
    async (preferredFacing: 'environment' | 'user' = facingMode) => {
      setCameraError(null);
      stopCamera();

      if (connectionModeRef.current === 'revoked') {
        setCameraError(
          isBnRef.current
            ? 'এই স্ক্যানারটি বাতিল (Revoked) করা হয়েছে — ক্যামেরা চালু করা যাবে না।'
            : 'This scanner has been revoked — unauthorized scanning is blocked.'
        );
        return;
      }

      if (!canUseLiveCamera) {
        setCameraError(
          isBnRef.current
            ? 'লাইভ ক্যামেরার জন্য বিশ্বস্ত HTTPS সংযোগ প্রয়োজন। নিচের ফটো মোড বা ম্যানুয়াল/HID স্ক্যানার ব্যবহার করুন।'
            : 'Continuous live camera requires a trusted HTTPS connection. Use Photo Mode fallback or USB/Bluetooth HID scanner below.'
        );
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: preferredFacing },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
          audio: false,
        });
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
        }
        setCameraActive(true);

        const track = stream.getVideoTracks()[0];
        const caps = track && typeof track.getCapabilities === 'function' ? (track.getCapabilities() as any) : null;
        setTorchSupported(Boolean(caps && caps.torch));

        let nativeDetector: any = null;
        if (typeof (window as any).BarcodeDetector === 'function') {
          try {
            nativeDetector = new (window as any).BarcodeDetector({ formats: ['qr_code'] });
          } catch {
            nativeDetector = null;
          }
        }

        const tick = async (ts: number) => {
          if (!streamRef.current) return;
          if (connectionModeRef.current === 'revoked') {
            stopCamera();
            return;
          }
          // Adaptive 120ms frame interval (~8 FPS) keeps decoding instant while staying cool on low-end phones
          if (
            !enrollmentActiveRef.current &&
            ts - lastFrameTimeRef.current >= 120 &&
            videoRef.current &&
            canvasRef.current &&
            !busyScanRef.current
          ) {
            lastFrameTimeRef.current = ts;
            try {
              const code = await decodeQrFromVideoFrame(videoRef.current, canvasRef.current, nativeDetector);
              if (code && (connectionModeRef.current as ConnectionMode) !== 'revoked') {
                void handleDecodedPayloadRef.current(code);
              }
            } catch {}
          }
          rafRef.current = requestAnimationFrame(tick);
        };
        rafRef.current = requestAnimationFrame(tick);
      } catch (err: any) {
        setCameraError(
          err?.name === 'NotAllowedError'
            ? isBnRef.current
              ? 'ক্যামেরা অনুমতি পাওয়া যায়নি। ব্রাউজার সেটিংস থেকে ক্যামেরা Allow করুন।'
              : 'Camera permission denied. Allow camera access in browser settings.'
            : err?.message || (isBnRef.current ? 'ক্যামেরা চালু করা যায়নি।' : 'Unable to start camera.')
        );
      }
    },
    [facingMode, stopCamera, canUseLiveCamera]
  );

  // Auto-start continuous live camera once when device is trusted & secure context is available
  useEffect(() => {
    if (!bootLoaded || !canUseLiveCamera || cameraActive || autoCameraAttemptedRef.current) return;
    if (connectionMode === 'revoked') return;
    if (trustedSession || isAuthenticated) {
      autoCameraAttemptedRef.current = true;
      void startCamera('environment');
    }
  }, [bootLoaded, canUseLiveCamera, cameraActive, connectionMode, trustedSession, isAuthenticated, startCamera]);

  useEffect(() => {
    return () => stopCamera();
  }, [stopCamera]);

  const handleToggleTorch = async () => {
    try {
      const track = streamRef.current?.getVideoTracks()[0];
      if (!track) return;
      const next = !torchOn;
      await track.applyConstraints({ advanced: [{ torch: next } as any] });
      setTorchOn(next);
    } catch {}
  };

  const handleSwitchCamera = () => {
    const next = facingMode === 'environment' ? 'user' : 'environment';
    setFacingMode(next);
    if (cameraActive) {
      void startCamera(next);
    }
  };

  const handleForgetDevice = async () => {
    const msg = isBn
      ? 'এই ডিভাইসটি ভুলে যেতে চান? অসিঙ্কড হাজিরা থাকলে আগে সিঙ্ক করে নিন।'
      : 'Forget this paired scanner device? Make sure all pending attendance is synced first.';
    if (typeof window !== 'undefined' && !window.confirm(msg)) return;
    stopCamera();
    if (trustedSession) {
      await disconnectConnectedMobileSession(trustedSession, { forgetDevice: true });
    }
    setTrustedSession(null);
    setRosterCache(null);
    setPairingState('idle');
    setConnectionMode('offline');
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
            ? 'ছবিতে কোনো QR কোড শনাক্ত করা যায়নি। পরিষ্কার আলোতে কাছ থেকে ছবি তুলুন।'
            : 'No QR code detected in photo. Hold the camera closer in good lighting.'
        );
        return;
      }
      await handleDecodedPayload(decoded);
    } catch {
      setCameraError(isBn ? 'ছবি থেকে QR কোড পড়া যায়নি।' : 'Could not decode QR from captured photo.');
    } finally {
      setPhotoDecoding(false);
    }
  };

  const handleExportPendingMigration = async () => {
    try {
      const json = await exportPendingOutboxForMigration();
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `biddalok-pending-outbox-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      setMigrationMessage(isBn ? 'অসিঙ্কড আউটবক্স ব্যাকআপ ডাউনলোড হয়েছে।' : 'Pending outbox backup exported.');
    } catch (err: any) {
      setMigrationMessage(err?.message || 'Export failed');
    }
  };

  const handleImportPendingMigration = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const res = await importPendingOutboxForMigration(text);
      await refreshOutboxUi();
      setMigrationMessage(
        isBn
          ? `${toBengaliNumber(res.imported)}টি রেকর্ড পুনরুদ্ধার হয়েছে।`
          : `Imported ${res.imported} pending record(s).`
      );
      if (trustedSession) void triggerSync(trustedSession, false);
    } catch (err: any) {
      setMigrationMessage(err?.message || 'Import failed');
    }
  };

  const handleInstallPwa = async () => {
    if (!installPromptEvent) return;
    try {
      await installPromptEvent.prompt();
      setInstallPromptEvent(null);
    } catch {}
  };

  const activeInstTitle =
    trustedSession?.institutionName ||
    rosterCache?.institutionName ||
    (isBn ? institution?.nameBn || institution?.name : institution?.name || institution?.nameBn) ||
    'বিদ্যালোক';

  const statusBadge = (() => {
    if (connectionMode === 'revoked') {
      return { cls: 'text-rose-400', label: isBn ? 'বাতিল (Revoked)' : 'Revoked', icon: <XCircle className="w-3 h-3" /> };
    }
    if (connectionMode === 'syncing') {
      return { cls: 'text-sky-400', label: isBn ? 'সিঙ্ক হচ্ছে...' : 'Syncing...', icon: <RefreshCw className="w-3 h-3 animate-spin" /> };
    }
    if (connectionMode === 'reconnecting') {
      return { cls: 'text-amber-300', label: isBn ? 'পুনঃসংযোগ হচ্ছে...' : 'Reconnecting...', icon: <RefreshCw className="w-3 h-3 animate-spin" /> };
    }
    if (connectionMode === 'offline') {
      return { cls: 'text-amber-400', label: isBn ? 'অফলাইন (আউটবক্স চালু)' : 'Offline (Outbox Active)', icon: <WifiOff className="w-3 h-3" /> };
    }
    return { cls: 'text-emerald-400', label: isBn ? 'লাইভ সংযুক্ত' : 'Live', icon: <Wifi className="w-3 h-3" /> };
  })();

  const scannerReadinessLabel = cameraActive
    ? isBn
      ? 'অটো স্ক্যান চালু'
      : 'Auto-Scan Ready'
    : canUseLiveCamera
    ? isBn
      ? 'ক্যামেরা প্রস্তুত'
      : 'Camera Ready'
    : isBn
    ? 'HID / ফটো মোড'
    : 'HID / Photo Fallback';

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
      {/* Compact Header */}
      <header className="px-4 py-3 bg-slate-900 border-b border-slate-800 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-lg bg-emerald-600/20 border border-emerald-500/40 flex items-center justify-center shrink-0">
            <Smartphone className="w-4 h-4 text-emerald-400" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-bold truncate">{activeInstTitle}</div>
            <div className="text-[11px] text-slate-400 flex items-center gap-1.5 flex-wrap">
              <span className={`${statusBadge.cls} inline-flex items-center gap-1 font-semibold`}>
                {statusBadge.icon} {statusBadge.label}
              </span>
              <span>•</span>
              <span className="text-slate-300">{scannerReadinessLabel}</span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          {installPromptEvent && (
            <button
              type="button"
              onClick={handleInstallPwa}
              className="px-2.5 py-1.5 rounded-lg bg-emerald-600/25 border border-emerald-500/40 text-emerald-200 text-[11px] font-bold cursor-pointer"
            >
              {isBn ? 'ইনস্টল PWA' : 'Install PWA'}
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
        </div>
      </header>

      <main className="flex-1 max-w-xl w-full mx-auto p-3.5 space-y-3">
        {/* Live Metrics Strip */}
        {isTrustedMode && (
          <div className="grid grid-cols-4 gap-2 text-center">
            <div className="rounded-xl bg-slate-900 border border-slate-800 p-2">
              <div className="text-base font-bold text-slate-100">
                {isBn ? toBengaliNumber(outboxStats.totalCaptured) : outboxStats.totalCaptured}
              </div>
              <div className="text-[10px] text-slate-400">{isBn ? 'মোট স্ক্যান' : 'Captured'}</div>
            </div>
            <div className="rounded-xl bg-slate-900 border border-slate-800 p-2">
              <div className="text-base font-bold text-emerald-400">
                {isBn ? toBengaliNumber(outboxStats.hostConfirmedCount) : outboxStats.hostConfirmedCount}
              </div>
              <div className="text-[10px] text-slate-400">{isBn ? 'হোস্ট নিশ্চিত' : 'Confirmed'}</div>
            </div>
            <button
              type="button"
              onClick={() => void triggerSync(trustedSession, true)}
              className="rounded-xl bg-slate-900 border border-slate-800 p-2 cursor-pointer hover:border-amber-500/40"
            >
              <div className="text-base font-bold text-amber-300">
                {isBn
                  ? toBengaliNumber(outboxStats.pendingCount + outboxStats.syncingCount)
                  : outboxStats.pendingCount + outboxStats.syncingCount}
              </div>
              <div className="text-[10px] text-slate-400">{isBn ? 'সিঙ্ক বাকি' : 'Pending'}</div>
            </button>
            <button
              type="button"
              onClick={() => setShowReviewDrawer((v) => !v)}
              className="rounded-xl bg-slate-900 border border-slate-800 p-2 cursor-pointer hover:border-rose-500/40"
            >
              <div className="text-base font-bold text-rose-400">
                {isBn
                  ? toBengaliNumber(outboxStats.rejectedCount + outboxStats.conflictCount)
                  : outboxStats.rejectedCount + outboxStats.conflictCount}
              </div>
              <div className="text-[10px] text-slate-400">{isBn ? 'রিভিউ' : 'Review'}</div>
            </button>
          </div>
        )}

        {/* Sync Meta Row */}
        {isTrustedMode && (
          <div className="flex items-center justify-between text-[11px] text-slate-400 px-1">
            <span>
              {isBn ? 'সর্বশেষ সিঙ্ক: ' : 'Last sync: '}
              {lastSyncedAt
                ? new Date(lastSyncedAt).toLocaleTimeString(isBn ? 'bn-BD' : 'en-US', {
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit',
                  })
                : isBn
                ? 'এখনো হয়নি'
                : 'Not yet'}
              {rosterCache
                ? ` • ${isBn ? 'অফলাইন তালিকা' : 'Offline roster'}: ${
                    isBn
                      ? toBengaliNumber(rosterCache.students.length + rosterCache.staff.length)
                      : rosterCache.students.length + rosterCache.staff.length
                  }`
                : ''}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void triggerSync(trustedSession, true)}
                className="text-sky-300 hover:text-sky-200 font-semibold inline-flex items-center gap-1 cursor-pointer"
              >
                <RefreshCw className={`w-3 h-3 ${connectionMode === 'syncing' ? 'animate-spin' : ''}`} />
                {isBn ? 'সিঙ্ক' : 'Sync'}
              </button>
              <button
                type="button"
                onClick={() => setShowMigrationTools((v) => !v)}
                className="text-slate-400 hover:text-slate-200 font-semibold cursor-pointer"
              >
                {isBn ? 'টুলস' : 'Tools'}
              </button>
            </div>
          </div>
        )}

        {/* Explicit Storage Error Banner (Never Silently Ignored) */}
        {storageError && (
          <div className="rounded-xl bg-rose-600/20 border border-rose-500/50 p-3 text-xs text-rose-100 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
            <div>
              <div className="font-bold">
                {isBn ? 'লোকাল স্টোরেজ ত্রুটি — ডেটা সংরক্ষণ ব্যর্থ' : 'Local Storage Error — Capture Not Saved'}
              </div>
              <div className="text-[11px] text-rose-200/90 mt-0.5">{storageError}</div>
            </div>
          </div>
        )}

        {/* Pairing Status Banners */}
        {pairingState === 'pending_approval' && (
          <div className="rounded-xl bg-amber-500/15 border border-amber-500/40 p-4 text-center space-y-2">
            <ShieldCheck className="w-8 h-8 text-amber-400 mx-auto animate-pulse" />
            <div className="text-sm font-bold text-amber-100">
              {isBn ? 'ডেস্কটপ হোস্টের অনুমোদনের অপেক্ষায়...' : 'Waiting for Desktop Host Approval...'}
            </div>
            <p className="text-xs text-amber-200/80">
              {isBn
                ? 'কম্পিউটারের Attendance Studio স্ক্রিনে একবার অনুমোদন করলেই এই ডিভাইস স্থায়ীভাবে সংযুক্ত থাকবে।'
                : 'Approve once on Desktop Attendance Studio — this scanner will stay trusted across restarts.'}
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
                  ? 'ডেস্কটপ Attendance Studio → QR স্ক্যানার থেকে "নতুন পেয়ারিং QR" স্ক্যান করুন।'
                  : 'Scan a fresh pairing QR from Desktop Attendance Studio → QR Scanner.'}
              </div>
            </div>
          </div>
        )}

        {/* Authorized Mobile Face Enrollment (reuses the single camera stream; pauses QR & Face verification) */}
        {isTrustedMode && trustedSession && activeEnrollmentRequest ? (
          <MobileFaceEnrollmentBanner
            isBn={isBn}
            session={trustedSession}
            request={activeEnrollmentRequest}
            videoRef={videoRef}
            cameraActive={cameraActive}
            onStartCameraIfNeeded={() => void startCamera(facingMode)}
            onFinished={(outcome, msg) => {
              setActiveEnrollmentRequest(null);
              if (soundEnabled) playScannerTone(outcome === 'completed' ? 'ok' : 'error');
              triggerVibration(outcome === 'completed' ? 'ok' : 'error');
              const timeLabel = new Date().toLocaleTimeString(isBn ? 'bn-BD' : 'en-US', {
                hour: '2-digit',
                minute: '2-digit',
                second: '2-digit',
              });
              const entry: HistoryEntry = {
                id: generateMobileEventId('fenr'),
                time: timeLabel,
                status: outcome === 'completed' ? 'ok' : 'error',
                message: msg,
              };
              setLastResult(entry);
              setHistory((prev) => [entry, ...prev.slice(0, 24)]);
              if (outcome === 'completed') {
                void triggerSync(trustedSession, true);
              }
            }}
          />
        ) : isTrustedMode && rosterCache?.faceSettings?.enabled ? (
          <FaceModeScannerPanel
            isBn={isBn}
            faceSettings={rosterCache.faceSettings}
            templates={decryptedFaceTemplates}
            mode={faceMode}
            onModeChange={(nextMode) => {
              setFaceMode(nextMode);
              setPendingQrFaceTarget(null);
            }}
            videoRef={videoRef}
            cameraActive={cameraActive}
            pendingQrTarget={pendingQrFaceTarget}
            onClearQrTarget={() => setPendingQrFaceTarget(null)}
            resolveDisplayName={resolveMobileDisplayName}
            onFaceVerified={handleMobileFaceVerified}
          />
        ) : null}

        {/* Rejected / Conflicting Events Review Drawer */}
        {showReviewDrawer && (
          <div className="rounded-xl bg-slate-900 border border-rose-500/30 p-3 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-rose-200">
                {isBn ? 'বাতিল বা দ্বন্দ্বপূর্ণ স্ক্যান রিভিউ' : 'Rejected / Conflicting Events'}
              </span>
              <button
                type="button"
                onClick={() => setShowReviewDrawer(false)}
                className="text-[11px] text-slate-400 hover:text-white cursor-pointer"
              >
                {isBn ? 'বন্ধ' : 'Close'}
              </button>
            </div>
            {rejectedItems.length === 0 ? (
              <div className="text-xs text-slate-400 py-2">
                {isBn ? 'কোনো বাতিল বা দ্বন্দ্বপূর্ণ রেকর্ড নেই।' : 'No rejected or conflicting events.'}
              </div>
            ) : (
              <div className="space-y-1.5 max-h-48 overflow-y-auto">
                {rejectedItems.map((item) => (
                  <div
                    key={item.eventId}
                    className="rounded-lg bg-slate-950 border border-slate-800 px-2.5 py-2 flex items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-semibold truncate text-slate-100">
                        {item.identity?.displayName || item.qrPayload}
                      </div>
                      <div className="text-[11px] text-rose-300 truncate">{reasonToText(item.errorReason)}</div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={async () => {
                          await retryRejectedOutboxEvent(item.eventId);
                          await refreshOutboxUi();
                          if (trustedSession) void triggerSync(trustedSession, false);
                        }}
                        className="px-2 py-1 rounded bg-sky-600/20 text-sky-200 text-[11px] font-semibold cursor-pointer"
                      >
                        {isBn ? 'পুনরায়' : 'Retry'}
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          await dismissRejectedOutboxEvent(item.eventId);
                          await refreshOutboxUi();
                        }}
                        className="p-1 rounded bg-rose-600/20 text-rose-200 cursor-pointer"
                        aria-label="Dismiss"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Origin / Outbox Migration, Endpoint Recovery & Device Tools Drawer */}
        {showMigrationTools && (
          <div className="rounded-xl bg-slate-900 border border-slate-700 p-3 space-y-2.5 text-xs">
            <div className="flex items-center justify-between">
              <div className="font-bold text-slate-200">
                {isBn ? 'অফলাইন ডেটা সুরক্ষা ও হোস্ট রিকভারি' : 'Offline Outbox & Host Recovery'}
              </div>
              <span
                className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                  offlinePwaReady && rosterCache
                    ? 'bg-emerald-500/20 text-emerald-300'
                    : 'bg-amber-500/20 text-amber-200'
                }`}
              >
                {offlinePwaReady && rosterCache
                  ? isBn
                    ? 'অফলাইন PWA প্রস্তুত'
                    : 'Offline PWA Verified'
                  : isBn
                  ? 'ক্যাশ যাচাই বাকি'
                  : 'Cache Pending'}
              </span>
            </div>

            {isTrustedMode && (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  const clean = validateHostOrigin(hostRecoveryUrl);
                  if (!clean) {
                    setMigrationMessage(isBn ? 'সঠিক হোস্ট URL দিন (যেমন https://192.168.1.20:18443)' : 'Enter a valid host URL (e.g. https://192.168.1.20:18443)');
                    return;
                  }
                  const res = await triggerSync(undefined, true, clean);
                  setMigrationMessage(
                    res.ok
                      ? isBn
                        ? 'নতুন হোস্ট ঠিকানায় পুনঃসংযোগ সফল (সব পেন্ডিং ডেটা সুরক্ষিত)।'
                        : 'Reconnected on updated host endpoint (all pending records preserved).'
                      : isBn
                      ? 'এই ঠিকানায় হোস্ট পাওয়া যায়নি।'
                      : 'Could not reach host at that URL.'
                  );
                }}
                className="flex gap-1.5"
              >
                <input
                  type="text"
                  value={hostRecoveryUrl}
                  onChange={(e) => setHostRecoveryUrl(e.target.value)}
                  placeholder="https://192.168.1.x:18443"
                  className="flex-1 px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-[11px] font-mono text-slate-100"
                />
                <button
                  type="submit"
                  className="px-2.5 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-[11px] font-bold cursor-pointer"
                >
                  {isBn ? 'রিকানেক্ট' : 'Reconnect'}
                </button>
              </form>
            )}

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={handleExportPendingMigration}
                className="px-2.5 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-slate-200 inline-flex items-center gap-1 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                {isBn ? 'পেন্ডিং ব্যাকআপ' : 'Export Pending'}
              </button>
              <button
                type="button"
                onClick={() => migrationImportRef.current?.click()}
                className="px-2.5 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-slate-200 inline-flex items-center gap-1 cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5" />
                {isBn ? 'ব্যাকআপ ইমপোর্ট' : 'Import Pending'}
              </button>
              <input
                ref={migrationImportRef}
                type="file"
                accept="application/json"
                onChange={handleImportPendingMigration}
                className="hidden"
              />
              {isTrustedMode && (
                <button
                  type="button"
                  onClick={handleForgetDevice}
                  className="px-2.5 py-1.5 rounded-lg bg-rose-600/20 border border-rose-500/40 text-rose-200 cursor-pointer ml-auto"
                >
                  {isBn ? 'ডিভাইস মুছুন' : 'Forget Device'}
                </button>
              )}
            </div>
            {migrationMessage && <div className="text-[11px] text-emerald-300">{migrationMessage}</div>}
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

        {/* Emergency Fallback Native Photo Input */}
        <input
          ref={photoInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          onChange={handlePhotoFileSelected}
          className="hidden"
        />

        {/* Continuous Auto Camera Viewfinder */}
        <div className="relative rounded-2xl overflow-hidden bg-slate-900 border border-slate-800 aspect-[4/3] flex items-center justify-center">
          <video ref={videoRef} playsInline muted className={`w-full h-full object-cover ${cameraActive ? '' : 'hidden'}`} />
          <canvas ref={canvasRef} className="hidden" />

          {!cameraActive && (
            <div className="text-center p-5 space-y-3">
              <Camera className="w-10 h-10 text-slate-500 mx-auto" />
              <div className="text-xs text-slate-300 max-w-sm mx-auto">
                {canUseLiveCamera
                  ? isBn
                    ? 'একটানা স্বয়ংক্রিয় QR স্ক্যানিং চালু করুন — প্রতিটি কার্ড ধরলেই স্বয়ংক্রিয়ভাবে হাজিরা হবে।'
                    : 'Start continuous auto QR scanning — present ID cards back-to-back with zero button taps.'
                  : isBn
                  ? 'নিরাপদ HTTPS ছাড়া মোবাইল ব্রাউজার লাইভ ক্যামেরা বন্ধ রাখে। একটানা অটো স্ক্যানের জন্য ডেস্কটপে একবার বিশ্বস্ত HTTPS সেটআপ করুন, অথবা জরুরি ফটো/HID স্ক্যানার ব্যবহার করুন।'
                  : 'Mobile browsers require trusted HTTPS for continuous live camera. Complete the one-time HTTPS setup on desktop for continuous scanning, or use the optional Photo Fallback / USB-Bluetooth HID scanner below.'}
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2">
                {canUseLiveCamera && (
                  <button
                    type="button"
                    onClick={() => void startCamera('environment')}
                    className="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold inline-flex items-center gap-2 cursor-pointer"
                  >
                    <Camera className="w-4 h-4" />
                    <span>{isBn ? 'অটো ক্যামেরা চালু করুন' : 'Start Auto Camera'}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => photoInputRef.current?.click()}
                  disabled={photoDecoding}
                  className="px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-semibold inline-flex items-center gap-2 cursor-pointer disabled:opacity-60"
                >
                  <ImageIcon className="w-4 h-4" />
                  <span>
                    {photoDecoding
                      ? isBn
                        ? 'QR পড়া হচ্ছে...'
                        : 'Decoding...'
                      : isBn
                      ? 'জরুরি ফটো ফলব্যাক'
                      : 'Emergency Photo Fallback'}
                  </span>
                </button>
              </div>
            </div>
          )}

          {cameraActive && (
            <>
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <div className="w-56 h-56 rounded-2xl border-2 border-emerald-400/90 shadow-[0_0_0_9999px_rgba(2,6,23,0.45)]" />
              </div>
              <div className="absolute bottom-3 inset-x-3 flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={handleSwitchCamera}
                    className="p-2.5 rounded-xl bg-slate-900/85 border border-slate-700 text-white cursor-pointer"
                    title={isBn ? 'ক্যামেরা পরিবর্তন' : 'Switch Camera'}
                  >
                    <SwitchCamera className="w-4 h-4" />
                  </button>
                  {torchSupported && (
                    <button
                      type="button"
                      onClick={handleToggleTorch}
                      className={`p-2.5 rounded-xl border cursor-pointer ${
                        torchOn
                          ? 'bg-amber-500 border-amber-400 text-slate-950'
                          : 'bg-slate-900/85 border-slate-700 text-white'
                      }`}
                      title={isBn ? 'টর্চলাইট' : 'Flashlight'}
                    >
                      <Flashlight className="w-4 h-4" />
                    </button>
                  )}
                </div>
                <button
                  type="button"
                  onClick={stopCamera}
                  className="px-3 py-2 rounded-xl bg-rose-600/90 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <CameraOff className="w-4 h-4" />
                  {isBn ? 'বন্ধ করুন' : 'Stop'}
                </button>
              </div>
            </>
          )}
        </div>

        {cameraError && (
          <div className="rounded-xl bg-rose-500/15 border border-rose-500/40 px-3 py-2 text-xs text-rose-200 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 text-rose-400" />
            <span>{cameraError}</span>
          </div>
        )}

        {/* Latest Scan Feedback Card */}
        {lastResult && (
          <div
            className={`rounded-2xl p-3.5 border flex items-center gap-3 ${
              lastResult.status === 'ok'
                ? 'bg-emerald-500/15 border-emerald-500/40'
                : lastResult.status === 'duplicate' || lastResult.status === 'queued'
                ? 'bg-amber-500/15 border-amber-500/40'
                : 'bg-rose-500/15 border-rose-500/40'
            }`}
          >
            <div className="w-12 h-12 rounded-xl bg-slate-800 border border-slate-700 overflow-hidden flex items-center justify-center shrink-0">
              {lastResult.identity?.photo ? (
                <img src={lastResult.identity.photo} alt="" className="w-full h-full object-cover" />
              ) : lastResult.status === 'ok' ? (
                <CheckCircle2 className="w-6 h-6 text-emerald-400" />
              ) : lastResult.status === 'error' ? (
                <XCircle className="w-6 h-6 text-rose-400" />
              ) : (
                <CloudOff className="w-6 h-6 text-amber-400" />
              )}
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-sm font-bold truncate">
                {lastResult.identity?.displayName || (isBn ? 'স্ক্যান ফলাফল' : 'Scan Feedback')}
              </div>
              {lastResult.identity && (
                <div className="text-[11px] text-slate-300 truncate">
                  {lastResult.identity.personType === 'student'
                    ? `${lastResult.identity.className || ''}${lastResult.identity.sectionName ? ` (${lastResult.identity.sectionName})` : ''} • ${isBn ? 'রোল' : 'Roll'}: ${lastResult.identity.code}`
                    : `${lastResult.identity.designation || (isBn ? 'শিক্ষক/স্টাফ' : 'Staff')} • ${lastResult.identity.code}`}
                </div>
              )}
              <div className="text-xs font-medium mt-0.5 text-slate-200">{lastResult.message}</div>
            </div>
            <div className="text-[11px] font-mono text-slate-400 shrink-0">{lastResult.time}</div>
          </div>
        )}

        {/* Manual / USB-Bluetooth HID Entry */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!manualInput.trim()) return;
            const val = manualInput;
            setManualInput('');
            void handleDecodedPayload(val);
          }}
          className="flex gap-2"
        >
          <div className="relative flex-1">
            <Keyboard className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={manualInput}
              onChange={(e) => setManualInput(e.target.value)}
              placeholder={
                isBn
                  ? 'ম্যানুয়াল আইডি / USB-Bluetooth QR স্ক্যান...'
                  : 'Manual ID / USB-Bluetooth HID QR...'
              }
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

        {/* Recent Scans */}
        {history.length > 0 && (
          <div className="rounded-2xl bg-slate-900 border border-slate-800 p-3 space-y-2">
            <div className="flex items-center justify-between text-xs font-bold text-slate-300">
              <span className="inline-flex items-center gap-1.5">
                <UserCheck className="w-3.5 h-3.5 text-emerald-400" />
                {isBn ? 'সাম্প্রতিক স্ক্যান' : 'Recent Scans'}
              </span>
              <span className="text-[11px] font-normal text-slate-500">
                {isBn ? toBengaliNumber(history.length) : history.length}
              </span>
            </div>
            <div className="divide-y divide-slate-800/80 max-h-56 overflow-y-auto">
              {history.map((h) => (
                <div key={h.id} className="py-2 flex items-center justify-between gap-2 text-xs">
                  <div className="min-w-0">
                    <div className="font-semibold truncate text-slate-100">
                      {h.identity?.displayName || h.message}
                    </div>
                    <div className="text-[11px] text-slate-400 truncate">{h.message}</div>
                  </div>
                  <span
                    className={`px-2 py-0.5 rounded text-[10px] font-bold shrink-0 ${
                      h.status === 'ok'
                        ? 'bg-emerald-500/20 text-emerald-300'
                        : h.status === 'duplicate' || h.status === 'queued'
                        ? 'bg-amber-500/20 text-amber-300'
                        : 'bg-rose-500/20 text-rose-300'
                    }`}
                  >
                    {h.time}
                  </span>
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
