/**
 * Authenticated AES-256-GCM Encryption for On-Device Face Embeddings
 *
 * Security Guarantees:
 * - Uses WebCrypto AES-256-GCM with a random 96-bit IV per template.
 * - Binds ciphertext to Additional Authenticated Data (AAD = institutionId|personType|personId|templateVersion)
 *   so an encrypted template cannot be replayed or transplanted across institutions or people.
 * - Never stores raw facial images or videos.
 * - Explicitly detects platforms without WebCrypto (e.g. insecure plain HTTP) so offline
 *   Face Mode can be disabled cleanly with QR/manual fallback.
 */

const KEY_STORAGE_PREFIX = 'biddalok_face_enc_key_v1_';

function toBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function fromBase64(b64: string): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(b64, 'base64'));
  }
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function getSubtleCrypto(): SubtleCrypto | null {
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.subtle) {
    return globalThis.crypto.subtle;
  }
  return null;
}

export function canProtectFaceTemplatesOnPlatform(): boolean {
  const subtle = getSubtleCrypto();
  if (!subtle) return false;
  if (typeof window !== 'undefined' && window.isSecureContext === false) {
    return false;
  }
  return true;
}

function buildAadBytes(params: {
  institutionId: string;
  personType: string;
  personId: string;
  templateVersion: string;
}): Uint8Array {
  const text = `${params.institutionId}|${params.personType}|${params.personId}|${params.templateVersion}`;
  return new TextEncoder().encode(text);
}

const memoryKeyCache = new Map<string, CryptoKey>();

async function getOrCreateInstitutionAesKey(institutionId: string): Promise<CryptoKey> {
  const subtle = getSubtleCrypto();
  if (!subtle) {
    throw new Error('Platform lacks WebCrypto (SubtleCrypto) required to protect biometric templates.');
  }
  const cacheId = String(institutionId || 'default').trim() || 'default';
  const cached = memoryKeyCache.get(cacheId);
  if (cached) return cached;

  const storageKey = `${KEY_STORAGE_PREFIX}${cacheId}`;
  let rawKeyBytes: Uint8Array | null = null;

  if (typeof localStorage !== 'undefined') {
    const existing = localStorage.getItem(storageKey);
    if (existing) {
      try {
        const decoded = fromBase64(existing);
        if (decoded.length === 32) rawKeyBytes = decoded;
      } catch {
        rawKeyBytes = null;
      }
    }
  }

  if (!rawKeyBytes) {
    rawKeyBytes = new Uint8Array(32);
    globalThis.crypto.getRandomValues(rawKeyBytes);
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(storageKey, toBase64(rawKeyBytes));
      } catch {
        // Non-fatal in restricted/test environments
      }
    }
  }

  const keyBuf = new Uint8Array(rawKeyBytes).buffer;
  const cryptoKey = await subtle.importKey('raw', keyBuf, { name: 'AES-GCM', length: 256 }, false, [
    'encrypt',
    'decrypt',
  ]);
  memoryKeyCache.set(cacheId, cryptoKey);
  return cryptoKey;
}

export async function encryptFaceVectors(params: {
  institutionId: string;
  personType: string;
  personId: string;
  templateVersion: string;
  vectors: number[][];
}): Promise<{ encryptedPayload: string; iv: string; keyVersion: string }> {
  const subtle = getSubtleCrypto();
  if (!subtle) {
    throw new Error('Platform cannot securely encrypt biometric templates.');
  }
  const key = await getOrCreateInstitutionAesKey(params.institutionId);
  const iv = new Uint8Array(12);
  globalThis.crypto.getRandomValues(iv);
  const aad = buildAadBytes(params);
  const plaintext = new TextEncoder().encode(JSON.stringify({ v: 1, vectors: params.vectors }));

  const cipherBuf = await subtle.encrypt(
    { name: 'AES-GCM', iv: new Uint8Array(iv), additionalData: new Uint8Array(aad) },
    key,
    plaintext
  );
  return {
    encryptedPayload: toBase64(new Uint8Array(cipherBuf)),
    iv: toBase64(iv),
    keyVersion: 'aes256gcm_v1',
  };
}

export async function decryptFaceVectors(params: {
  institutionId: string;
  personType: string;
  personId: string;
  templateVersion: string;
  encryptedPayload: string;
  iv: string;
}): Promise<number[][]> {
  const subtle = getSubtleCrypto();
  if (!subtle) {
    throw new Error('Platform cannot securely decrypt biometric templates.');
  }
  const key = await getOrCreateInstitutionAesKey(params.institutionId);
  const iv = fromBase64(params.iv);
  const cipher = fromBase64(params.encryptedPayload);
  const aad = buildAadBytes(params);

  const plainBuf = await subtle.decrypt(
    { name: 'AES-GCM', iv: new Uint8Array(iv), additionalData: new Uint8Array(aad) },
    key,
    new Uint8Array(cipher)
  );
  const parsed = JSON.parse(new TextDecoder().decode(plainBuf));
  if (!parsed || !Array.isArray(parsed.vectors)) {
    throw new Error('Corrupted face template payload.');
  }
  return parsed.vectors;
}

/**
 * Verifies SHA-256 hex digest of downloaded ONNX model weights before loading into ONNX Runtime.
 */
export async function verifyBufferSha256(bytes: Uint8Array, expectedHex: string): Promise<boolean> {
  const subtle = getSubtleCrypto();
  if (!subtle) return false;
  const digest = await subtle.digest('SHA-256', new Uint8Array(bytes));
  const actualHex = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return actualHex.toLowerCase() === String(expectedHex || '').trim().toLowerCase();
}
