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
} from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import { checkPermission } from '../../security/guard';
import {
  getLocalFolderBackupStatus,
  selectLocalBackupFolder,
  clearLocalBackupFolder,
  writeVerifiedLocalFolderBackup,
  LocalFolderBackupStatus,
} from '../../services/localFolderBackupService';
import {
  fetchDriveStorageQuota,
  uploadVerifiedDriveBackup,
  DriveQuotaInfo,
  GOOGLE_DRIVE_MINIMAL_SCOPE,
} from '../../services/googleDriveBackupService';
import { toast } from '../../utils/toast';
import { APP_VERSION } from '../../version';

export const DataProtectionPanel: React.FC = () => {
  const { language, institution, students, staff, examResults } = useAppStore();
  const isBn = language === 'bn';
  const canExportBackup = checkPermission('backup:export');

  const [folderStatus, setFolderStatus] = useState<LocalFolderBackupStatus | null>(null);
  const [passphrase, setPassphrase] = useState('');
  const [isBackingUpFolder, setIsBackingUpFolder] = useState(false);

  // Optional user-owned Google Drive short-lived access token (never stored persistently or with secrets)
  const [driveToken, setDriveToken] = useState('');
  const [driveQuota, setDriveQuota] = useState<DriveQuotaInfo | null>(null);
  const [driveLastVerifiedAt, setDriveLastVerifiedAt] = useState<string | null>(null);
  const [driveError, setDriveError] = useState<string | null>(null);
  const [isBackingUpDrive, setIsBackingUpDrive] = useState(false);

  const refreshFolderStatus = useCallback(async () => {
    const st = await getLocalFolderBackupStatus();
    setFolderStatus(st);
  }, []);

  useEffect(() => {
    refreshFolderStatus();
  }, [refreshFolderStatus]);

  if (!canExportBackup) return null;

  const instId = institution?.id || institution?.eiin || 'local_institution';

  const buildSnapshotPayload = () => ({
    institution,
    students: students || [],
    staff: staff || [],
    examResults: examResults || [],
  });

  const handleSelectFolder = async () => {
    const res = await selectLocalBackupFolder();
    if (res.success) {
      toast.success(isBn ? `ব্যাকআপ ফোল্ডার নির্বাচিত হয়েছে: ${res.folderName}` : `Backup folder selected: ${res.folderName}`);
      await refreshFolderStatus();
    } else if (res.error) {
      toast.error(res.error);
    }
  };

  const handleDisconnectFolder = async () => {
    await clearLocalBackupFolder();
    await refreshFolderStatus();
    toast.success(isBn ? 'লোকাল ফোল্ডার সংযোগ বিচ্ছিন্ন করা হয়েছে।' : 'Local backup folder disconnected.');
  };

  const handleRunLocalFolderBackup = async () => {
    if (passphrase.trim().length < 8) {
      toast.error(isBn ? 'রিকাভারি পাসফ্রেজ কমপক্ষে ৮ অক্ষরের হতে হবে।' : 'Recovery passphrase must be at least 8 characters.');
      return;
    }
    setIsBackingUpFolder(true);
    try {
      const res = await writeVerifiedLocalFolderBackup({
        institutionId: instId,
        schemaVersion: 21,
        appVersion: APP_VERSION,
        payload: buildSnapshotPayload(),
        passphrase,
        recordCounts: {
          students: (students || []).length,
          staff: (staff || []).length,
          examResults: (examResults || []).length,
        },
      });
      if (res.success) {
        toast.success(
          isBn
            ? 'এনক্রিপ্টেড লোকাল ফোল্ডার ব্যাকআপ সফল ও রিড-ব্যাক যাচাই সম্পন্ন হয়েছে।'
            : 'Encrypted local folder backup written and read-back verified.'
        );
      } else {
        toast.error(res.error || (isBn ? 'ব্যাকআপ ব্যর্থ হয়েছে।' : 'Backup failed.'));
      }
      await refreshFolderStatus();
    } finally {
      setIsBackingUpFolder(false);
    }
  };

  const handleCheckDriveQuota = async () => {
    setDriveError(null);
    const res = await fetchDriveStorageQuota(driveToken.trim());
    if (res.success && res.quota) {
      setDriveQuota(res.quota);
      toast.success(isBn ? 'Google Drive স্টোরেজ কোটা যাচাই হয়েছে।' : 'Google Drive storage quota verified.');
    } else {
      setDriveQuota(null);
      setDriveError(res.error || 'Quota check failed.');
      toast.error(res.error || 'Quota check failed.');
    }
  };

  const handleRunDriveBackup = async () => {
    if (passphrase.trim().length < 8) {
      toast.error(isBn ? 'রিকাভারি পাসফ্রেজ কমপক্ষে ৮ অক্ষরের হতে হবে।' : 'Recovery passphrase must be at least 8 characters.');
      return;
    }
    if (!driveToken.trim()) {
      toast.error(isBn ? 'স্বল্পমেয়াদি Google Drive OAuth টোকেন দিন।' : 'Provide a short-lived Google Drive OAuth token.');
      return;
    }
    setIsBackingUpDrive(true);
    setDriveError(null);
    try {
      const res = await uploadVerifiedDriveBackup({
        accessToken: driveToken.trim(),
        institutionId: instId,
        deviceId: 'local_primary_device',
        schemaVersion: 21,
        appVersion: APP_VERSION,
        payload: buildSnapshotPayload(),
        passphrase,
      });
      if (res.success && res.entry) {
        setDriveLastVerifiedAt(res.entry.createdAt);
        toast.success(
          isBn
            ? 'AES-256-GCM এনক্রিপ্টেড ব্যাকআপ Google Drive-এ আপলোড ও রিড-ব্যাক যাচাই সম্পন্ন হয়েছে।'
            : 'Encrypted backup uploaded to Google Drive and read-back verified.'
        );
        await handleCheckDriveQuota();
      } else {
        setDriveError(res.error || 'Drive backup failed.');
        toast.error(res.error || 'Drive backup failed.');
      }
    } finally {
      setIsBackingUpDrive(false);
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
            <span>{isBn ? 'ডাটা সুরক্ষা — লোকাল ফোল্ডার ও ঐচ্ছিক Google Drive' : 'Data Protection — Local Folder & Optional Google Drive'}</span>
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            {isBn
              ? 'একটি মাত্র মূল ডাটাবেজ + AES-256-GCM এনক্রিপ্টেড ও রিড-ব্যাক যাচাইকৃত ব্যাকআপ কপি (কোনো পেইড সার্ভার নেই)।'
              : 'Single authoritative DB + AES-256-GCM encrypted, read-back verified backup copies (zero paid server).'}
          </p>
        </div>
      </div>

      {/* Recovery Passphrase (never stored in browser DB) */}
      <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 space-y-2">
        <label className="text-xs font-bold text-slate-700 flex items-center gap-1.5">
          <Key className="w-3.5 h-3.5 text-indigo-600" />
          <span>{isBn ? 'রিকাভারি পাসফ্রেজ (কমপক্ষে ৮ অক্ষর — নিরাপদ স্থানে লিখে রাখুন)' : 'Recovery Passphrase (min 8 chars — store safely offline)'}</span>
        </label>
        <input
          type="password"
          value={passphrase}
          onChange={(e) => setPassphrase(e.target.value)}
          placeholder={isBn ? 'এনক্রিপশন ও রিস্টোরের জন্য শক্তিশালী পাসফ্রেজ দিন...' : 'Enter strong passphrase for AES-256-GCM encryption...'}
          className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-sm focus:ring-2 focus:ring-indigo-500"
        />
        <p className="text-[11px] text-amber-800 flex items-center gap-1">
          <Lock className="w-3 h-3 shrink-0" />
          <span>
            {isBn
              ? 'এই পাসফ্রেজ ব্রাউজার ডাটাবেজে সংরক্ষিত হয় না। পাসফ্রেজ হারালে এনক্রিপ্টেড ব্যাকআপ উদ্ধার করা যাবে না।'
              : 'This passphrase is not persisted in resettable browser DB. Keep a safe institutional copy to restore on a new device.'}
          </span>
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* 1. Local Folder Backup (File System Access API) */}
        <div className="border border-slate-200 rounded-xl p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h4 className="text-sm font-bold text-slate-800 flex items-center gap-2">
              <HardDrive className="w-4 h-4 text-indigo-600" />
              <span>{isBn ? 'নির্বাচিত লোকাল ফোল্ডার (D:/E: বা বাহ্যিক ডিস্ক)' : 'Selected Local Folder (Non-System Drive)'}</span>
            </h4>
            {folderStatus?.lastVerifiedAt ? (
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200">
                <CheckCircle2 className="w-3 h-3" />
                {isBn ? 'যাচাইকৃত' : 'Verified'}
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200">
                <AlertTriangle className="w-3 h-3" />
                {isBn ? 'সর্বশেষ ব্যাকআপ হয়নি' : 'Not backed up'}
              </span>
            )}
          </div>

          <div className="text-xs text-slate-600 space-y-1">
            <div>
              {isBn ? 'ফোল্ডার:' : 'Folder:'}{' '}
              <strong>{folderStatus?.folderName || (isBn ? 'নির্বাচিত নয়' : 'Not selected')}</strong>
            </div>
            <div>
              {isBn ? 'অনুমতি:' : 'Permission:'}{' '}
              <strong>{folderStatus?.permissionState || 'checking...'}</strong>
              {folderStatus?.snapshotCount ? ` | ${isBn ? 'স্ন্যাপশট:' : 'Snapshots:'} ${folderStatus.snapshotCount}` : ''}
            </div>
            {folderStatus?.lastVerifiedAt && (
              <div className="text-emerald-700">
                {isBn ? 'সর্বশেষ যাচাইকৃত ব্যাকআপ:' : 'Last verified:'}{' '}
                {new Date(folderStatus.lastVerifiedAt).toLocaleString(isBn ? 'bn-BD' : 'en-GB')}
              </div>
            )}
            {folderStatus?.lastError && (
              <div className="text-rose-600 font-medium">{folderStatus.lastError}</div>
            )}
          </div>

          <div className="flex flex-wrap gap-2 pt-1">
            <button
              type="button"
              onClick={handleSelectFolder}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer"
            >
              <FolderOpen className="w-3.5 h-3.5" />
              <span>{folderStatus?.configured ? (isBn ? 'ফোল্ডার পরিবর্তন' : 'Change Folder') : (isBn ? 'ব্যাকআপ ফোল্ডার নির্বাচন করুন' : 'Select Backup Folder')}</span>
            </button>
            {folderStatus?.configured && (
              <>
                <button
                  type="button"
                  disabled={isBackingUpFolder}
                  onClick={handleRunLocalFolderBackup}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isBackingUpFolder ? 'animate-spin' : ''}`} />
                  <span>{isBn ? 'এখনই ব্যাকআপ ও যাচাই করুন' : 'Backup & Verify Now'}</span>
                </button>
                <button
                  type="button"
                  onClick={handleDisconnectFolder}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-rose-200 text-rose-600 hover:bg-rose-50 text-xs font-semibold cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>{isBn ? 'বিচ্ছিন্ন' : 'Disconnect'}</span>
                </button>
              </>
            )}
          </div>
        </div>

        {/* 2. Optional User-Owned Google Drive Encrypted Backup */}
        <div className="border border-slate-200 rounded-xl p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h4 className="text-sm font-bold text-slate-800 flex items-center gap-2">
              <Cloud className="w-4 h-4 text-sky-600" />
              <span>{isBn ? 'ঐচ্ছিক Google Drive ব্যাকআপ (প্রতিষ্ঠানের নিজস্ব অ্যাকাউন্ট)' : 'Optional Google Drive Backup (Institution Account)'}</span>
            </h4>
            {driveLastVerifiedAt && (
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200">
                <CheckCircle2 className="w-3 h-3" />
                {isBn ? 'যাচাইকৃত' : 'Verified'}
              </span>
            )}
          </div>

          <p className="text-[11px] text-slate-500">
            {isBn
              ? `ন্যূনতম স্কোপ (${GOOGLE_DRIVE_MINIMAL_SCOPE})। ডিভাইস ছাড়ার আগেই AES-256-GCM এনক্রিপ্ট হয়; কোনো সিক্রেট বা প্লেইনটেক্সট PII পাঠানো হয় না।`
              : `Minimal scope (${GOOGLE_DRIVE_MINIMAL_SCOPE}). Encrypted client-side with AES-256-GCM before upload; zero plaintext PII.`}
          </p>

          <input
            type="password"
            value={driveToken}
            onChange={(e) => setDriveToken(e.target.value)}
            placeholder={isBn ? 'স্বল্পমেয়াদি Google OAuth Access Token (drive.file)...' : 'Short-lived Google OAuth Access Token (drive.file)...'}
            className="w-full px-3 py-1.5 rounded-lg border border-slate-300 text-xs bg-white"
          />

          {driveQuota && (
            <div className="text-xs text-slate-600 bg-slate-50 p-2 rounded-lg border border-slate-200">
              {isBn ? 'Google অ্যাকাউন্ট স্টোরেজ (Gmail/Photos সহ শেয়ার্ড):' : 'Google Storage (shared with Gmail/Photos):'}{' '}
              <strong>{formatBytes(driveQuota.usageBytes)} / {formatBytes(driveQuota.limitBytes)} ({driveQuota.usagePercent}%)</strong>
            </div>
          )}

          {driveLastVerifiedAt && (
            <div className="text-xs text-emerald-700">
              {isBn ? 'সর্বশেষ Drive যাচাই:' : 'Last Drive verified:'}{' '}
              {new Date(driveLastVerifiedAt).toLocaleString(isBn ? 'bn-BD' : 'en-GB')}
            </div>
          )}
          {driveError && <div className="text-xs text-rose-600 font-medium">{driveError}</div>}

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={!driveToken.trim()}
              onClick={handleCheckDriveQuota}
              className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer disabled:opacity-50"
            >
              {isBn ? 'কোটা যাচাই করুন' : 'Check Quota'}
            </button>
            <button
              type="button"
              disabled={!driveToken.trim() || isBackingUpDrive}
              onClick={handleRunDriveBackup}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isBackingUpDrive ? 'animate-spin' : ''}`} />
              <span>{isBn ? 'Drive-এ এনক্রিপ্টেড ব্যাকআপ নিন' : 'Upload Verified Drive Backup'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
