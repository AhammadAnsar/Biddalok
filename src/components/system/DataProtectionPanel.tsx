import React, { useEffect, useState, useCallback } from 'react';
import {
  FolderOpen,
  ShieldCheck,
  HardDrive,
  Cloud,
  CheckCircle2,
  AlertTriangle,
  Key,
  RefreshCw,
  Trash2,
  Lock,
  RotateCcw,
  LogIn,
} from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import { checkPermission } from '../../security/guard';
import { executeCommand } from '../../store/commandBridge';
import {
  collectLiveInstitutionPayload,
  validateBackupArchive,
  restoreInstitutionFromBackup,
} from '../../services/backupService';
import { encryptBackupPayload as encryptCanonicalBdlk } from '../../security/backupCrypto';
import {
  getLocalFolderBackupStatus,
  selectLocalBackupFolder,
  clearLocalBackupFolder,
  writeVerifiedLocalFolderBackup,
  readVerifiedLocalFolderBackup,
  LocalFolderBackupStatus,
} from '../../services/localFolderBackupService';
import {
  fetchDriveStorageQuota,
  uploadVerifiedDriveBackup,
  downloadVerifiedDriveBackup,
  DriveQuotaInfo,
  GOOGLE_DRIVE_MINIMAL_SCOPE,
} from '../../services/googleDriveBackupService';
import { toast } from '../../utils/toast';
import { APP_VERSION } from '../../version';

const DEVICE_ID_SETTING_KEY = 'biddalok_device_id_v1';
const DRIVE_META_SETTING_KEY = 'biddalok_drive_backup_meta_v1';

interface PersistedDriveMeta {
  lastVerifiedAt: string | null;
  lastFileId: string | null;
  lastSha256: string | null;
  lastGeneration: string | null;
}

async function resolveOrCreateDeviceId(): Promise<string> {
  try {
    const rows = await executeCommand<Array<{ key: string; value: string }>>('getAll', 'system_settings');
    const existing = rows?.find((r) => r.key === DEVICE_ID_SETTING_KEY)?.value;
    if (existing && existing.trim().length >= 8) return existing.trim();
  } catch {
    // ignore and generate below
  }
  const generated =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? `dev_${crypto.randomUUID()}`
      : `dev_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  try {
    await executeCommand('insertOrReplace', 'system_settings', {
      key: DEVICE_ID_SETTING_KEY,
      value: generated,
    });
  } catch {
    // non-fatal if read-only role
  }
  return generated;
}

export const DataProtectionPanel: React.FC = () => {
  const { language, institution } = useAppStore();
  const isBn = language === 'bn';
  const canExportBackup = checkPermission('backup:export');
  const canRestoreBackup = checkPermission('backup:import');

  const [deviceId, setDeviceId] = useState<string>('');
  const [folderStatus, setFolderStatus] = useState<LocalFolderBackupStatus | null>(null);
  const [passphrase, setPassphrase] = useState('');
  const [isBackingUpFolder, setIsBackingUpFolder] = useState(false);
  const [isRestoringFolder, setIsRestoringFolder] = useState(false);

  // Optional user-owned Google Drive OAuth session token (kept in memory only, never persisted)
  const [driveToken, setDriveToken] = useState('');
  const [driveQuota, setDriveQuota] = useState<DriveQuotaInfo | null>(null);
  const [driveMeta, setDriveMeta] = useState<PersistedDriveMeta>({
    lastVerifiedAt: null,
    lastFileId: null,
    lastSha256: null,
    lastGeneration: null,
  });
  const [driveError, setDriveError] = useState<string | null>(null);
  const [isBackingUpDrive, setIsBackingUpDrive] = useState(false);
  const [isRestoringDrive, setIsRestoringDrive] = useState(false);

  const googleClientId = (import.meta as any)?.env?.VITE_GOOGLE_DRIVE_CLIENT_ID || '';

  const refreshFolderStatus = useCallback(async () => {
    const st = await getLocalFolderBackupStatus();
    setFolderStatus(st);
  }, []);

  const loadPersistedMetadata = useCallback(async () => {
    const devId = await resolveOrCreateDeviceId();
    setDeviceId(devId);
    try {
      const rows = await executeCommand<Array<{ key: string; value: string }>>('getAll', 'system_settings');
      const rawMeta = rows?.find((r) => r.key === DRIVE_META_SETTING_KEY)?.value;
      if (rawMeta) {
        const parsed = JSON.parse(rawMeta);
        if (parsed && typeof parsed === 'object') {
          setDriveMeta({
            lastVerifiedAt: parsed.lastVerifiedAt || null,
            lastFileId: parsed.lastFileId || null,
            lastSha256: parsed.lastSha256 || null,
            lastGeneration: parsed.lastGeneration || null,
          });
        }
      }
    } catch {
      // ignore if unavailable
    }
  }, []);

  useEffect(() => {
    refreshFolderStatus();
    loadPersistedMetadata();
  }, [refreshFolderStatus, loadPersistedMetadata]);

  if (!canExportBackup) return null;

  const instId = institution?.id || institution?.eiin || 'local_institution';

  const persistDriveMeta = async (next: PersistedDriveMeta) => {
    setDriveMeta(next);
    try {
      await executeCommand('insertOrReplace', 'system_settings', {
        key: DRIVE_META_SETTING_KEY,
        value: JSON.stringify(next),
      });
    } catch {
      // ignore non-fatal metadata write error
    }
  };

  const handleSelectFolder = async () => {
    const res = await selectLocalBackupFolder();
    if (res.success) {
      toast.success(
        isBn
          ? `ব্যাকআপ ফোল্ডার নির্বাচিত হয়েছে: ${res.folderName}`
          : `Backup folder selected: ${res.folderName}`
      );
      await refreshFolderStatus();
    } else if (res.error) {
      toast.error(res.error);
    }
  };

  const handleDisconnectFolder = async () => {
    await clearLocalBackupFolder();
    await refreshFolderStatus();
    toast.success(
      isBn ? 'লোকাল ফোল্ডার সংযোগ বিচ্ছিন্ন করা হয়েছে।' : 'Local backup folder disconnected.'
    );
  };

  const handleRunLocalFolderBackup = async () => {
    if (passphrase.trim().length < 8) {
      toast.error(
        isBn
          ? 'রিকাভারি পাসফ্রেজ কমপক্ষে ৮ অক্ষরের হতে হবে।'
          : 'Recovery passphrase must be at least 8 characters.'
      );
      return;
    }
    setIsBackingUpFolder(true);
    try {
      // Canonical complete institution payload (all 70+ Dexie/SQLite tables, settings, credentials, media & blobs)
      const { payload } = await collectLiveInstitutionPayload();
      const res = await writeVerifiedLocalFolderBackup({
        institutionId: instId,
        schemaVersion: 21,
        appVersion: APP_VERSION,
        payload: payload as unknown as Record<string, unknown>,
        passphrase,
        recordCounts: {
          students: Array.isArray(payload.students) ? payload.students.length : 0,
          staff: Array.isArray(payload.staff) ? payload.staff.length : 0,
          examResults: Array.isArray(payload.examResults) ? payload.examResults.length : 0,
        },
      });
      if (res.success) {
        toast.success(
          isBn
            ? 'সম্পূর্ণ এনক্রিপ্টেড লোকাল ফোল্ডার ব্যাকআপ সফল ও রিড-ব্যাক যাচাই সম্পন্ন হয়েছে।'
            : 'Complete encrypted local folder backup written and read-back verified.'
        );
      } else {
        toast.error(res.error || (isBn ? 'ব্যাকআপ ব্যর্থ হয়েছে।' : 'Backup failed.'));
      }
      await refreshFolderStatus();
    } catch (err: any) {
      toast.error(err?.message || (isBn ? 'ব্যাকআপ ব্যর্থ হয়েছে।' : 'Backup failed.'));
    } finally {
      setIsBackingUpFolder(false);
    }
  };

  const applyCanonicalRestoredPayload = async (
    rawPayload: Record<string, unknown>,
    sourceLabel: string
  ) => {
    if (!canRestoreBackup) {
      toast.error(
        isBn ? 'ব্যাকআপ রিস্টোর করার অনুমতি আপনার নেই।' : 'You do not have permission to restore backups.'
      );
      return;
    }
    // Wrap verified canonical payload into standard .bdlk envelope, validate dry-run, and restore via canonical restoreInstitutionFromBackup
    const { serialized: canonicalBdlk } = await encryptCanonicalBdlk(
      rawPayload as any,
      {
        appVersion: APP_VERSION,
        schemaVersion: 21,
        timestamp: new Date().toISOString(),
        platform: 'web',
        institutionId: instId,
        institutionName: institution?.name || 'Biddalok Institution',
        eiin: institution?.eiin || '',
        totalRecords: 0,
        recordCounts: {},
      } as any,
      passphrase
    );
    const validation = await validateBackupArchive(canonicalBdlk, passphrase);
    if (!validation.isValid) {
      toast.error(
        validation.errors?.[0] || (isBn ? 'ব্যাকআপ আর্কাইভ যাচাইকরণ ব্যর্থ হয়েছে।' : 'Backup archive validation failed.')
      );
      return;
    }
    const result = await restoreInstitutionFromBackup(validation, {
      mergePolicy: 'replace',
      createEmergencyBackupFirst: true,
      emergencyBackupPassword: passphrase,
    });
    if (result.success) {
      toast.success(
        isBn
          ? `${sourceLabel} থেকে সম্পূর্ণ প্রতিষ্ঠানের ডেটা সফলভাবে রিস্টোর হয়েছে।`
          : `Complete institution data restored successfully from ${sourceLabel}.`
      );
    } else {
      toast.error(
        result.error || (isBn ? 'রিস্টোর প্রক্রিয়া ব্যর্থ হয়েছে।' : 'Restore process failed.')
      );
    }
  };

  const handleRestoreFromLocalFolder = async () => {
    if (!canRestoreBackup) {
      toast.error(
        isBn ? 'ব্যাকআপ রিস্টোর করার অনুমতি আপনার নেই।' : 'You do not have permission to restore backups.'
      );
      return;
    }
    if (passphrase.trim().length < 8) {
      toast.error(
        isBn
          ? 'রিস্টোরের জন্য সঠিক রিকাভারি পাসফ্রেজ (কমপক্ষে ৮ অক্ষর) দিন।'
          : 'Enter the recovery passphrase (at least 8 characters) to restore.'
      );
      return;
    }
    if (
      !window.confirm(
        isBn
          ? 'লোকাল ফোল্ডারের সর্বশেষ যাচাইকৃত ব্যাকআপ থেকে সম্পূর্ণ ডেটা রিস্টোর করতে চান? বর্তমান ডেটার একটি সেফটি স্ন্যাপশট আগে সংরক্ষিত হবে।'
          : 'Restore complete institution data from the latest verified local folder snapshot? A safety snapshot will be created first.'
      )
    ) {
      return;
    }
    setIsRestoringFolder(true);
    try {
      const readRes = await readVerifiedLocalFolderBackup({
        institutionId: instId,
        passphrase,
      });
      if (!readRes.success || !readRes.payload) {
        toast.error(readRes.error || (isBn ? 'লোকাল ব্যাকআপ ডিক্রিপ্ট ব্যর্থ হয়েছে।' : 'Local backup decrypt failed.'));
        return;
      }
      await applyCanonicalRestoredPayload(
        readRes.payload,
        isBn ? 'লোকাল ফোল্ডার' : 'Local Folder'
      );
    } catch (err: any) {
      toast.error(err?.message || (isBn ? 'রিস্টোর ব্যর্থ হয়েছে।' : 'Restore failed.'));
    } finally {
      setIsRestoringFolder(false);
    }
  };

  const handleGoogleSignIn = () => {
    setDriveError(null);
    const googleApi = (window as any)?.google?.accounts?.oauth2;
    if (!googleClientId || !googleApi?.initTokenClient) {
      const msg = isBn
        ? 'এই বিল্ডে Google OAuth Client ID (VITE_GOOGLE_DRIVE_CLIENT_ID) কনফিগার করা নেই। লোকাল ফোল্ডার ব্যাকআপ ব্যবহার করুন অথবা অ্যাডভান্সড সেকশন দেখুন।'
        : 'Google OAuth Client ID (VITE_GOOGLE_DRIVE_CLIENT_ID) is not configured in this build. Use Local Folder backup or see Advanced options.';
      setDriveError(msg);
      toast.error(msg);
      return;
    }
    const tokenClient = googleApi.initTokenClient({
      client_id: googleClientId,
      scope: GOOGLE_DRIVE_MINIMAL_SCOPE,
      callback: (resp: any) => {
        if (resp?.access_token) {
          setDriveToken(resp.access_token);
          toast.success(
            isBn ? 'Google Drive সংযুক্ত হয়েছে।' : 'Signed in to Google Drive.'
          );
          fetchDriveStorageQuota(resp.access_token).then((q) => {
            if (q.success && q.quota) setDriveQuota(q.quota);
          });
        } else {
          setDriveError(resp?.error || 'Google OAuth cancelled.');
        }
      },
    });
    tokenClient.requestAccessToken({ prompt: 'consent' });
  };

  const handleCheckDriveQuota = async () => {
    setDriveError(null);
    const res = await fetchDriveStorageQuota(driveToken.trim());
    if (res.success && res.quota) {
      setDriveQuota(res.quota);
      toast.success(
        isBn ? 'Google Drive স্টোরেজ কোটা যাচাই হয়েছে।' : 'Google Drive storage quota verified.'
      );
    } else {
      setDriveQuota(null);
      setDriveError(res.error || 'Quota check failed.');
      toast.error(res.error || 'Quota check failed.');
    }
  };

  const handleRunDriveBackup = async () => {
    if (passphrase.trim().length < 8) {
      toast.error(
        isBn
          ? 'রিকাভারি পাসফ্রেজ কমপক্ষে ৮ অক্ষরের হতে হবে।'
          : 'Recovery passphrase must be at least 8 characters.'
      );
      return;
    }
    if (!driveToken.trim()) {
      toast.error(
        isBn ? 'আগে Google Drive-এ সাইন ইন করুন।' : 'Please sign in to Google Drive first.'
      );
      return;
    }
    setIsBackingUpDrive(true);
    setDriveError(null);
    try {
      const { payload } = await collectLiveInstitutionPayload();
      const activeDeviceId = deviceId || (await resolveOrCreateDeviceId());
      const res = await uploadVerifiedDriveBackup({
        accessToken: driveToken.trim(),
        institutionId: instId,
        deviceId: activeDeviceId,
        schemaVersion: 21,
        appVersion: APP_VERSION,
        payload: payload as unknown as Record<string, unknown>,
        passphrase,
      });
      if (res.success && res.entry) {
        await persistDriveMeta({
          lastVerifiedAt: res.entry.createdAt,
          lastFileId: res.entry.fileId,
          lastSha256: res.entry.sha256,
          lastGeneration: res.entry.generation,
        });
        toast.success(
          isBn
            ? 'সম্পূর্ণ AES-256-GCM এনক্রিপ্টেড ব্যাকআপ Google Drive-এ আপলোড ও রিড-ব্যাক যাচাই সম্পন্ন হয়েছে।'
            : 'Complete encrypted backup uploaded to Google Drive and read-back verified.'
        );
        await handleCheckDriveQuota();
      } else {
        setDriveError(res.error || 'Drive backup failed.');
        toast.error(res.error || 'Drive backup failed.');
      }
    } catch (err: any) {
      const msg = err?.message || 'Drive backup failed.';
      setDriveError(msg);
      toast.error(msg);
    } finally {
      setIsBackingUpDrive(false);
    }
  };

  const handleRestoreFromDrive = async () => {
    if (!canRestoreBackup) {
      toast.error(
        isBn ? 'ব্যাকআপ রিস্টোর করার অনুমতি আপনার নেই।' : 'You do not have permission to restore backups.'
      );
      return;
    }
    if (!driveToken.trim() || !driveMeta.lastFileId) {
      toast.error(
        isBn
          ? 'রিস্টোরের জন্য Google Drive সাইন-ইন ও একটি যাচাইকৃত স্ন্যাপশট প্রয়োজন।'
          : 'Sign in to Google Drive and ensure a verified snapshot exists before restoring.'
      );
      return;
    }
    if (passphrase.trim().length < 8) {
      toast.error(
        isBn
          ? 'রিস্টোরের জন্য সঠিক রিকাভারি পাসফ্রেজ (কমপক্ষে ৮ অক্ষর) দিন।'
          : 'Enter the recovery passphrase (at least 8 characters) to restore.'
      );
      return;
    }
    if (
      !window.confirm(
        isBn
          ? 'Google Drive-এর সর্বশেষ যাচাইকৃত ব্যাকআপ থেকে সম্পূর্ণ ডেটা রিস্টোর করতে চান?'
          : 'Restore complete institution data from the latest verified Google Drive backup?'
      )
    ) {
      return;
    }
    setIsRestoringDrive(true);
    setDriveError(null);
    try {
      const dlRes = await downloadVerifiedDriveBackup({
        accessToken: driveToken.trim(),
        institutionId: instId,
        passphrase,
        fileId: driveMeta.lastFileId,
        expectedSha256: driveMeta.lastSha256 || undefined,
      });
      if (!dlRes.success || !dlRes.payload) {
        setDriveError(dlRes.error || 'Drive download/decrypt failed.');
        toast.error(dlRes.error || 'Drive download/decrypt failed.');
        return;
      }
      await applyCanonicalRestoredPayload(dlRes.payload, 'Google Drive');
    } catch (err: any) {
      setDriveError(err?.message || 'Drive restore failed.');
      toast.error(err?.message || 'Drive restore failed.');
    } finally {
      setIsRestoringDrive(false);
    }
  };

  const formatBytes = (bytes: number) => {
    if (!bytes) return '0 B';
    const gb = bytes / (1024 * 1024 * 1024);
    if (gb >= 1) return `${gb.toFixed(2)} GB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };

  return (
    <div className="bg-white rounded-2xl border border-slate-200 shadow-xs p-5 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
        <div>
          <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
            <ShieldCheck className="w-5 h-5 text-emerald-600" />
            <span>
              {isBn
                ? 'ডাটা সুরক্ষা — সম্পূর্ণ লোকাল ফোল্ডার ও ঐচ্ছিক Google Drive ব্যাকআপ/রিস্টোর'
                : 'Data Protection — Complete Local Folder & Optional Google Drive Backup/Restore'}
            </span>
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            {isBn
              ? 'সম্পূর্ণ ডেটাবেস (শিক্ষার্থী, অর্থ, পরীক্ষা, সেটিংস ও সংযুক্তি) AES-256-GCM এনক্রিপ্ট করে সংরক্ষণ ও যাচাইকৃত রিস্টোর।'
              : 'Full canonical database (students, finance, exams, settings & attachments) with AES-256-GCM encryption and verified restore.'}
          </p>
        </div>
        {deviceId && (
          <span className="text-[11px] font-mono text-slate-400">
            {isBn ? 'ডিভাইস:' : 'Device:'} {deviceId.slice(0, 14)}
          </span>
        )}
      </div>

      {/* Shared Recovery Passphrase */}
      <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 flex flex-col sm:flex-row sm:items-center gap-3">
        <div className="flex items-center gap-2 text-xs font-bold text-slate-700 shrink-0">
          <Key className="w-4 h-4 text-amber-600" />
          <span>{isBn ? 'রিকাভারি পাসফ্রেজ (AES-256-GCM):' : 'Recovery Passphrase (AES-256-GCM):'}</span>
        </div>
        <input
          type="password"
          value={passphrase}
          onChange={(e) => setPassphrase(e.target.value)}
          placeholder={isBn ? 'কমপক্ষে ৮ অক্ষরের শক্তিশালী পাসফ্রেজ দিন...' : 'Enter strong passphrase (min 8 chars)...'}
          className="flex-1 bg-white border border-slate-300 rounded-lg px-3 py-1.5 text-sm focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none"
        />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* 1. Local Folder Backup & Restore */}
        <div className="border border-slate-200 rounded-xl p-4 space-y-3 bg-slate-50/40">
          <div className="flex items-center justify-between">
            <h4 className="text-sm font-bold text-slate-800 flex items-center gap-2">
              <HardDrive className="w-4 h-4 text-indigo-600" />
              <span>{isBn ? '১. লোকাল ফোল্ডার ব্যাকআপ (অফলাইন)' : '1. Local Folder Backup (Offline)'}</span>
            </h4>
            {folderStatus?.configured ? (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-100 text-emerald-800">
                <CheckCircle2 className="w-3 h-3" />
                {isBn ? 'সংযুক্ত' : 'Connected'}
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-100 text-amber-800">
                <AlertTriangle className="w-3 h-3" />
                {isBn ? 'ফোল্ডার নির্বাচিত নয়' : 'Not Configured'}
              </span>
            )}
          </div>

          <div className="text-xs text-slate-600 space-y-1">
            {folderStatus?.folderName && (
              <p>
                {isBn ? 'নির্বাচিত ফোল্ডার:' : 'Folder:'} <strong>{folderStatus.folderName}</strong> (
                {isBn ? `স্ন্যাপশট: ${folderStatus.snapshotCount}` : `Snapshots: ${folderStatus.snapshotCount}`})
              </p>
            )}
            {folderStatus?.lastVerifiedAt && (
              <p className="text-emerald-700">
                {isBn ? 'সর্বশেষ যাচাইকৃত ব্যাকআপ:' : 'Last Verified:'}{' '}
                {new Date(folderStatus.lastVerifiedAt).toLocaleString(isBn ? 'bn-BD' : 'en-GB')}
              </p>
            )}
            {folderStatus?.lastError && (
              <p className="text-rose-600 font-medium">{folderStatus.lastError}</p>
            )}
            {!folderStatus?.supported && (
              <p className="text-amber-700">
                {isBn
                  ? 'এই ব্রাউজারে File System Access API নেই; নিচের ম্যানুয়াল .bdlk এক্সপোর্ট ব্যবহার করুন।'
                  : 'File System Access API is unavailable in this browser; use manual .bdlk export below.'}
              </p>
            )}
          </div>

          <div className="flex flex-wrap gap-2 pt-1">
            <button
              type="button"
              onClick={handleSelectFolder}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-semibold transition"
            >
              <FolderOpen className="w-3.5 h-3.5" />
              <span>{isBn ? 'ফোল্ডার নির্বাচন করুন' : 'Choose Folder'}</span>
            </button>
            <button
              type="button"
              onClick={handleRunLocalFolderBackup}
              disabled={isBackingUpFolder || !folderStatus?.configured}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-semibold transition"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isBackingUpFolder ? 'animate-spin' : ''}`} />
              <span>{isBn ? 'এখনই ব্যাকআপ ও যাচাই করুন' : 'Backup & Verify Now'}</span>
            </button>
            {canRestoreBackup && folderStatus?.configured && (
              <button
                type="button"
                onClick={handleRestoreFromLocalFolder}
                disabled={isRestoringFolder}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-semibold transition"
              >
                <RotateCcw className={`w-3.5 h-3.5 ${isRestoringFolder ? 'animate-spin' : ''}`} />
                <span>{isBn ? 'রিস্টোর করুন' : 'Restore'}</span>
              </button>
            )}
            {folderStatus?.configured && (
              <button
                type="button"
                onClick={handleDisconnectFolder}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-semibold transition"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{isBn ? 'সংযোগ বিচ্ছিন্ন' : 'Disconnect'}</span>
              </button>
            )}
          </div>
        </div>

        {/* 2. Optional User-Owned Google Drive Backup & Restore */}
        <div className="border border-slate-200 rounded-xl p-4 space-y-3 bg-slate-50/40">
          <div className="flex items-center justify-between">
            <h4 className="text-sm font-bold text-slate-800 flex items-center gap-2">
              <Cloud className="w-4 h-4 text-sky-600" />
              <span>{isBn ? '২. ঐচ্ছিক Google Drive ব্যাকআপ (নিজস্ব ড্রাইভ)' : '2. Optional Google Drive Backup'}</span>
            </h4>
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-sky-100 text-sky-800">
              <Lock className="w-3 h-3" />
              {isBn ? 'এন্ড-টু-এন্ড এনক্রিপ্টেড' : 'E2E Encrypted'}
            </span>
          </div>

          <p className="text-[11px] text-slate-500">
            {isBn
              ? `ন্যূনতম স্কোপ (${GOOGLE_DRIVE_MINIMAL_SCOPE}): শুধুমাত্র বিদ্যালোক-তৈরি এনক্রিপ্টেড ফাইল অ্যাক্সেস করে।`
              : `Minimal scope (${GOOGLE_DRIVE_MINIMAL_SCOPE}): accesses only Biddalok-created encrypted files.`}
          </p>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={handleGoogleSignIn}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-semibold transition"
            >
              <LogIn className="w-3.5 h-3.5 text-sky-600" />
              <span>
                {driveToken
                  ? isBn ? 'Google Drive সংযুক্ত (পুনরায় সংযুক্ত করুন)' : 'Google Drive Connected (Reconnect)'
                  : isBn ? 'Google Drive-এ সাইন ইন করুন' : 'Sign in with Google Drive'}
              </span>
            </button>
            {driveToken && (
              <button
                type="button"
                onClick={handleCheckDriveQuota}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-semibold transition"
              >
                <span>{isBn ? 'কোটা যাচাই' : 'Check Quota'}</span>
              </button>
            )}
          </div>

          {driveQuota && (
            <div className="text-xs bg-white border border-slate-200 rounded-lg px-3 py-2 flex items-center justify-between">
              <span className="text-slate-600">
                {isBn ? 'ব্যবহৃত:' : 'Used:'} <strong>{formatBytes(driveQuota.usageBytes)}</strong> /{' '}
                {formatBytes(driveQuota.limitBytes)} ({driveQuota.usagePercent}%)
              </span>
              {driveQuota.usagePercent >= 80 && (
                <span className="text-amber-700 font-bold">
                  {isBn ? 'স্টোরেজ সতর্কতা' : 'Storage Warning'}
                </span>
              )}
            </div>
          )}

          {driveMeta.lastVerifiedAt && (
            <p className="text-xs text-emerald-700">
              {isBn ? 'সর্বশেষ যাচাইকৃত ড্রাইভ ব্যাকআপ:' : 'Last Verified Drive Backup:'}{' '}
              {new Date(driveMeta.lastVerifiedAt).toLocaleString(isBn ? 'bn-BD' : 'en-GB')}
            </p>
          )}
          {driveError && <p className="text-xs text-rose-600 font-medium">{driveError}</p>}

          <div className="flex flex-wrap gap-2 pt-1">
            <button
              type="button"
              onClick={handleRunDriveBackup}
              disabled={isBackingUpDrive || !driveToken.trim()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 disabled:opacity-50 text-white text-xs font-semibold transition"
            >
              <Cloud className={`w-3.5 h-3.5 ${isBackingUpDrive ? 'animate-pulse' : ''}`} />
              <span>{isBn ? 'Google Drive-এ এনক্রিপ্টেড ব্যাকআপ দিন' : 'Upload Verified Encrypted Backup'}</span>
            </button>
            {canRestoreBackup && driveToken.trim() && driveMeta.lastFileId && (
              <button
                type="button"
                onClick={handleRestoreFromDrive}
                disabled={isRestoringDrive}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-semibold transition"
              >
                <RotateCcw className={`w-3.5 h-3.5 ${isRestoringDrive ? 'animate-spin' : ''}`} />
                <span>{isBn ? 'ড্রাইভ থেকে রিস্টোর করুন' : 'Restore from Drive'}</span>
              </button>
            )}
          </div>

          {/* Advanced / Developer fallback hidden by default so normal UX never asks for raw OAuth tokens */}
          <details className="text-[11px] text-slate-500 pt-1">
            <summary className="cursor-pointer hover:text-slate-700 font-medium">
              {isBn ? 'অ্যাডভান্সড / ডেভেলপার OAuth সেশন টোকেন' : 'Advanced / Developer OAuth Session Token'}
            </summary>
            <div className="mt-2">
              <input
                type="password"
                value={driveToken}
                onChange={(e) => setDriveToken(e.target.value)}
                placeholder={isBn ? 'স্বল্পমেয়াদি OAuth Access Token (কেবল টেস্ট/অ্যাডভান্সড ব্যবহার)...' : 'Short-lived OAuth Access Token (testing/advanced only)...'}
                className="w-full bg-white border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs focus:ring-2 focus:ring-sky-500 outline-none"
              />
            </div>
          </details>
        </div>
      </div>
    </div>
  );
};
