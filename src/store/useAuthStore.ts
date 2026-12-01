import { create } from 'zustand';
import { User, Role } from '../types';
import { isDesktopApp } from './sqliteBridge';
import { useAppStore } from './useAppStore';
import { generateSalt, hashPassword, verifyPassword } from '../utils/security';
import { validatePassword } from '../security/passwordPolicy';

export interface AuthState {
  _hasHydrated: boolean;
  isOnboarded: boolean;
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
  setOnboarded: (user: string, pass: string) => Promise<void>;
  addUser?: (user: { username: string; name: string; role: Role; password?: string; isActive?: boolean }) => Promise<{ success: boolean; message?: string }>;
  changePassword?: (currentPass: string, newPass: string) => Promise<{ success: boolean; message?: string }>;
  login: (user: string, pass: string, eiin?: string) => Promise<boolean>;
  logout: () => Promise<void>;
}

interface StoredLocalAdminAuth {
  username: string;
  passHash: string;
  salt?: string;
}

const LOCAL_ADMIN_AUTH_KEY = 'localAdminAuth';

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

async function saveHashedLocalAdminAuth(username: string, password: string): Promise<{ salt: string; passHash: string }> {
  const salt = generateSalt(16);
  const passHash = await hashPassword(password, salt);
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(LOCAL_ADMIN_AUTH_KEY, JSON.stringify({ username, salt, passHash }));
  }
  return { salt, passHash };
}

/**
 * Verifies a password against stored localAdminAuth, transparently migrating
 * legacy Base64 records (which lacked a salt) to PBKDF2-SHA-256 on first successful login.
 */
async function verifyAndMigrateLocalAdmin(
  stored: StoredLocalAdminAuth,
  username: string,
  password: string
): Promise<boolean> {
  if (stored.username !== username) return false;

  // Modern salted PBKDF2-SHA-256 (or legacy SHA-256 with salt)
  if (stored.salt && stored.salt.length > 0) {
    return verifyPassword(password, stored.salt, stored.passHash);
  }

  // One-time safe migration path for legacy browser-only Base64 records (no salt field)
  try {
    if (typeof atob === 'function' && stored.passHash === btoa(password)) {
      await saveHashedLocalAdminAuth(username, password);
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
  if (stored === 'true') return true;
  if (stored === 'false') return false;

  try {
    const inst = useAppStore.getState()?.institution;
    const hasInst = !!(inst?.name && inst.name.trim().length > 0);
    if (hasInst) {
      localStorage.setItem('isOnboarded', 'true');
      return true;
    }
  } catch {
    // ignore
  }
  return false;
};

export const useAuthStore = create<AuthState>((set, get) => ({
  _hasHydrated: false,
  isOnboarded: checkIsOnboarded(),
  isAuthenticated: false,
  sessionToken: null,
  currentUser: null,
  activeRole: null,
  sessionExpiresAt: null,
  permissions: [],
  users: [],

  removeUser: (id) => set((s) => ({ users: s.users.filter((u) => u.id !== id) })),
  updateUserRole: (id, role) => set((s) => ({ users: s.users.map((u) => (u.id === id ? { ...u, role } : u)) })),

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
    set((s) => ({ users: [...s.users, newUserObj] }));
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

      const stored = readStoredLocalAdminAuth();
      if (stored && stored.username === cur.username) {
        const currentOk = await verifyAndMigrateLocalAdmin(stored, cur.username, currentPass);
        if (!currentOk) {
          return { success: false, message: 'Current password is incorrect.' };
        }
        const { salt, passHash } = await saveHashedLocalAdminAuth(cur.username, newPass);
        set((s) => ({
          currentUser: s.currentUser ? { ...s.currentUser, salt, passHash, mustChangePassword: false } : null,
          users: s.users.map((u) =>
            u.username === cur.username ? { ...u, salt, passHash, mustChangePassword: false } : u
          ),
        }));
        return { success: true };
      }

      const matchedUser = get().users.find((u) => u.username === cur.username);
      if (matchedUser && matchedUser.salt && matchedUser.passHash) {
        const ok = await verifyPassword(currentPass, matchedUser.salt, matchedUser.passHash);
        if (!ok) {
          return { success: false, message: 'Current password is incorrect.' };
        }
        const salt = generateSalt(16);
        const passHash = await hashPassword(newPass, salt);
        set((s) => ({
          currentUser: s.currentUser ? { ...s.currentUser, salt, passHash, mustChangePassword: false } : null,
          users: s.users.map((u) =>
            u.id === matchedUser.id ? { ...u, salt, passHash, mustChangePassword: false } : u
          ),
        }));
        return { success: true };
      }

      return { success: false, message: 'Unable to verify existing credentials.' };
    } catch {
      return { success: false, message: 'Failed to update password.' };
    }
  },

  resetAuth: () => set({ isAuthenticated: false, currentUser: null, sessionToken: null, activeRole: null }),

  setHasHydrated: (state) => set({ _hasHydrated: state }),
  setIsOnboarded: (state) => {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('isOnboarded', String(state));
    }
    set({ isOnboarded: state });
  },

  setOnboarded: async (user, pass) => {
    const cleanUser = (user || '').trim();
    const policy = validatePassword(pass);
    if (!cleanUser) {
      throw new Error('Administrator username is required.');
    }
    if (!policy.valid) {
      throw new Error(policy.reason || 'Administrator password does not meet security policy.');
    }

    if (isDesktopApp() && (window as any).desktopApi?.auth?.setup) {
      const result = await (window as any).desktopApi.auth.setup(cleanUser, pass);
      if (!result.success) {
        throw new Error(result.error || 'Desktop administrator onboarding failed.');
      }
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('isOnboarded', 'true');
        localStorage.setItem('sessionToken', result.token);
      }
      set({
        isOnboarded: true,
        isAuthenticated: true,
        sessionToken: result.token,
        currentUser: result.user,
        activeRole: result.user.role,
      });
      import('../db/startupOrchestrator').then((m) => m.startupOrchestrator.runStartupSequence()).catch(() => {});
      return;
    }

    // Browser / offline mode: store PBKDF2-SHA-256 salted hash (never plaintext/Base64)
    const { salt, passHash } = await saveHashedLocalAdminAuth(cleanUser, pass);
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('isOnboarded', 'true');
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

    set((s) => ({
      isOnboarded: true,
      isAuthenticated: true,
      currentUser: adminUser,
      activeRole: 'super_admin',
      users: s.users.some((u) => u.username === cleanUser)
        ? s.users.map((u) => (u.username === cleanUser ? adminUser : u))
        : [...s.users, adminUser],
    }));
  },

  login: async (username, pass, _eiin?: string) => {
    try {
      const cleanUser = (username || '').trim();
      if (!cleanUser || !pass) return false;

      if (isDesktopApp() && (window as any).desktopApi?.auth?.login) {
        const result = await (window as any).desktopApi.auth.login(cleanUser, pass);
        if (result.success) {
          if (typeof localStorage !== 'undefined') {
            localStorage.setItem('sessionToken', result.token);
          }
          set({
            isAuthenticated: true,
            sessionToken: result.token,
            currentUser: result.user,
            activeRole: result.user.role,
          });
          import('../db/startupOrchestrator').then((m) => m.startupOrchestrator.runStartupSequence()).catch(() => {});
          return true;
        }
        return false;
      }

      // Browser / offline mode: verify against PBKDF2-hashed localAdminAuth (with safe one-time legacy migration)
      const stored = readStoredLocalAdminAuth();
      if (stored) {
        const verified = await verifyAndMigrateLocalAdmin(stored, cleanUser, pass);
        if (verified) {
          const updated = readStoredLocalAdminAuth();
          set({
            isAuthenticated: true,
            currentUser: {
              id: 'usr_admin_001',
              username: cleanUser,
              name: 'Super Admin',
              role: 'super_admin',
              passHash: updated?.passHash || '',
              salt: updated?.salt || '',
              isActive: true,
              mustChangePassword: false,
            },
            activeRole: 'super_admin',
          });
          return true;
        }
      }

      // Check registered active users in store via PBKDF2
      const matchedUser = get().users.find(
        (u) => u.isActive && u.username === cleanUser && u.salt && u.passHash
      );
      if (matchedUser) {
        const ok = await verifyPassword(pass, matchedUser.salt, matchedUser.passHash);
        if (ok) {
          set({
            isAuthenticated: true,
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
      if (typeof window !== 'undefined' && (window as any).desktopApi?.db?.invoke) {
        const outboxCount = await (window as any).desktopApi.db.invoke('getPendingSyncCount');
        if (outboxCount && outboxCount.data && outboxCount.data.count > 0) {
          throw new Error('Unsynced data exists. Please reconnect to sync before logging out to prevent data loss or exposure to other accounts.');
        }
      }
    } catch (err: any) {
      if (err.message.includes('Unsynced data exists')) {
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
