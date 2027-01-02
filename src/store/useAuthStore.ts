import { create } from 'zustand';
import { get as idbGet, set as idbSet } from 'idb-keyval';
import { User, Role } from '../types';
import { isDesktopApp } from './sqliteBridge';
import { useAppStore } from './useAppStore';
import { DatabaseProvider } from '../db/DatabaseProvider';
import { db as dexieDb } from '../db/database';
import { generateSalt, hashPassword, verifyPassword } from '../utils/security';
import { validatePassword } from '../security/passwordPolicy';
import { recordAuditEvent } from '../security/auditLog';

export interface PasswordResetRequest {
  username?: string;
  eiin: string;
  mobile: string;
  newPassword: string;
}

export interface PasswordResetResult {
  success: boolean;
  username?: string;
  message?: string;
}

export type OnboardingStatus =
  | 'NOT_STARTED'
  | 'IN_PROGRESS'
  | 'COMMITTING'
  | 'FAILED_RECOVERABLE'
  | 'COMPLETED';

export interface OnboardingProgressRecord {
  state: OnboardingStatus;
  currentStep: number;
  updatedAt: string;
  completedAt?: string;
  adminUserId?: string;
  lastError?: string;
}

export interface AuthState {
  _hasHydrated: boolean;
  isOnboarded: boolean;
  onboardingStatus: OnboardingStatus;
  onboardingStep: number;
  isAuthenticated: boolean;
  sessionToken: string | null;
  currentUser: User | null;
  activeRole: Role | null;
  sessionExpiresAt?: number | null;
  permissions?: string[];
  users: User[];
  removeUser: (id: string) => void;
  updateUserRole: (id: string, role: Role) => void;
  resetAuth: () => void;

  setHasHydrated: (state: boolean) => void;
  setIsOnboarded: (state: boolean) => void;
  setOnboardingProgress: (
    status: OnboardingStatus,
    step: number,
    options?: { strict?: boolean; lastError?: string }
  ) => Promise<void>;
  resolveAuthoritativeOnboardingStatus: () => Promise<OnboardingProgressRecord>;
  setOnboarded: (user: string, pass: string) => Promise<void>;
  hydrateAuthVault: () => Promise<PersistedAuthVault | null>;
  addUser?: (user: { username: string; name: string; role: Role; password?: string; isActive?: boolean }) => Promise<{ success: boolean; message?: string }>;
  changePassword?: (currentPass: string, newPass: string) => Promise<{ success: boolean; message?: string }>;
  resetPasswordWithVerification: (req: PasswordResetRequest) => Promise<PasswordResetResult>;
  login: (user: string, pass: string, eiin?: string) => Promise<boolean>;
  logout: () => Promise<void>;
}

export interface StoredLocalAdminAuth {
  username: string;
  passHash: string;
  salt?: string;
  revision?: number;
  updatedAt?: string;
}

export interface PersistedAuthVault {
  localAdminAuth?: StoredLocalAdminAuth | null;
  users?: User[];
  onboardingProgress?: OnboardingProgressRecord | null;
  onboardingDraft?: Record<string, unknown> | null;
  lastUsername?: string;
  updatedAt: string;
}

const LOCAL_ADMIN_AUTH_KEY = 'localAdminAuth';
const LOCAL_USERS_STORAGE_KEY = 'biddalok_auth_users_v1';
const LAST_LOGIN_USERNAME_KEY = 'biddalok_last_login_username';
const AUTH_VAULT_IDB_KEY = 'biddalok_auth_vault_v1';

// Serialize all IDB vault writes to eliminate read-modify-write races where a concurrent
// users write could clobber localAdminAuth or onboardingProgress.
let vaultWriteQueue: Promise<void> = Promise.resolve();

const BN_DIGIT_MAP: Record<string, string> = {
  '০': '0', '১': '1', '২': '2', '৩': '3', '৪': '4',
  '৫': '5', '৬': '6', '৭': '7', '৮': '8', '৯': '9',
};

function normalizeAuthDigits(raw?: string | null): string {
  return String(raw || '')
    .replace(/[০-৯]/g, (d) => BN_DIGIT_MAP[d] || d)
    .replace(/\D/g, '');
}

export async function readIdbAuthVault(): Promise<PersistedAuthVault | null> {
  if (typeof indexedDB === 'undefined') return null;
  try {
    const raw = await idbGet<PersistedAuthVault>(AUTH_VAULT_IDB_KEY);
    if (raw && typeof raw === 'object') return raw;
  } catch {
    // ignore if IndexedDB is unavailable in sandboxed environment
  }
  return null;
}

export async function writeIdbAuthVault(partial: Partial<PersistedAuthVault>): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  const run = async () => {
    try {
      const existing = (await readIdbAuthVault()) || { updatedAt: new Date().toISOString() };
      const next: PersistedAuthVault = {
        ...existing,
        ...partial,
        updatedAt: new Date().toISOString(),
      };
      await idbSet(AUTH_VAULT_IDB_KEY, next);
    } catch {
      // non-fatal in environments without IndexedDB
    }
  };
  vaultWriteQueue = vaultWriteQueue.then(run, run);
  return vaultWriteQueue;
}

export function getRememberedLoginUsername(): string {
  if (typeof localStorage === 'undefined') return '';
  try {
    return (localStorage.getItem(LAST_LOGIN_USERNAME_KEY) || '').trim();
  } catch {
    return '';
  }
}

function rememberLoginUsername(username?: string | null): void {
  const clean = (username || '').trim();
  if (!clean) return;
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(LAST_LOGIN_USERNAME_KEY, clean);
    } catch {}
  }
  writeIdbAuthVault({ lastUsername: clean }).catch(() => {});
}

function readPersistedUsers(): User[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(LOCAL_USERS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((u) => u && typeof u.username === 'string' && typeof u.id === 'string');
    }
  } catch {
    // ignore corrupt storage
  }
  return [];
}

export async function persistUsersDurably(users: User[]): Promise<void> {
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(LOCAL_USERS_STORAGE_KEY, JSON.stringify(users));
    } catch {
      // ignore storage quota errors
    }
  }
  await writeIdbAuthVault({ users });
  if (!isDesktopApp()) {
    try {
      await DatabaseProvider.saveSettings('authUsersBackup', users);
    } catch {
      // non-fatal if Dexie unavailable
    }
  }
}

function writePersistedUsers(users: User[]): void {
  persistUsersDurably(users).catch(() => {});
}

function readStoredLocalAdminAuth(): StoredLocalAdminAuth | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(LOCAL_ADMIN_AUTH_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.username === 'string' && typeof parsed.passHash === 'string') {
      return parsed as StoredLocalAdminAuth;
    }
  } catch {
    // ignore corrupt storage
  }
  return null;
}

function isValidAdminAuthRecord(rec: unknown): rec is StoredLocalAdminAuth {
  return Boolean(
    rec &&
      typeof rec === 'object' &&
      typeof (rec as StoredLocalAdminAuth).username === 'string' &&
      (rec as StoredLocalAdminAuth).username.trim().length > 0 &&
      typeof (rec as StoredLocalAdminAuth).passHash === 'string' &&
      (rec as StoredLocalAdminAuth).passHash.length > 0
  );
}

function selectNewerAdminAuth(
  a: StoredLocalAdminAuth | null,
  b: StoredLocalAdminAuth | null
): StoredLocalAdminAuth | null {
  if (!a) return b;
  if (!b) return a;
  const revA = typeof a.revision === 'number' ? a.revision : 0;
  const revB = typeof b.revision === 'number' ? b.revision : 0;
  if (revA !== revB) return revA > revB ? a : b;
  const tsA = a.updatedAt ? Date.parse(a.updatedAt) : 0;
  const tsB = b.updatedAt ? Date.parse(b.updatedAt) : 0;
  if (tsA !== tsB) return tsA > tsB ? a : b;
  return a;
}

function isMissingIdbError(err: unknown): boolean {
  const msg = String((err as any)?.message || '') + ' ' + String((err as any)?.inner?.message || '');
  return (err as any)?.name === 'MissingAPIError' || msg.includes('MissingAPIError') || msg.includes('IndexedDB API missing');
}

async function readCanonicalDexieAdminAuth(): Promise<StoredLocalAdminAuth | null> {
  if (typeof indexedDB !== 'undefined') {
    try {
      const row = await dexieDb.systemSettings.get('localAdminAuthBackup');
      if (row && typeof row.value === 'string') {
        const parsed = JSON.parse(row.value);
        return isValidAdminAuthRecord(parsed) ? parsed : null;
      }
      return null;
    } catch (err) {
      if (!isMissingIdbError(err)) throw err;
    }
  }
  const vault = await readIdbAuthVault();
  return vault && isValidAdminAuthRecord(vault.localAdminAuth) ? vault.localAdminAuth : null;
}

async function writeCanonicalDexieAdminAuth(record: StoredLocalAdminAuth): Promise<void> {
  if (typeof indexedDB !== 'undefined') {
    try {
      await dexieDb.systemSettings.put({
        key: 'localAdminAuthBackup',
        value: JSON.stringify(record),
        updatedAt: record.updatedAt || new Date().toISOString(),
      });
      return;
    } catch (err) {
      if (!isMissingIdbError(err)) throw err;
    }
  }
  await DatabaseProvider.saveSettings('localAdminAuthBackup', record);
}

/**
 * Resolves the SINGLE canonical authoritative local admin credential.
 * Once a durable canonical credential exists in Dexie systemSettings or IDB vault,
 * stale localStorage entries are NEVER accepted as fallback candidates (C-02).
 */
export async function resolveCanonicalLocalAdminAuth(
  hydratedVault?: PersistedAuthVault | null
): Promise<{ record: StoredLocalAdminAuth | null; durableReadFailed: boolean }> {
  let dexieRec: StoredLocalAdminAuth | null = null;
  let vaultRec: StoredLocalAdminAuth | null = null;
  let durableReadFailed = false;

  try {
    dexieRec = await readCanonicalDexieAdminAuth();
  } catch {
    durableReadFailed = true;
  }

  try {
    const vault = hydratedVault !== undefined ? hydratedVault : await readIdbAuthVault();
    if (vault && isValidAdminAuthRecord(vault.localAdminAuth)) {
      vaultRec = vault.localAdminAuth;
    }
  } catch {
    durableReadFailed = true;
  }

  const canonical = selectNewerAdminAuth(dexieRec, vaultRec);
  if (canonical) {
    return { record: canonical, durableReadFailed: false };
  }

  // Fail closed if durable storage read threw an error — never fall back to stale localStorage on DB read failure
  if (durableReadFailed) {
    return { record: null, durableReadFailed: true };
  }

  // Only when durable storage genuinely has no record (legacy pre-upgrade install), inspect localStorage
  const legacyLocal = readStoredLocalAdminAuth();
  return { record: isValidAdminAuthRecord(legacyLocal) ? legacyLocal : null, durableReadFailed: false };
}

export async function saveHashedLocalAdminAuth(
  username: string,
  password: string,
  extraVaultPatch?: Partial<PersistedAuthVault>
): Promise<{ salt: string; passHash: string; record: StoredLocalAdminAuth }> {
  const cleanPass = (password || '').trim();
  const salt = generateSalt(16);
  const passHash = await hashPassword(cleanPass, salt);

  // Compute monotonic revision across all stores so the new credential strictly supersedes any older hash
  let currentMaxRev = 0;
  try {
    const existingDexie = await readCanonicalDexieAdminAuth();
    if (existingDexie && typeof existingDexie.revision === 'number') {
      currentMaxRev = Math.max(currentMaxRev, existingDexie.revision);
    }
  } catch {}
  try {
    const existingVault = await readIdbAuthVault();
    if (existingVault && isValidAdminAuthRecord(existingVault.localAdminAuth) && typeof existingVault.localAdminAuth.revision === 'number') {
      currentMaxRev = Math.max(currentMaxRev, existingVault.localAdminAuth.revision);
    }
  } catch {}
  const existingLocal = readStoredLocalAdminAuth();
  if (existingLocal && typeof existingLocal.revision === 'number') {
    currentMaxRev = Math.max(currentMaxRev, existingLocal.revision);
  }

  const record: StoredLocalAdminAuth = {
    username,
    salt,
    passHash,
    revision: currentMaxRev + 1,
    updatedAt: new Date().toISOString(),
  };

  // Persist atomically into serialized IndexedDB vault AND awaited canonical Dexie settings
  await writeIdbAuthVault({
    localAdminAuth: record,
    lastUsername: username,
    ...(extraVaultPatch || {}),
  });

  if (typeof indexedDB !== 'undefined') {
    await writeCanonicalDexieAdminAuth(record);
    // Durable read-back verification from authoritative storage
    const readBack = await readCanonicalDexieAdminAuth();
    if (
      !isValidAdminAuthRecord(readBack) ||
      readBack.passHash !== passHash ||
      readBack.salt !== salt ||
      readBack.revision !== record.revision
    ) {
      throw new Error('Durable credential read-back verification failed.');
    }
  } else {
    try {
      await writeCanonicalDexieAdminAuth(record);
    } catch {
      // Pure Node unit test without IndexedDB
    }
  }

  // Update localStorage cache ONLY AFTER durable commit & read-back succeeded
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(LOCAL_ADMIN_AUTH_KEY, JSON.stringify(record));
      localStorage.setItem(LAST_LOGIN_USERNAME_KEY, username);
    } catch {}
  }

  return { salt, passHash, record };
}

/**
 * Checks whether the input username matches the stored local admin username (case-insensitive)
 * OR matches the registered Institution EIIN (as promoted on the Login form).
 */
function matchesAdminIdentifier(
  storedUsername: string,
  inputUsername: string,
  institutionEiin?: string
): boolean {
  const cleanStored = (storedUsername || '').trim().toLowerCase();
  const cleanInput = (inputUsername || '').trim().toLowerCase();
  if (!cleanInput) return false;
  if (cleanStored === cleanInput) return true;

  const normInstEiin = normalizeAuthDigits(institutionEiin);
  const normInput = normalizeAuthDigits(inputUsername);
  if (normInstEiin && normInput && normInstEiin === normInput) {
    return true;
  }
  return false;
}

/**
 * Verifies a password against stored localAdminAuth, transparently migrating
 * legacy Base64 records (which lacked a salt) to PBKDF2-SHA-256 on first successful login.
 */
async function verifyAndMigrateLocalAdmin(
  stored: StoredLocalAdminAuth,
  inputUsername: string,
  password: string,
  institutionEiin?: string
): Promise<boolean> {
  if (!matchesAdminIdentifier(stored.username, inputUsername, institutionEiin)) return false;

  // Modern salted PBKDF2-SHA-256 (or legacy SHA-256 with salt)
  if (stored.salt && stored.salt.length > 0) {
    return verifyPassword(password, stored.salt, stored.passHash);
  }

  // One-time safe migration path for legacy browser-only Base64 records (no salt field)
  try {
    if (typeof atob === 'function' && stored.passHash === btoa(password)) {
      await saveHashedLocalAdminAuth(stored.username, password);
      return true;
    }
  } catch {
    // non-latin1 password cannot match legacy btoa
  }
  return false;
}

export const checkIsOnboarded = (): boolean => {
  if (typeof localStorage === 'undefined') return false;
  const stored = localStorage.getItem('isOnboarded');
  // NEVER infer isOnboarded=true solely from institution.name (prevents Bug 4a:
  // incomplete onboarding asking for a password that was never created).
  // Authoritative verification against SQLite auth_users / Dexie / IDB vault runs in resolveAuthoritativeOnboardingStatus().
  return stored === 'true';
};

export const useAuthStore = create<AuthState>((set, get) => ({
  _hasHydrated: false,
  isOnboarded: checkIsOnboarded(),
  onboardingStatus: checkIsOnboarded() ? 'COMPLETED' : 'NOT_STARTED',
  onboardingStep: checkIsOnboarded() ? 4 : 1,
  isAuthenticated: false,
  sessionToken: null,
  currentUser: null,
  activeRole: null,
  sessionExpiresAt: null,
  permissions: [],
  users: readPersistedUsers(),

  removeUser: (id) =>
    set((s) => {
      const next = s.users.filter((u) => u.id !== id);
      writePersistedUsers(next);
      return { users: next };
    }),
  updateUserRole: (id, role) =>
    set((s) => {
      const next = s.users.map((u) => (u.id === id ? { ...u, role } : u));
      writePersistedUsers(next);
      return { users: next };
    }),

  addUser: async (user) => {
    const cleanUsername = (user.username || '').trim();
    if (!cleanUsername) {
      return { success: false, message: 'Username is required.' };
    }
    if (get().users.some((u) => u.username.toLowerCase() === cleanUsername.toLowerCase())) {
      return { success: false, message: 'Username already exists.' };
    }

    let salt = '';
    let passHash = '';
    if (user.password && user.password.trim().length > 0) {
      const policy = validatePassword(user.password);
      if (!policy.valid) {
        return { success: false, message: policy.reason || 'Password does not meet security policy.' };
      }
      salt = generateSalt(16);
      passHash = await hashPassword(user.password, salt);
    }

    const newUserObj: User = {
      id: `usr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      username: cleanUsername,
      name: user.name,
      role: user.role,
      passHash,
      salt,
      isActive: user.isActive ?? true,
    };
    set((s) => {
      const next = [...s.users, newUserObj];
      writePersistedUsers(next);
      return { users: next };
    });
    return { success: true };
  },

  changePassword: async (currentPass, newPass) => {
    try {
      const cur = get().currentUser;
      if (!cur) {
        return { success: false, message: 'No active authenticated session.' };
      }

      const policy = validatePassword(newPass);
      if (!policy.valid) {
        return { success: false, message: policy.reason || 'New password does not meet security policy.' };
      }

      if (isDesktopApp() && (window as any).desktopApi?.auth?.changePassword) {
        const token = get().sessionToken;
        const res = await (window as any).desktopApi.auth.changePassword(token, currentPass, newPass);
        return res;
      }

      const instEiin = useAppStore.getState()?.institution?.eiin;
      const stored = readStoredLocalAdminAuth();
      if (stored && matchesAdminIdentifier(stored.username, cur.username, instEiin)) {
        const currentOk = await verifyAndMigrateLocalAdmin(stored, cur.username, currentPass, instEiin);
        if (!currentOk) {
          return { success: false, message: 'Current password is incorrect.' };
        }
        const { salt, passHash } = await saveHashedLocalAdminAuth(stored.username, newPass);
        set((s) => {
          const nextUsers = s.users.map((u) =>
            u.username.toLowerCase() === stored.username.toLowerCase()
              ? { ...u, salt, passHash, mustChangePassword: false }
              : u
          );
          writePersistedUsers(nextUsers);
          return {
            currentUser: s.currentUser ? { ...s.currentUser, salt, passHash, mustChangePassword: false } : null,
            users: nextUsers,
          };
        });
        return { success: true };
      }

      const matchedUser = get().users.find(
        (u) => u.username.toLowerCase() === cur.username.toLowerCase()
      );
      if (matchedUser && matchedUser.salt && matchedUser.passHash) {
        const ok = await verifyPassword(currentPass, matchedUser.salt, matchedUser.passHash);
        if (!ok) {
          return { success: false, message: 'Current password is incorrect.' };
        }
        const salt = generateSalt(16);
        const passHash = await hashPassword(newPass, salt);
        set((s) => {
          const nextUsers = s.users.map((u) =>
            u.id === matchedUser.id ? { ...u, salt, passHash, mustChangePassword: false } : u
          );
          writePersistedUsers(nextUsers);
          return {
            currentUser: s.currentUser ? { ...s.currentUser, salt, passHash, mustChangePassword: false } : null,
            users: nextUsers,
          };
        });
        return { success: true };
      }

      return { success: false, message: 'Unable to verify existing credentials.' };
    } catch {
      return { success: false, message: 'Failed to update password.' };
    }
  },

  /**
   * Verified Offline-First & Desktop-Compatible Password Reset.
   * Verifies Institution EIIN and Registered Institution / Headmaster Mobile against authoritative
   * database records before rotating PBKDF2-SHA-256 credentials and logging an audit event.
   */
  resetPasswordWithVerification: async ({ username, eiin, mobile, newPassword }) => {
    try {
      const cleanPass = (newPassword || '').trim();
      const policy = validatePassword(cleanPass);
      if (!policy.valid) {
        return {
          success: false,
          message:
            policy.reason ||
            'নতুন পাসওয়ার্ড কমপক্ষে ১০ অক্ষরের হতে হবে এবং সাধারণ পাসওয়ার্ড ব্যবহার করা যাবে না।',
        };
      }

      if (isDesktopApp() && (window as any).desktopApi?.auth?.resetPassword) {
        const res = await (window as any).desktopApi.auth.resetPassword({
          username: (username || '').trim(),
          eiin: (eiin || '').trim(),
          mobile: (mobile || '').trim(),
          newPassword: cleanPass,
        });
        if (!res?.success) {
          return { success: false, message: res?.error || 'পাসওয়ার্ড রিসেট ব্যর্থ হয়েছে।' };
        }
        const resolvedName = res.username || (username || '').trim() || 'admin';
        rememberLoginUsername(resolvedName);
        return {
          success: true,
          username: resolvedName,
          message: 'পাসওয়ার্ড সফলভাবে রিসেট হয়েছে। এখন নতুন পাসওয়ার্ড দিয়ে লগইন করুন।',
        };
      }

      // Browser / Offline Mode verification against authoritative Institution & HR records
      const appState = useAppStore.getState();
      const inst = appState?.institution;
      const staffList = appState?.staff || [];

      const storedEiin = normalizeAuthDigits(inst?.eiin);
      const inputEiin = normalizeAuthDigits(eiin);
      if (storedEiin && inputEiin !== storedEiin) {
        return {
          success: false,
          message: 'প্রতিষ্ঠানের EIIN নম্বর সঠিক নয়। অনুগ্রহ করে সঠিক EIIN প্রদান করুন।',
        };
      }

      const validMobiles = new Set<string>();
      if (inst?.mobile) validMobiles.add(normalizeAuthDigits(inst.mobile));
      if ((inst as any)?.headmasterMobile) {
        validMobiles.add(normalizeAuthDigits((inst as any).headmasterMobile));
      }
      for (const s of staffList) {
        const isHead =
          s.id === inst?.headmasterStaffId ||
          s.designationId === 'des_head_teacher' ||
          s.designationId === 'des_principal' ||
          s.designation === 'Head Teacher' ||
          s.designation === 'Principal' ||
          s.designationBn === 'প্রধান শিক্ষক' ||
          s.designationBn === 'অধ্যক্ষ';
        if (isHead && (s.mobile || (s as any).phone)) {
          validMobiles.add(normalizeAuthDigits(s.mobile || (s as any).phone));
        }
      }
      validMobiles.delete('');

      const inputMobile = normalizeAuthDigits(mobile);
      if (validMobiles.size > 0) {
        const matchedMobile = Array.from(validMobiles).some(
          (m) => m === inputMobile || (inputMobile.length >= 10 && m.endsWith(inputMobile.slice(-10)))
        );
        if (!matchedMobile) {
          return {
            success: false,
            message: 'প্রতিষ্ঠান বা প্রতিষ্ঠান প্রধানের নিবন্ধিত মোবাইল নম্বর মেলেনি।',
          };
        }
      }

      const storedAdmin = readStoredLocalAdminAuth();
      const cleanInputUser = (username || '').trim();
      const currentUsers = get().users;

      // Determine whether resetting a non-admin registered user or the primary super_admin
      const matchedNonAdmin =
        cleanInputUser &&
        currentUsers.find(
          (u) =>
            u.isActive &&
            u.role !== 'super_admin' &&
            u.username.toLowerCase() === cleanInputUser.toLowerCase()
        );

      if (matchedNonAdmin) {
        const salt = generateSalt(16);
        const passHash = await hashPassword(cleanPass, salt);
        set((s) => {
          const nextUsers = s.users.map((u) =>
            u.id === matchedNonAdmin.id ? { ...u, salt, passHash, mustChangePassword: false } : u
          );
          writePersistedUsers(nextUsers);
          return { users: nextUsers };
        });

        recordAuditEvent({
          eventType: 'AUTH_PASSWORD_RECOVERY_SUCCESS',
          userId: matchedNonAdmin.id,
          username: matchedNonAdmin.username,
          role: matchedNonAdmin.role,
          action: 'AUTH_PASSWORD_RESET',
          status: 'SUCCESS',
          details: { verifiedByEiin: Boolean(storedEiin), verifiedByMobile: validMobiles.size > 0 },
        });

        return {
          success: true,
          username: matchedNonAdmin.username,
          message: 'পাসওয়ার্ড সফলভাবে রিসেট হয়েছে। এখন নতুন পাসওয়ার্ড দিয়ে লগইন করুন।',
        };
      }

      // Reset / recover primary Super Admin account
      const resolvedAdminUsername =
        storedAdmin?.username ||
        (cleanInputUser && !matchesAdminIdentifier('__eiin__', cleanInputUser, inst?.eiin)
          ? cleanInputUser
          : 'admin');

      const { salt, passHash } = await saveHashedLocalAdminAuth(resolvedAdminUsername, cleanPass);
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('isOnboarded', 'true');
      }

      const updatedAdminUser: User = {
        id: 'usr_admin_001',
        username: resolvedAdminUsername,
        name: 'Super Admin',
        role: 'super_admin',
        passHash,
        salt,
        isActive: true,
        mustChangePassword: false,
      };

      set((s) => {
        const exists = s.users.some(
          (u) => u.username.toLowerCase() === resolvedAdminUsername.toLowerCase()
        );
        const nextUsers = exists
          ? s.users.map((u) =>
              u.username.toLowerCase() === resolvedAdminUsername.toLowerCase()
                ? updatedAdminUser
                : u
            )
          : [...s.users, updatedAdminUser];
        writePersistedUsers(nextUsers);
        return { users: nextUsers };
      });

      recordAuditEvent({
        eventType: 'AUTH_PASSWORD_RECOVERY_SUCCESS',
        userId: 'usr_admin_001',
        username: resolvedAdminUsername,
        role: 'super_admin',
        action: 'AUTH_PASSWORD_RESET',
        status: 'SUCCESS',
        details: { verifiedByEiin: Boolean(storedEiin), verifiedByMobile: validMobiles.size > 0 },
      });

      return {
        success: true,
        username: resolvedAdminUsername,
        message: 'পাসওয়ার্ড সফলভাবে রিসেট হয়েছে। এখন নতুন পাসওয়ার্ড দিয়ে লগইন করুন।',
      };
    } catch {
      return { success: false, message: 'পাসওয়ার্ড রিসেট করার সময় একটি ত্রুটি ঘটেছে।' };
    }
  },

  resetAuth: () => set({ isAuthenticated: false, currentUser: null, sessionToken: null, activeRole: null }),

  setHasHydrated: (state) => set({ _hasHydrated: state }),
  setIsOnboarded: (state) => {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('isOnboarded', String(state));
    }
    set({
      isOnboarded: state,
      onboardingStatus: state ? 'COMPLETED' : 'NOT_STARTED',
      onboardingStep: state ? 4 : 1,
    });
  },

  setOnboardingProgress: async (status, step, options) => {
    const currentStatus = get().onboardingStatus;
    if (currentStatus === 'COMPLETED' && status !== 'COMPLETED') {
      throw new Error('Administrator onboarding is already completed.');
    }

    const safeStep = Math.min(4, Math.max(1, Math.floor(step || 1)));
    const record: OnboardingProgressRecord = {
      state: status,
      currentStep: safeStep,
      updatedAt: new Date().toISOString(),
      ...(status === 'COMPLETED' ? { completedAt: new Date().toISOString() } : {}),
      ...(options?.lastError ? { lastError: options.lastError } : {}),
    };

    try {
      await DatabaseProvider.saveSettings('onboardingState', record);
    } catch (err) {
      if (options?.strict) {
        throw err;
      }
      // non-fatal if pre-auth or Dexie unavailable in non-strict caller
    }

    await writeIdbAuthVault({ onboardingProgress: record });

    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem('isOnboarded', status === 'COMPLETED' ? 'true' : 'false');
      } catch {}
    }

    set({
      onboardingStatus: status,
      onboardingStep: safeStep,
      isOnboarded: status === 'COMPLETED',
    });
  },

  resolveAuthoritativeOnboardingStatus: async () => {
    // 1. Desktop (Electron): SQLite auth_users + system_settings.onboardingState is strictly authoritative
    if (isDesktopApp() && (window as any).desktopApi?.auth?.status) {
      try {
        const res = await (window as any).desktopApi.auth.status();
        if (res && res.success) {
          const state: OnboardingStatus =
            res.state === 'COMPLETED' ||
            res.state === 'IN_PROGRESS' ||
            res.state === 'FAILED_RECOVERABLE'
              ? res.state
              : 'NOT_STARTED';
          const step = Math.min(4, Math.max(1, Number(res.currentStep || 1)));
          const isDone = state === 'COMPLETED' && Boolean(res.hasCompletedAdmin);
          if (typeof localStorage !== 'undefined') {
            try {
              localStorage.setItem('isOnboarded', isDone ? 'true' : 'false');
            } catch {}
          }
          const rec: OnboardingProgressRecord = {
            state: isDone ? 'COMPLETED' : state,
            currentStep: isDone ? 4 : step,
            updatedAt: new Date().toISOString(),
          };
          set({
            isOnboarded: isDone,
            onboardingStatus: rec.state,
            onboardingStep: rec.currentStep,
          });
          return rec;
        }
      } catch {
        // fall through to local check
      }
    }

    // 2. Web/PWA: Canonical Dexie settings + IndexedDB auth vault is authoritative
    const vault = await get().hydrateAuthVault();
    let dexieAdmin: StoredLocalAdminAuth | null = null;
    let dexieUsers: User[] = [];
    let dexieProgress: OnboardingProgressRecord | null = null;
    try {
      const a = await DatabaseProvider.getSettings('localAdminAuthBackup');
      if (a && typeof a.username === 'string' && typeof a.passHash === 'string') {
        dexieAdmin = a as StoredLocalAdminAuth;
      }
      const u = await DatabaseProvider.getSettings('authUsersBackup');
      if (Array.isArray(u)) {
        dexieUsers = u.filter((x) => x && typeof x.username === 'string' && typeof x.id === 'string');
      }
      const p = await DatabaseProvider.getSettings('onboardingState');
      if (p && typeof p === 'object' && typeof p.state === 'string') {
        dexieProgress = p as OnboardingProgressRecord;
      }
    } catch {
      // ignore if Dexie unavailable
    }

    const storedLocalAdmin = readStoredLocalAdminAuth();
    const resolvedAdmin = dexieAdmin || vault?.localAdminAuth || storedLocalAdmin;
    const resolvedUsers =
      dexieUsers.length > 0
        ? dexieUsers
        : Array.isArray(vault?.users) && vault.users.length > 0
        ? vault.users
        : get().users;

    const hasCommittedAdmin = Boolean(
      (resolvedAdmin && resolvedAdmin.username && resolvedAdmin.passHash) ||
        resolvedUsers.some((u) => u.role === 'super_admin' && u.isActive && u.passHash && u.salt)
    );

    if (hasCommittedAdmin) {
      if (resolvedAdmin && typeof localStorage !== 'undefined') {
        try {
          localStorage.setItem(LOCAL_ADMIN_AUTH_KEY, JSON.stringify(resolvedAdmin));
          localStorage.setItem('isOnboarded', 'true');
        } catch {}
      }
      const rec: OnboardingProgressRecord = {
        state: 'COMPLETED',
        currentStep: 4,
        updatedAt: new Date().toISOString(),
        completedAt: dexieProgress?.completedAt || vault?.onboardingProgress?.completedAt,
      };
      set({
        isOnboarded: true,
        onboardingStatus: 'COMPLETED',
        onboardingStep: 4,
        ...(resolvedUsers.length > 0 && get().users.length === 0 ? { users: resolvedUsers } : {}),
      });
      return rec;
    }

    // No committed administrator credential exists!
    // Check if onboarding was partially started (IN_PROGRESS / FAILED_RECOVERABLE) so user resumes cleanly.
    const progress = dexieProgress || vault?.onboardingProgress || null;
    const inst = useAppStore.getState()?.institution;
    const hasPartialInstitution = Boolean(inst && (inst.name?.trim() || inst.nameBn?.trim() || inst.eiin?.trim()));

    let state: OnboardingStatus = 'NOT_STARTED';
    let currentStep = 1;
    if (progress && (progress.state === 'IN_PROGRESS' || progress.state === 'FAILED_RECOVERABLE')) {
      state = progress.state;
      currentStep = Math.min(4, Math.max(1, Number(progress.currentStep || (hasPartialInstitution ? 4 : 1))));
    } else if (hasPartialInstitution) {
      state = 'IN_PROGRESS';
      currentStep = 4;
    }

    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem('isOnboarded', 'false');
      } catch {}
    }

    const rec: OnboardingProgressRecord = {
      state,
      currentStep,
      updatedAt: new Date().toISOString(),
      ...(progress?.lastError ? { lastError: progress.lastError } : {}),
    };
    set({
      isOnboarded: false,
      onboardingStatus: state,
      onboardingStep: currentStep,
    });
    return rec;
  },

  setOnboarded: async (user, pass) => {
    const cleanUser = (user || '').trim();
    const cleanPass = (pass || '').trim();
    const policy = validatePassword(cleanPass);
    if (!cleanUser) {
      throw new Error('Administrator username is required.');
    }
    if (!policy.valid) {
      throw new Error(policy.reason || 'Administrator password does not meet security policy.');
    }

    if (isDesktopApp() && (window as any).desktopApi?.auth?.setup) {
      const result = await (window as any).desktopApi.auth.setup(cleanUser, cleanPass);
      if (!result.success) {
        throw new Error(result.error || 'Desktop administrator onboarding failed.');
      }
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('isOnboarded', 'true');
        localStorage.setItem('sessionToken', result.token);
      }
      rememberLoginUsername(cleanUser);
      set({
        isOnboarded: true,
        onboardingStatus: 'COMPLETED',
        onboardingStep: 4,
        isAuthenticated: true,
        sessionToken: result.token,
        currentUser: result.user,
        activeRole: result.user.role,
      });
      import('../db/startupOrchestrator').then((m) => m.startupOrchestrator.runStartupSequence()).catch(() => {});
      return;
    }

    // Security gate: prevent unauthenticated re-onboarding / account takeover once onboarding is completed
    const existingCanonical = await resolveCanonicalLocalAdminAuth();
    const existingCompletedAdmin = Boolean(
      (existingCanonical.record && existingCanonical.record.username && existingCanonical.record.passHash) ||
        get().users.some((u) => u.role === 'super_admin' && u.isActive && u.passHash && u.salt)
    );
    if (existingCompletedAdmin) {
      throw new Error(
        'Administrator onboarding is already completed. Use authenticated password change instead.'
      );
    }

    // Browser / offline mode: commit PBKDF2-SHA-256 salted hash + admin user + COMPLETED onboarding state atomically
    const completedProgress: OnboardingProgressRecord = {
      state: 'COMPLETED',
      currentStep: 4,
      updatedAt: new Date().toISOString(),
      completedAt: new Date().toISOString(),
      adminUserId: 'usr_admin_001',
    };

    const { salt, passHash, record } = await saveHashedLocalAdminAuth(cleanUser, cleanPass, {
      onboardingProgress: completedProgress,
    });

    // Durable read-back verification before marking onboarding complete
    const verified = await verifyPassword(cleanPass, record.salt || salt, record.passHash || passHash);
    if (!verified) {
      throw new Error('Credential verification failed after saving administrator password.');
    }

    const adminUser: User = {
      id: 'usr_admin_001',
      username: cleanUser,
      name: 'Super Admin',
      role: 'super_admin',
      passHash,
      salt,
      isActive: true,
      mustChangePassword: false,
    };

    const currentUsers = get().users;
    const nextUsers = currentUsers.some((u) => u.username.toLowerCase() === cleanUser.toLowerCase())
      ? currentUsers.map((u) => (u.username.toLowerCase() === cleanUser.toLowerCase() ? adminUser : u))
      : [...currentUsers, adminUser];

    await persistUsersDurably(nextUsers);
    try {
      await DatabaseProvider.saveSettings('onboardingState', completedProgress);
    } catch {
      // non-fatal if Dexie unavailable
    }

    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('isOnboarded', 'true');
    }

    set({
      isOnboarded: true,
      onboardingStatus: 'COMPLETED',
      onboardingStep: 4,
      isAuthenticated: true,
      currentUser: adminUser,
      activeRole: 'super_admin',
      users: nextUsers,
    });
  },

  hydrateAuthVault: async () => {
    const vault = await readIdbAuthVault();
    if (!vault) return null;

    if (vault.localAdminAuth && vault.localAdminAuth.username && vault.localAdminAuth.passHash) {
      if (typeof localStorage !== 'undefined' && !readStoredLocalAdminAuth()) {
        try {
          localStorage.setItem(LOCAL_ADMIN_AUTH_KEY, JSON.stringify(vault.localAdminAuth));
          localStorage.setItem('isOnboarded', 'true');
        } catch {}
      }
      if (!get().isOnboarded) {
        set({ isOnboarded: true, onboardingStatus: 'COMPLETED', onboardingStep: 4 });
      }
    }

    if (Array.isArray(vault.users) && vault.users.length > 0 && get().users.length === 0) {
      if (typeof localStorage !== 'undefined') {
        try {
          localStorage.setItem(LOCAL_USERS_STORAGE_KEY, JSON.stringify(vault.users));
        } catch {}
      }
      set({ users: vault.users });
    }

    if (vault.lastUsername && typeof localStorage !== 'undefined' && !getRememberedLoginUsername()) {
      try {
        localStorage.setItem(LAST_LOGIN_USERNAME_KEY, vault.lastUsername);
      } catch {}
    }

    return vault;
  },

  login: async (username, pass, eiin?: string) => {
    try {
      const cleanUser = (username || '').trim();
      const rawPass = String(pass || '');
      const cleanPass = rawPass.trim();
      if (!cleanUser || !cleanPass) return false;

      const instEiin = eiin || useAppStore.getState()?.institution?.eiin;

      if (isDesktopApp() && (window as any).desktopApi?.auth?.login) {
        const result = await (window as any).desktopApi.auth.login(cleanUser, cleanPass, instEiin);
        if (result.success) {
          if (typeof localStorage !== 'undefined') {
            localStorage.setItem('sessionToken', result.token);
          }
          rememberLoginUsername(result.user?.username || cleanUser);
          set({
            isAuthenticated: true,
            isOnboarded: true,
            onboardingStatus: 'COMPLETED',
            onboardingStep: 4,
            sessionToken: result.token,
            currentUser: result.user,
            activeRole: result.user.role,
          });
          // Ensure institution EIIN/mobile stay mirrored in SQLite system_settings for future offline logins.
          // Persisted (authoritative) values always win; the in-memory store only fills missing keys so a
          // branding-only pre-login object can never erase the confirmed profile or other details.
          const curInst = useAppStore.getState()?.institution;
          if (curInst && (curInst.eiin || curInst.name || curInst.nameBn)) {
            DatabaseProvider.getSettings('institution')
              .then((persisted: any) => {
                if (persisted && persisted.eiin && (persisted.name || persisted.nameBn)) return;
                return DatabaseProvider.saveSettings('institution', { ...curInst, ...(persisted || {}) });
              })
              .catch(() => {});
          }
          import('../db/startupOrchestrator').then((m) => m.startupOrchestrator.runStartupSequence()).catch(() => {});
          return true;
        }
        return false;
      }

      // Browser / offline mode (C-02): Resolve the SINGLE canonical authoritative admin credential.
      // Never accept stale/previous password hashes from localStorage once a canonical credential exists.
      const vault = await get().hydrateAuthVault();
      const { record: canonicalAdmin, durableReadFailed } = await resolveCanonicalLocalAdminAuth(vault);

      if (durableReadFailed && !canonicalAdmin) {
        // Fail closed when durable credential storage failed to read
        return false;
      }

      if (canonicalAdmin && matchesAdminIdentifier(canonicalAdmin.username, cleanUser, instEiin)) {
        const verified =
          (await verifyAndMigrateLocalAdmin(canonicalAdmin, cleanUser, cleanPass, instEiin)) ||
          (rawPass !== cleanPass && (await verifyAndMigrateLocalAdmin(canonicalAdmin, cleanUser, rawPass, instEiin)));

        if (!verified) {
          // Strict rejection: never fall through to stale localStorage or older user array hashes for this admin
          return false;
        }

        const latestResolved = (await resolveCanonicalLocalAdminAuth()).record || canonicalAdmin;
        const finalRecord =
          latestResolved.salt && latestResolved.passHash?.startsWith('pbkdf2:')
            ? latestResolved
            : canonicalAdmin;

        if (typeof localStorage !== 'undefined') {
          try {
            localStorage.setItem(LOCAL_ADMIN_AUTH_KEY, JSON.stringify(finalRecord));
            localStorage.setItem('isOnboarded', 'true');
          } catch {}
        }
        rememberLoginUsername(finalRecord.username);
        set({
          isAuthenticated: true,
          isOnboarded: true,
          onboardingStatus: 'COMPLETED',
          onboardingStep: 4,
          currentUser: {
            id: 'usr_admin_001',
            username: finalRecord.username,
            name: 'Super Admin',
            role: 'super_admin',
            passHash: finalRecord.passHash || '',
            salt: finalRecord.salt || '',
            isActive: true,
            mustChangePassword: false,
          },
          activeRole: 'super_admin',
        });
        return true;
      }

      // Hydrate canonical users from Dexie if not already present
      let candidateUsers = get().users;
      if (candidateUsers.length === 0) {
        try {
          const dexieUsers = await DatabaseProvider.getSettings('authUsersBackup');
          if (Array.isArray(dexieUsers) && dexieUsers.length > 0) {
            candidateUsers = dexieUsers;
            set({ users: dexieUsers });
          }
        } catch {}
      }

      // Check registered active users in store via PBKDF2 (case-insensitive username + super_admin EIIN alias)
      const matchedUser = candidateUsers.find(
        (u) =>
          u.isActive &&
          (u.username.toLowerCase() === cleanUser.toLowerCase() ||
            (u.role === 'super_admin' && matchesAdminIdentifier(u.username, cleanUser, instEiin))) &&
          u.salt &&
          u.passHash
      );
      if (matchedUser) {
        const ok =
          (await verifyPassword(cleanPass, matchedUser.salt, matchedUser.passHash)) ||
          (rawPass !== cleanPass && (await verifyPassword(rawPass, matchedUser.salt, matchedUser.passHash)));
        if (ok) {
          rememberLoginUsername(matchedUser.username);
          set({
            isAuthenticated: true,
            isOnboarded: true,
            onboardingStatus: 'COMPLETED',
            onboardingStep: 4,
            currentUser: matchedUser,
            activeRole: matchedUser.role,
          });
          return true;
        }
      }

      // Strict default-deny: no hardcoded fallback credentials
      return false;
    } catch (e) {
      console.error(e);
      return false;
    }
  },

  logout: async () => {
    try {
      if (isDesktopApp()) {
        const outboxCount = await DatabaseProvider.getPendingSyncCount();
        if (outboxCount && outboxCount.count > 0) {
          throw new Error('Unsynced data exists. Please reconnect to sync before logging out to prevent data loss or exposure to other accounts.');
        }
      }
    } catch (err: any) {
      if (err?.message?.includes('Unsynced data exists')) {
        throw err;
      }
    }

    if (isDesktopApp() && (window as any).desktopApi?.auth?.logout) {
      const token = get().sessionToken;
      if (token) await (window as any).desktopApi.auth.logout(token).catch(() => {});
    }
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem('sessionToken');
    }

    // Strict Data Preservation: Logout clears auth session only, never deletes database
    set({ isAuthenticated: false, sessionToken: null, currentUser: null, activeRole: null });
  },
}));
