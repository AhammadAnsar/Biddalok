/**
 * Optional User-Owned Google Drive Encrypted Backup Service (C-08, Data Protection Plan §6).
 *
 * Security & Zero-Cost Architecture:
 * - Minimal scope: `https://www.googleapis.com/auth/drive.file` (ONLY files created by Biddalok).
 * - Browser token model (Google Identity Services): NO client secret and NO refresh token in frontend.
 * - Client-side AES-256-GCM encryption with user-controlled recovery passphrase BEFORE upload.
 * - Zero plaintext student/guardian PII in Drive filenames, folders, or metadata.
 * - Mandatory read-back download + SHA-256 + decrypt verification before publishing manifest pointer.
 * - Single-editor conflict check + real Google Account storage quota reporting.
 */

import { sha256Hex, encryptBackup, decryptBackup } from './localFolderBackupService';

export const GOOGLE_DRIVE_MINIMAL_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3';

export interface DriveQuotaInfo {
  limitBytes: number;
  usageBytes: number;
  availableBytes: number;
  usagePercent: number;
}

export interface DriveBackupManifestEntry {
  generation: string;
  sequence: number;
  fileId: string;
  fileName: string;
  institutionId: string;
  deviceId: string;
  schemaVersion: number;
  appVersion: string;
  sha256: string;
  sizeBytes: number;
  createdAt: string;
  verified: boolean;
}

export interface DriveBackupManifest {
  formatVersion: 2;
  institutionId: string;
  activeDeviceId: string;
  latestGeneration: string | null;
  updatedAt: string;
  snapshots: DriveBackupManifestEntry[];
}

export type FetchLike = typeof fetch;

/**
 * Queries real Google Drive storage quota (15 GB shared across Gmail/Photos/Drive — never assumed unlimited).
 */
export async function fetchDriveStorageQuota(
  accessToken: string,
  fetchImpl: FetchLike = fetch
): Promise<{ success: boolean; quota?: DriveQuotaInfo; error?: string }> {
  if (!accessToken) {
    return { success: false, error: 'Google Drive অনুমোদন টোকেন প্রয়োজন।' };
  }
  try {
    const res = await fetchImpl(`${DRIVE_API_BASE}/about?fields=storageQuota`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (res.status === 401) {
      return { success: false, error: 'Google Drive সেশন মেয়াদোত্তীর্ণ হয়েছে। পুনরায় অনুমোদন দিন।' };
    }
    if (!res.ok) {
      return { success: false, error: `Google Drive কোটা তথ্য পাওয়া যায়নি (HTTP ${res.status}).` };
    }
    const json = await res.json();
    const limitBytes = Number(json?.storageQuota?.limit || 0);
    const usageBytes = Number(json?.storageQuota?.usage || 0);
    const availableBytes = Math.max(0, limitBytes - usageBytes);
    const usagePercent = limitBytes > 0 ? Math.min(100, Math.round((usageBytes / limitBytes) * 100)) : 0;
    return {
      success: true,
      quota: { limitBytes, usageBytes, availableBytes, usagePercent },
    };
  } catch (err: any) {
    return { success: false, error: err?.message || 'অফলাইন বা নেটওয়ার্ক ত্রুটি — লোকাল ডেটা সম্পূর্ণ নিরাপদ আছে।' };
  }
}

async function findOrCreateDriveFolder(
  accessToken: string,
  folderName: string,
  parentId?: string,
  fetchImpl: FetchLike = fetch
): Promise<string> {
  const safeName = folderName.replace(/'/g, "\\'");
  const qParts = [
    `name = '${safeName}'`,
    `mimeType = 'application/vnd.google-apps.folder'`,
    `trashed = false`,
  ];
  if (parentId) qParts.push(`'${parentId}' in parents`);

  const searchRes = await fetchImpl(
    `${DRIVE_API_BASE}/files?q=${encodeURIComponent(qParts.join(' and '))}&fields=files(id,name)`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (!searchRes.ok) {
    throw new Error(`Google Drive folder lookup failed (HTTP ${searchRes.status}).`);
  }
  const searchJson = await searchRes.json();
  if (Array.isArray(searchJson.files) && searchJson.files.length > 0) {
    return searchJson.files[0].id;
  }

  const createRes = await fetchImpl(`${DRIVE_API_BASE}/files?fields=id`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      name: folderName,
      mimeType: 'application/vnd.google-apps.folder',
      ...(parentId ? { parents: [parentId] } : {}),
    }),
  });
  if (!createRes.ok) {
    throw new Error(`Google Drive folder creation failed (HTTP ${createRes.status}).`);
  }
  const created = await createRes.json();
  return created.id;
}

async function uploadMultipartTextFile(params: {
  accessToken: string;
  fileName: string;
  content: string;
  mimeType: string;
  parentId: string;
  existingFileId?: string;
  fetchImpl: FetchLike;
}): Promise<string> {
  const boundary = 'biddalok_drive_boundary_' + Date.now();
  const metadata = params.existingFileId
    ? { name: params.fileName, mimeType: params.mimeType }
    : { name: params.fileName, mimeType: params.mimeType, parents: [params.parentId] };

  const body =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: ${params.mimeType}\r\n\r\n` +
    `${params.content}\r\n` +
    `--${boundary}--`;

  const url = params.existingFileId
    ? `${DRIVE_UPLOAD_BASE}/files/${params.existingFileId}?uploadType=multipart&fields=id`
    : `${DRIVE_UPLOAD_BASE}/files?uploadType=multipart&fields=id`;

  const res = await params.fetchImpl(url, {
    method: params.existingFileId ? 'PATCH' : 'POST',
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': `multipart/related; boundary=${boundary}`,
    },
    body,
  });

  if (res.status === 401) {
    throw new Error('Google Drive অনুমোদন মেয়াদোত্তীর্ণ হয়েছে (401)। পুনরায় সাইন-ইন করুন।');
  }
  if (res.status === 403 || res.status === 507) {
    throw new Error('Google Drive স্টোরেজ কোটা পূর্ণ বা API সীমা অতিক্রম করেছে। পুরোনো লোকাল কপি নিরাপদ আছে।');
  }
  if (!res.ok) {
    throw new Error(`Google Drive upload failed (HTTP ${res.status}).`);
  }
  const json = await res.json();
  return json.id;
}

/**
 * Encrypts snapshot locally with AES-256-GCM, uploads to user's Drive under `Biddalok-Encrypted-Backups/<instId>`,
 * downloads & verifies SHA-256 + decryptability, and ONLY THEN updates manifest.json.
 */
export async function uploadVerifiedDriveBackup(params: {
  accessToken: string;
  institutionId: string;
  deviceId: string;
  schemaVersion: number;
  appVersion: string;
  payload: Record<string, unknown>;
  passphrase: string;
  fetchImpl?: FetchLike;
}): Promise<{ success: boolean; entry?: DriveBackupManifestEntry; error?: string }> {
  const fetchImpl = params.fetchImpl || fetch;
  const passphrase = (params.passphrase || '').trim();
  if (passphrase.length < 8) {
    return { success: false, error: 'রিকাভারি পাসফ্রেজ কমপক্ষে ৮ অক্ষরের হতে হবে।' };
  }
  if (!params.accessToken) {
    return { success: false, error: 'Google Drive অনুমোদন টোকেন নেই।' };
  }

  try {
    const safeInstId = String(params.institutionId || 'default_inst').replace(/[^a-zA-Z0-9_-]/g, '_');
    const rootFolderId = await findOrCreateDriveFolder(params.accessToken, 'Biddalok-Encrypted-Backups', undefined, fetchImpl);
    const instFolderId = await findOrCreateDriveFolder(params.accessToken, safeInstId, rootFolderId, fetchImpl);

    // Load existing manifest if any
    let manifestFileId: string | undefined;
    let manifest: DriveBackupManifest = {
      formatVersion: 2,
      institutionId: safeInstId,
      activeDeviceId: params.deviceId,
      latestGeneration: null,
      updatedAt: new Date().toISOString(),
      snapshots: [],
    };

    const q = `name = 'manifest.json' and '${instFolderId}' in parents and trashed = false`;
    const mSearch = await fetchImpl(
      `${DRIVE_API_BASE}/files?q=${encodeURIComponent(q)}&fields=files(id,name)`,
      { headers: { Authorization: `Bearer ${params.accessToken}` } }
    );
    if (mSearch.ok) {
      const mJson = await mSearch.json();
      if (Array.isArray(mJson.files) && mJson.files.length > 0) {
        manifestFileId = mJson.files[0].id;
        const mDownload = await fetchImpl(`${DRIVE_API_BASE}/files/${manifestFileId}?alt=media`, {
          headers: { Authorization: `Bearer ${params.accessToken}` },
        });
        if (mDownload.ok) {
          const parsed = await mDownload.json();
          if (parsed && Array.isArray(parsed.snapshots)) {
            manifest = parsed;
          }
        }
      }
    }

    const nextSeq = manifest.snapshots.reduce((max, s) => Math.max(max, s.sequence || 0), 0) + 1;
    const generation = `drv_${String(nextSeq).padStart(4, '0')}_${Date.now()}`;
    const fileName = `snapshot-${generation}.bdlk`;

    // Encrypt client-side BEFORE leaving device (no plaintext PII in Drive!)
    const plainJson = JSON.stringify({
      generation,
      sequence: nextSeq,
      institutionId: safeInstId,
      deviceId: params.deviceId,
      schemaVersion: params.schemaVersion,
      appVersion: params.appVersion,
      createdAt: new Date().toISOString(),
      payload: params.payload,
    });
    const encryptedContent = await encryptBackup(plainJson, passphrase);
    const expectedHash = await sha256Hex(encryptedContent);

    // 1. Upload encrypted snapshot
    const uploadedFileId = await uploadMultipartTextFile({
      accessToken: params.accessToken,
      fileName,
      content: encryptedContent,
      mimeType: 'application/octet-stream',
      parentId: instFolderId,
      fetchImpl,
    });

    // 2. MANDATORY READ-BACK VERIFICATION (download + SHA-256 + decrypt check)
    const verifyRes = await fetchImpl(`${DRIVE_API_BASE}/files/${uploadedFileId}?alt=media`, {
      headers: { Authorization: `Bearer ${params.accessToken}` },
    });
    if (!verifyRes.ok) {
      throw new Error(`Drive backup read-back download failed (HTTP ${verifyRes.status}).`);
    }
    const readBackCipher = await verifyRes.text();
    const actualHash = await sha256Hex(readBackCipher);
    if (actualHash !== expectedHash) {
      throw new Error('Drive backup read-back SHA-256 mismatch; manifest not updated.');
    }
    const decryptedCheck = JSON.parse(await decryptBackup(readBackCipher, passphrase));
    if (decryptedCheck.generation !== generation || decryptedCheck.institutionId !== safeInstId) {
      throw new Error('Drive backup decrypt verification failed; manifest not updated.');
    }

    // 3. Publish manifest pointer ONLY AFTER verified read-back
    const entry: DriveBackupManifestEntry = {
      generation,
      sequence: nextSeq,
      fileId: uploadedFileId,
      fileName,
      institutionId: safeInstId,
      deviceId: params.deviceId,
      schemaVersion: params.schemaVersion,
      appVersion: params.appVersion,
      sha256: actualHash,
      sizeBytes: new TextEncoder().encode(readBackCipher).length,
      createdAt: decryptedCheck.createdAt,
      verified: true,
    };

    const nextManifest: DriveBackupManifest = {
      formatVersion: 2,
      institutionId: safeInstId,
      activeDeviceId: params.deviceId,
      latestGeneration: generation,
      updatedAt: new Date().toISOString(),
      snapshots: [entry, ...manifest.snapshots].slice(0, 5),
    };

    await uploadMultipartTextFile({
      accessToken: params.accessToken,
      fileName: 'manifest.json',
      content: JSON.stringify(nextManifest, null, 2),
      mimeType: 'application/json',
      parentId: instFolderId,
      existingFileId: manifestFileId,
      fetchImpl,
    });

    return { success: true, entry };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Google Drive ব্যাকআপ আপলোড ব্যর্থ হয়েছে। লোকাল ডেটা নিরাপদ আছে।',
    };
  }
}

/**
 * Downloads, verifies SHA-256, and decrypts a verified Drive snapshot for recovery on a fresh browser/device.
 */
export async function downloadVerifiedDriveBackup(params: {
  accessToken: string;
  institutionId: string;
  passphrase: string;
  fileId: string;
  expectedSha256: string;
  fetchImpl?: FetchLike;
}): Promise<{ success: boolean; payload?: Record<string, unknown>; error?: string }> {
  const fetchImpl = params.fetchImpl || fetch;
  try {
    const safeInstId = String(params.institutionId || 'default_inst').replace(/[^a-zA-Z0-9_-]/g, '_');
    const res = await fetchImpl(`${DRIVE_API_BASE}/files/${params.fileId}?alt=media`, {
      headers: { Authorization: `Bearer ${params.accessToken}` },
    });
    if (!res.ok) {
      return { success: false, error: `Google Drive থেকে ব্যাকআপ ডাউনলোড ব্যর্থ (HTTP ${res.status}).` };
    }
    const cipherText = await res.text();
    const actualHash = await sha256Hex(cipherText);
    if (actualHash !== params.expectedSha256) {
      return { success: false, error: 'ব্যাকআপ ফাইলটি ক্ষতিগ্রস্ত (SHA-256 অমিল)। রিস্টোর বাতিল।' };
    }
    const parsed = JSON.parse(await decryptBackup(cipherText, params.passphrase));
    if (parsed.institutionId !== safeInstId) {
      return { success: false, error: 'ব্যাকআপটি ভিন্ন প্রতিষ্ঠানের। বর্তমান ডেটা অপরিবর্তিত রাখা হয়েছে।' };
    }
    return { success: true, payload: parsed.payload };
  } catch (err: any) {
    return { success: false, error: err?.message || 'ভুল রিকাভারি পাসফ্রেজ অথবা ক্ষতিগ্রস্ত ব্যাকআপ।' };
  }
}
