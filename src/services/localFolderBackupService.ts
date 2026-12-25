/**
 * Zero-Cost User-Owned Local Folder Backup Service (File System Access API).
 *
 * Implements Biddalok Data Protection & Drive Backup Plan (§§4, 5, 7, 11):
 * - User explicitly picks a non-system folder via `showDirectoryPicker` (user gesture required).
 * - Persists FileSystemDirectoryHandle in IndexedDB; verifies permission on startup.
 * - Writes AES-256-GCM encrypted `.bdlk` snapshots + versioned manifest + deduplicated encrypted blobs.
 * - Mandatory read-back & decrypt verification BEFORE publishing manifest or reporting green status.
 * - Retains prior verified snapshots; failed writes or quota errors never harm existing good copies.
 */

import { get as idbGet, set as idbSet, del as idbDel } from 'idb-keyval';

const DIR_HANDLE_IDB_KEY = 'biddalok_local_backup_dir_handle_v1';
const STATUS_IDB_KEY = 'biddalok_local_backup_status_v1';

const PBKDF2_ITERATIONS = 100_000;

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64');
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function base64ToBytes(b64: string): Uint8Array {
  if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(b64, 'base64'));
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function deriveAesKey(passphrase: string, salt: Uint8Array): Promise<CryptoKey> {
  const baseKey = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: salt as BufferSource, iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function encryptBackup(plaintext: string, passphrase: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveAesKey(passphrase, salt);
  const cipherBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    new TextEncoder().encode(plaintext)
  );
  return JSON.stringify({
    v: 2,
    alg: 'AES-256-GCM',
    kdf: 'PBKDF2-SHA256',
    iter: PBKDF2_ITERATIONS,
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
    ct: bytesToBase64(new Uint8Array(cipherBuf)),
  });
}

export async function decryptBackup(envelopeJson: string, passphrase: string): Promise<string> {
  const env = JSON.parse(envelopeJson);
  if (!env || env.alg !== 'AES-256-GCM' || !env.salt || !env.iv || !env.ct) {
    throw new Error('Invalid encrypted backup envelope.');
  }
  const salt = base64ToBytes(env.salt);
  const iv = base64ToBytes(env.iv);
  const ct = base64ToBytes(env.ct);
  const key = await deriveAesKey(passphrase, salt);
  const plainBuf = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: iv as BufferSource },
    key,
    ct as BufferSource
  );
  return new TextDecoder().decode(plainBuf);
}

export interface LocalFolderBackupManifestEntry {
  generation: string;
  sequence: number;
  fileName: string;
  createdAt: string;
  institutionId: string;
  schemaVersion: number;
  appVersion: string;
  sha256: string;
  sizeBytes: number;
  recordCounts: Record<string, number>;
  blobHashes: string[];
  verified: boolean;
}

export interface LocalFolderBackupManifest {
  formatVersion: 2;
  institutionId: string;
  updatedAt: string;
  latestGeneration: string | null;
  snapshots: LocalFolderBackupManifestEntry[];
}

export interface LocalFolderBackupStatus {
  supported: boolean;
  configured: boolean;
  folderName: string | null;
  permissionState: 'granted' | 'prompt' | 'denied' | 'unsupported';
  lastVerifiedAt: string | null;
  lastGeneration: string | null;
  lastError: string | null;
  snapshotCount: number;
}

export function isFileSystemAccessSupported(): boolean {
  return typeof window !== 'undefined' && typeof (window as any).showDirectoryPicker === 'function';
}

export async function sha256Hex(data: string | Uint8Array): Promise<string> {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const hashBuffer = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(hashBuffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function getSavedBackupDirectoryHandle(): Promise<any | null> {
  if (typeof indexedDB === 'undefined') return null;
  try {
    return (await idbGet(DIR_HANDLE_IDB_KEY)) || null;
  } catch {
    return null;
  }
}

export async function selectLocalBackupFolder(): Promise<{
  success: boolean;
  folderName?: string;
  error?: string;
}> {
  if (!isFileSystemAccessSupported()) {
    return {
      success: false,
      error: 'এই ব্রাউজারে File System Access API সমর্থিত নয়। ম্যানুয়াল এনক্রিপ্টেড .bdlk ডাউনলোড ব্যবহার করুন।',
    };
  }

  try {
    const dirHandle = await (window as any).showDirectoryPicker({
      id: 'biddalok-backup-folder',
      mode: 'readwrite',
    });
    const perm = await dirHandle.requestPermission({ mode: 'readwrite' });
    if (perm !== 'granted') {
      return { success: false, error: 'ফোল্ডারে লেখার অনুমতি (readwrite) দেওয়া হয়নি।' };
    }
    await idbSet(DIR_HANDLE_IDB_KEY, dirHandle);
    await saveStatus({
      supported: true,
      configured: true,
      folderName: dirHandle.name,
      permissionState: 'granted',
      lastVerifiedAt: null,
      lastGeneration: null,
      lastError: null,
      snapshotCount: 0,
    });
    return { success: true, folderName: dirHandle.name };
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      return { success: false, error: 'ফোল্ডার নির্বাচন বাতিল করা হয়েছে।' };
    }
    return { success: false, error: err?.message || 'ফোল্ডার নির্বাচন করা যায়নি।' };
  }
}

export async function clearLocalBackupFolder(): Promise<void> {
  if (typeof indexedDB !== 'undefined') {
    await idbDel(DIR_HANDLE_IDB_KEY).catch(() => {});
    await idbDel(STATUS_IDB_KEY).catch(() => {});
  }
}

async function saveStatus(status: LocalFolderBackupStatus): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  try {
    await idbSet(STATUS_IDB_KEY, status);
  } catch {}
}

export async function getLocalFolderBackupStatus(): Promise<LocalFolderBackupStatus> {
  const supported = isFileSystemAccessSupported();
  if (!supported) {
    return {
      supported: false,
      configured: false,
      folderName: null,
      permissionState: 'unsupported',
      lastVerifiedAt: null,
      lastGeneration: null,
      lastError: null,
      snapshotCount: 0,
    };
  }

  const savedStatus: Partial<LocalFolderBackupStatus> =
    (typeof indexedDB !== 'undefined' ? await idbGet(STATUS_IDB_KEY).catch(() => null) : null) || {};
  const handle = await getSavedBackupDirectoryHandle();
  if (!handle) {
    return {
      supported: true,
      configured: false,
      folderName: null,
      permissionState: 'prompt',
      lastVerifiedAt: null,
      lastGeneration: null,
      lastError: null,
      snapshotCount: 0,
    };
  }

  let perm: 'granted' | 'prompt' | 'denied' = 'prompt';
  try {
    perm = await handle.queryPermission({ mode: 'readwrite' });
  } catch {
    perm = 'denied';
  }

  return {
    supported: true,
    configured: true,
    folderName: handle.name || savedStatus.folderName || null,
    permissionState: perm,
    lastVerifiedAt: savedStatus.lastVerifiedAt || null,
    lastGeneration: savedStatus.lastGeneration || null,
    lastError: savedStatus.lastError || null,
    snapshotCount: savedStatus.snapshotCount || 0,
  };
}

/**
 * Writes a versioned, AES-256-GCM encrypted backup into the user-owned folder (or provided handle),
 * deduplicates unchanged media blobs by SHA-256, verifies written bytes via read-back + decrypt,
 * and ONLY THEN updates manifest.json while retaining prior verified generations.
 */
export async function writeVerifiedLocalFolderBackup(params: {
  dirHandle?: any;
  institutionId: string;
  schemaVersion: number;
  appVersion: string;
  payload: Record<string, unknown>;
  passphrase: string;
  recordCounts?: Record<string, number>;
  maxRetainedSnapshots?: number;
}): Promise<{ success: boolean; entry?: LocalFolderBackupManifestEntry; error?: string }> {
  const passphrase = (params.passphrase || '').trim();
  if (passphrase.length < 8) {
    return { success: false, error: 'রিকাভারি পাসফ্রেজ কমপক্ষে ৮ অক্ষরের হতে হবে।' };
  }

  const rootHandle = params.dirHandle || (await getSavedBackupDirectoryHandle());
  if (!rootHandle) {
    return { success: false, error: 'কোনো লোকাল ব্যাকআপ ফোল্ডার নির্বাচিত নেই।' };
  }

  try {
    if (typeof rootHandle.queryPermission === 'function') {
      let perm = await rootHandle.queryPermission({ mode: 'readwrite' });
      if (perm !== 'granted' && typeof rootHandle.requestPermission === 'function') {
        perm = await rootHandle.requestPermission({ mode: 'readwrite' });
      }
      if (perm !== 'granted') {
        return { success: false, error: 'ব্যাকআপ ফোল্ডারে লেখার অনুমতি নবায়ন করা প্রয়োজন।' };
      }
    }

    const safeInstId = String(params.institutionId || 'default_inst').replace(/[^a-zA-Z0-9_-]/g, '_');
    const appDir = await rootHandle.getDirectoryHandle('Biddalok-Backups', { create: true });
    const instDir = await appDir.getDirectoryHandle(safeInstId, { create: true });
    const blobsDir = await instDir.getDirectoryHandle('blobs', { create: true });

    // Load existing manifest if present
    let manifest: LocalFolderBackupManifest = {
      formatVersion: 2,
      institutionId: safeInstId,
      updatedAt: new Date().toISOString(),
      latestGeneration: null,
      snapshots: [],
    };
    try {
      const existingFile = await instDir.getFileHandle('manifest.json');
      const existingText = await (await existingFile.getFile()).text();
      const parsed = JSON.parse(existingText);
      if (parsed && Array.isArray(parsed.snapshots)) {
        manifest = parsed;
      }
    } catch {
      // First backup in this folder
    }

    // Key-aware blob deduplication: namespace blob filename by non-reversible key fingerprint
    // so changing passphrase NEVER reuses an attachment encrypted under an older passphrase
    // and NEVER overwrites blobs needed by prior verified generations.
    const keyFingerprint = (await sha256Hex(`biddalok-blob-key-v2:${safeInstId}:${passphrase}`)).slice(0, 16);
    const blobHashes: string[] = [];
    const expectedBlobVerifications: Array<{ blobFileName: string; plaintextHash: string }> = [];
    const payloadClone: Record<string, unknown> = { ...params.payload };
    const mediaFiles = payloadClone.mediaFiles as Record<string, string> | undefined;
    if (mediaFiles && typeof mediaFiles === 'object') {
      const mediaRefs: Record<string, { hash: string; blobFile: string }> = {};
      for (const [mediaKey, mediaContent] of Object.entries(mediaFiles)) {
        if (typeof mediaContent !== 'string' || !mediaContent) continue;
        const hash = await sha256Hex(mediaContent);
        const blobFileName = `${keyFingerprint}_${hash}.enc`;
        mediaRefs[mediaKey] = { hash, blobFile: blobFileName };
        blobHashes.push(blobFileName);
        expectedBlobVerifications.push({ blobFileName, plaintextHash: hash });

        let blobExists = false;
        try {
          await blobsDir.getFileHandle(blobFileName);
          blobExists = true;
        } catch {}

        if (!blobExists) {
          const encryptedBlob = await encryptBackup(mediaContent, passphrase);
          const fh = await blobsDir.getFileHandle(blobFileName, { create: true });
          const writable = await fh.createWritable();
          await writable.write(encryptedBlob);
          await writable.close();
        }
      }
      payloadClone.mediaFiles = undefined;
      payloadClone.dedupMediaRefs = mediaRefs;
    }

    const nextSeq = (manifest.snapshots.reduce((max, s) => Math.max(max, s.sequence || 0), 0)) + 1;
    const generation = `gen_${String(nextSeq).padStart(4, '0')}_${Date.now()}`;
    const fileName = `snapshot-${generation}.bdlk`;

    const plainJson = JSON.stringify({
      generation,
      sequence: nextSeq,
      institutionId: safeInstId,
      schemaVersion: params.schemaVersion,
      appVersion: params.appVersion,
      createdAt: new Date().toISOString(),
      payload: payloadClone,
    });

    const encryptedContent = await encryptBackup(plainJson, passphrase);
    const expectedHash = await sha256Hex(encryptedContent);

    // 1. Write new generation file (never overwrites prior verified snapshot!)
    const snapHandle = await instDir.getFileHandle(fileName, { create: true });
    const snapWritable = await snapHandle.createWritable();
    await snapWritable.write(encryptedContent);
    await snapWritable.close();

    // 2. MANDATORY READ-BACK & DECRYPT VERIFICATION OF SNAPSHOT + EVERY REFERENCED BLOB BEFORE PUBLISHING MANIFEST
    const readBackText = await (await snapHandle.getFile()).text();
    const actualHash = await sha256Hex(readBackText);
    if (actualHash !== expectedHash) {
      throw new Error('ব্যাকআপ ফাইলের SHA-256 রিড-ব্যাক যাচাইকরণ ব্যর্থ হয়েছে।');
    }
    const decryptedCheck = await decryptBackup(readBackText, passphrase);
    const parsedCheck = JSON.parse(decryptedCheck);
    if (parsedCheck.generation !== generation || parsedCheck.institutionId !== safeInstId) {
      throw new Error('ব্যাকআপ ডিক্রিপশন রিড-ব্যাক যাচাইকরণ ব্যর্থ হয়েছে।');
    }
    for (const check of expectedBlobVerifications) {
      const bf = await blobsDir.getFileHandle(check.blobFileName);
      const encBlob = await (await bf.getFile()).text();
      const decBlob = await decryptBackup(encBlob, passphrase);
      const decHash = await sha256Hex(decBlob);
      if (decHash !== check.plaintextHash) {
        throw new Error(`সংযুক্তি ব্লব রিড-ব্যাক যাচাইকরণ ব্যর্থ হয়েছে: ${check.blobFileName}`);
      }
    }

    // 3. Publish updated manifest ONLY AFTER verified read-back
    const entry: LocalFolderBackupManifestEntry = {
      generation,
      sequence: nextSeq,
      fileName,
      createdAt: parsedCheck.createdAt,
      institutionId: safeInstId,
      schemaVersion: params.schemaVersion,
      appVersion: params.appVersion,
      sha256: actualHash,
      sizeBytes: new TextEncoder().encode(readBackText).length,
      recordCounts: params.recordCounts || {},
      blobHashes: Array.from(new Set(blobHashes)),
      verified: true,
    };

    const maxRetained = Math.max(2, params.maxRetainedSnapshots ?? 5);
    const nextSnapshots = [entry, ...manifest.snapshots];
    const retained = nextSnapshots.slice(0, maxRetained);
    const pruned = nextSnapshots.slice(maxRetained);

    const nextManifest: LocalFolderBackupManifest = {
      formatVersion: 2,
      institutionId: safeInstId,
      updatedAt: new Date().toISOString(),
      latestGeneration: generation,
      snapshots: retained,
    };

    const manifestHandle = await instDir.getFileHandle('manifest.json', { create: true });
    const manifestWritable = await manifestHandle.createWritable();
    await manifestWritable.write(JSON.stringify(nextManifest, null, 2));
    await manifestWritable.close();

    // Safely prune only superseded old snapshots AFTER new manifest is published
    for (const old of pruned) {
      try {
        await instDir.removeEntry(old.fileName);
      } catch {}
    }

    await saveStatus({
      supported: true,
      configured: true,
      folderName: rootHandle.name || null,
      permissionState: 'granted',
      lastVerifiedAt: entry.createdAt,
      lastGeneration: entry.generation,
      lastError: null,
      snapshotCount: retained.length,
    });

    return { success: true, entry };
  } catch (err: any) {
    const msg = err?.message || 'লোকাল ফোল্ডারে ব্যাকআপ সংরক্ষণ ব্যর্থ হয়েছে।';
    const prev = await getLocalFolderBackupStatus();
    await saveStatus({ ...prev, lastError: msg });
    return { success: false, error: msg };
  }
}

/**
 * Reads, verifies SHA-256, decrypts, and rehydrates deduplicated media blobs from a local folder snapshot.
 * Wrong passphrase, corrupted file, or foreign institution is strictly rejected without mutating live DB.
 */
export async function readVerifiedLocalFolderBackup(params: {
  dirHandle?: any;
  institutionId: string;
  passphrase: string;
  generation?: string;
}): Promise<{ success: boolean; payload?: Record<string, unknown>; entry?: LocalFolderBackupManifestEntry; error?: string }> {
  const rootHandle = params.dirHandle || (await getSavedBackupDirectoryHandle());
  if (!rootHandle) {
    return { success: false, error: 'কোনো লোকাল ব্যাকআপ ফোল্ডার নির্বাচিত নেই।' };
  }

  try {
    const safeInstId = String(params.institutionId || 'default_inst').replace(/[^a-zA-Z0-9_-]/g, '_');
    const appDir = await rootHandle.getDirectoryHandle('Biddalok-Backups');
    const instDir = await appDir.getDirectoryHandle(safeInstId);
    const manifestFile = await instDir.getFileHandle('manifest.json');
    const manifest: LocalFolderBackupManifest = JSON.parse(await (await manifestFile.getFile()).text());

    if (!manifest || !Array.isArray(manifest.snapshots) || manifest.snapshots.length === 0) {
      return { success: false, error: 'নির্বাচিত ফোল্ডারে কোনো যাচাইকৃত ব্যাকআপ পাওয়া যায়নি।' };
    }

    const targetEntry = params.generation
      ? manifest.snapshots.find((s) => s.generation === params.generation)
      : manifest.snapshots[0];
    if (!targetEntry) {
      return { success: false, error: 'নির্দিষ্ট ব্যাকআপ সংস্করণ পাওয়া যায়নি।' };
    }

    const snapHandle = await instDir.getFileHandle(targetEntry.fileName);
    const encryptedText = await (await snapHandle.getFile()).text();
    const actualHash = await sha256Hex(encryptedText);
    if (actualHash !== targetEntry.sha256) {
      return { success: false, error: 'ব্যাকআপ ফাইলটি ক্ষতিগ্রস্ত (SHA-256 অমিল)। রিস্টোর বাতিল করা হয়েছে।' };
    }

    const decrypted = await decryptBackup(encryptedText, params.passphrase);
    const parsed = JSON.parse(decrypted);
    if (parsed.institutionId !== safeInstId) {
      return { success: false, error: 'ব্যাকআপটি ভিন্ন প্রতিষ্ঠানের। বর্তমান প্রতিষ্ঠানের ডেটা সুরক্ষিত রাখা হয়েছে।' };
    }

    const payload = parsed.payload || {};
    if (payload.dedupMediaRefs && typeof payload.dedupMediaRefs === 'object') {
      const blobsDir = await instDir.getDirectoryHandle('blobs');
      const restoredMedia: Record<string, string> = {};
      for (const [mediaKey, ref] of Object.entries(payload.dedupMediaRefs as Record<string, any>)) {
        const blobFile = typeof ref === 'string' ? `${ref}.enc` : String(ref?.blobFile || `${ref?.hash}.enc`);
        const expectedPlainHash = typeof ref === 'string' ? ref : String(ref?.hash || '');
        const blobHandle = await blobsDir.getFileHandle(blobFile);
        const encBlob = await (await blobHandle.getFile()).text();
        const plainBlob = await decryptBackup(encBlob, params.passphrase);
        if (expectedPlainHash) {
          const actualPlainHash = await sha256Hex(plainBlob);
          if (actualPlainHash !== expectedPlainHash) {
            throw new Error(`সংযুক্তি ফাইলের অখণ্ডতা যাচাইকরণ ব্যর্থ হয়েছে: ${mediaKey}`);
          }
        }
        restoredMedia[mediaKey] = plainBlob;
      }
      payload.mediaFiles = restoredMedia;
      delete payload.dedupMediaRefs;
    }

    return { success: true, payload, entry: targetEntry };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'ভুল পাসফ্রেজ অথবা ক্ষতিগ্রস্ত ব্যাকআপ ফাইল। রিস্টোর বাতিল করা হয়েছে।',
    };
  }
}
