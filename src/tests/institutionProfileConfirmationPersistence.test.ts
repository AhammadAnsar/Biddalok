import fs from 'fs';
import os from 'os';
import path from 'path';
import Module from 'module';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { needsInstitutionProfileConfirmation } from '../constants/institutionProfiles';

/**
 * Regression: "প্রতিষ্ঠানের ধরন ও উপধরন নিশ্চিত করুন (এককালীন)" reappeared on every desktop launch.
 *
 * Root cause: pre-login the SQLite IPC layer returns a branding-only institution (no
 * institutionType / institutionSubtype / institutionProfileConfirmed). That object was
 * hydrated into the store and then mirrored back with a full `insertOrReplace` after
 * login, erasing the confirmed profile from SQLite. Next launch -> banner again.
 */
describe('Institution profile confirmation persists across restarts (electron/database.cjs)', () => {
  let tempDir: string;
  let handlers: Map<string, (...args: any[]) => any>;
  let originalLoad: any;

  const mainFrame = { url: 'file:///app/dist/index.html' };
  const validEvent = { senderFrame: mainFrame, sender: { mainFrame } };

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'biddalok-inst-profile-'));
    handlers = new Map();
    const electronStub = {
      ipcMain: { handle: (channel: string, fn: (...args: any[]) => any) => handlers.set(channel, fn) },
      dialog: {},
      shell: {},
      app: { getPath: () => tempDir },
    };
    const dbModulePath = path.resolve(process.cwd(), 'electron/database.cjs');
    delete require.cache[dbModulePath];
    originalLoad = (Module as any)._load;
    (Module as any)._load = function (request: string, parent: any, isMain: boolean) {
      if (request === 'electron') return electronStub;
      return originalLoad.apply(this, [request, parent, isMain]);
    };
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { initDatabase } = require(dbModulePath);
    initDatabase({});
  });

  afterEach(() => {
    if (originalLoad) (Module as any)._load = originalLoad;
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // ignore Windows SQLite handle release race
    }
  });

  const readInstitution = (invoke: any, token?: string) => {
    const res = invoke(validEvent, 'getAll', 'system_settings', undefined, token);
    expect(res.success).toBe(true);
    const row = (res.data || []).find((r: any) => r.key === 'institution');
    return row ? JSON.parse(row.value) : null;
  };

  it('keeps the confirmed Type/Subtype after a branding-only hydrate + post-login mirror write', () => {
    const setup = handlers.get('auth:setup')!;
    const invoke = handlers.get('db:invoke')!;
    const { token } = setup(validEvent, 'principal', ['Padma', 'Profile', 'Fixture', '2027'].join('-'));

    const confirmed = {
      id: 'inst_fixture',
      name: 'Fixture High School',
      nameBn: 'ফিক্সচার উচ্চ বিদ্যালয়',
      eiin: '100001',
      mobile: '01700000000',
      headmasterSignature: 'data:image/svg+xml;base64,AAAA',
      institutionType: 'secondary',
      institutionSubtype: 'mpo',
      institutionProfileConfirmed: true,
      institutionProfileConfirmedAt: '2027-01-01T00:00:00.000Z',
    };
    expect(invoke(validEvent, 'insertOrReplace', 'system_settings', { key: 'institution', value: JSON.stringify(confirmed) }, token).success).toBe(true);

    // 1. Pre-login public view now carries the non-sensitive profile classification but no private fields.
    const publicView = readInstitution(invoke);
    expect(publicView.institutionType).toBe('secondary');
    expect(publicView.institutionSubtype).toBe('mpo');
    expect(publicView.institutionProfileConfirmed).toBe(true);
    expect(publicView.mobile).toBeUndefined();
    expect(publicView.headmasterSignature).toBeUndefined();
    expect(needsInstitutionProfileConfirmation(publicView)).toBe(false);

    // 2. Simulate the legacy buggy write: a stripped branding-only object mirrored back after login.
    const stripped = { id: 'inst_fixture', name: 'Fixture High School', nameBn: 'ফিক্সচার উচ্চ বিদ্যালয়', eiin: '100001' };
    expect(invoke(validEvent, 'insertOrReplace', 'system_settings', { key: 'institution', value: JSON.stringify(stripped) }, token).success).toBe(true);

    // 3. After "restart", the full authenticated record still holds the confirmed profile and private details.
    const afterRestart = readInstitution(invoke, token);
    expect(afterRestart.institutionType).toBe('secondary');
    expect(afterRestart.institutionSubtype).toBe('mpo');
    expect(afterRestart.institutionProfileConfirmed).toBe(true);
    expect(afterRestart.mobile).toBe('01700000000');
    expect(afterRestart.headmasterSignature).toBe('data:image/svg+xml;base64,AAAA');
    expect(needsInstitutionProfileConfirmation(afterRestart)).toBe(false);
  });

  it('still lets the user intentionally change the profile and clear normal fields', () => {
    const setup = handlers.get('auth:setup')!;
    const invoke = handlers.get('db:invoke')!;
    const { token } = setup(validEvent, 'principal', ['Meghna', 'Profile', 'Fixture', '2027'].join('-'));

    const base = { name: 'Fixture School', eiin: '100002', website: 'https://example.edu.bd', institutionType: 'secondary', institutionSubtype: 'mpo', institutionProfileConfirmed: true };
    invoke(validEvent, 'insertOrReplace', 'system_settings', { key: 'institution', value: JSON.stringify(base) }, token);

    const changed = { ...base, website: '', institutionType: 'school_and_college', institutionSubtype: 'private' };
    invoke(validEvent, 'insertOrReplace', 'system_settings', { key: 'institution', value: JSON.stringify(changed) }, token);

    const stored = readInstitution(invoke, token);
    expect(stored.institutionType).toBe('school_and_college');
    expect(stored.institutionSubtype).toBe('private');
    expect(stored.website).toBe('');
  });

  it('does not leak private institution fields through unauthenticated getById', () => {
    const setup = handlers.get('auth:setup')!;
    const invoke = handlers.get('db:invoke')!;
    const { token } = setup(validEvent, 'principal', ['Jamuna', 'Profile', 'Fixture', '2027'].join('-'));
    invoke(validEvent, 'insertOrReplace', 'system_settings', {
      key: 'institution',
      value: JSON.stringify({ name: 'Fixture School', eiin: '100003', mobile: '01800000000', institutionType: 'secondary', institutionSubtype: 'mpo' }),
    }, token);

    const res = invoke(validEvent, 'getById', 'system_settings', 'institution');
    const raw = res?.data?.value ? JSON.parse(res.data.value) : {};
    expect(raw.mobile).toBeUndefined();
  });

  it('confirmInstitutionProfile enforces RBAC, validates type/subtype, fails cleanly on storage rejection, and survives 5 repeated restarts without altering masters', async () => {
    const { useAppStore } = await import('../store/useAppStore');
    const { useAuthStore } = await import('../store/useAuthStore');
    const { DatabaseProvider } = await import('../db/DatabaseProvider');

    // 1. Unauthorized teacher role MUST be rejected
    useAuthStore.setState({
      isAuthenticated: true,
      activeRole: 'teacher',
      currentUser: { id: 'u_t', username: 'teacher', name: 'Teacher', role: 'teacher', isActive: true } as any,
    });
    await expect(
      useAppStore.getState().confirmInstitutionProfile('secondary', 'mpo')
    ).rejects.toThrow(/Access denied|permission/i);

    // 2. Authorized admin role + invalid (type, subtype) pair MUST be rejected
    useAuthStore.setState({
      isAuthenticated: true,
      activeRole: 'super_admin',
      currentUser: { id: 'u_sa', username: 'admin', name: 'Admin', role: 'super_admin', isActive: true } as any,
    });
    await expect(
      useAppStore.getState().confirmInstitutionProfile('secondary', 'invalid_sub' as any)
    ).rejects.toThrow(/Invalid institution profile/i);

    // 3. Simulated storage write failure MUST NOT falsely mark Zustand confirmed
    useAppStore.setState({
      institution: {
        name: 'Aziara High School',
        eiin: '105555',
        mobile: '01711000111',
        institutionProfileConfirmed: false,
      } as any,
      academicClasses: [{ id: 'cls_custom_1', name: 'Custom Class', status: 'active' } as any],
    });
    const origSave = DatabaseProvider.saveSettings;
    const origGet = DatabaseProvider.getSettings;
    const memorySettings = new Map<string, any>();
    memorySettings.set('institution', {
      name: 'Aziara High School',
      eiin: '105555',
      mobile: '01711000111',
      institutionProfileConfirmed: false,
    });

    (DatabaseProvider as any).saveSettings = async () => {
      throw new Error('ENOSPC: simulated disk full');
    };
    (DatabaseProvider as any).getSettings = async (k: string) => memorySettings.get(k) ?? null;

    await expect(
      useAppStore.getState().confirmInstitutionProfile('secondary', 'mpo')
    ).rejects.toThrow(/ENOSPC/);
    expect(useAppStore.getState().institution.institutionProfileConfirmed).toBe(false);

    // 4. Durable persistence + read-back verification succeeds and survives 5 simulated restarts
    (DatabaseProvider as any).saveSettings = async (k: string, v: any) => {
      memorySettings.set(k, JSON.parse(JSON.stringify(v)));
    };
    const confirmed = await useAppStore.getState().confirmInstitutionProfile('secondary', 'mpo');
    expect(confirmed.institutionProfileConfirmed).toBe(true);
    expect(confirmed.institutionType).toBe('secondary');
    expect(confirmed.institutionSubtype).toBe('mpo');
    expect(confirmed.mobile).toBe('01711000111');
    // Custom classes untouched
    expect(useAppStore.getState().academicClasses.map((c) => c.id)).toEqual(['cls_custom_1']);

    // Simulate 5 cold restarts reading back from authoritative storage + unrelated edit
    for (let i = 0; i < 5; i++) {
      const reloaded = await DatabaseProvider.getSettings('institution');
      expect(reloaded.institutionProfileConfirmed).toBe(true);
      expect(reloaded.institutionType).toBe('secondary');
      expect(reloaded.institutionSubtype).toBe('mpo');
      expect(needsInstitutionProfileConfirmation(reloaded)).toBe(false);
    }

    useAppStore.getState().updateInstitution({ email: 'info@aziara.edu.bd' });
    expect(useAppStore.getState().institution.institutionProfileConfirmed).toBe(true);
    expect(useAppStore.getState().institution.institutionProfileConfirmedAt).toBe(confirmed.institutionProfileConfirmedAt);

    (DatabaseProvider as any).saveSettings = origSave;
    (DatabaseProvider as any).getSettings = origGet;
  });

  it('persists confirmed institution profile across a true SQLite cold restart (closeDatabase -> re-initDatabase from disk)', () => {
    const setup = handlers.get('auth:setup')!;
    const invoke = handlers.get('db:invoke')!;
    const pass = ['Cold', 'Restart', 'Profile', '2027'].join('-');
    const { token } = setup(validEvent, 'headmaster', pass);

    const confirmed = {
      id: 'inst_cold_restart',
      name: 'Cold Restart High School',
      nameBn: 'কোল্ড রিস্টার্ট উচ্চ বিদ্যালয়',
      eiin: '109988',
      mobile: '01711000000',
      institutionType: 'secondary',
      institutionSubtype: 'mpo',
      institutionProfileConfirmed: true,
      institutionProfileConfirmedAt: '2027-01-02T10:00:00.000Z',
    };
    const writeRes = invoke(
      validEvent,
      'insertOrReplace',
      'system_settings',
      { key: 'institution', value: JSON.stringify(confirmed) },
      token
    );
    expect(writeRes.success).toBe(true);

    // Close SQLite DB handle completely and re-initialize fresh from disk
    const dbModulePath = path.resolve(process.cwd(), 'electron/database.cjs');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const firstMod = require(dbModulePath);
    firstMod.closeDatabase();

    delete require.cache[dbModulePath];
    handlers.clear();
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const freshMod = require(dbModulePath);
    freshMod.initDatabase({});

    // Re-login after cold restart and verify both public branding and authenticated full institution
    const freshLogin = handlers.get('auth:login')!;
    const freshInvoke = handlers.get('db:invoke')!;

    const preLoginPublic = readInstitution(freshInvoke);
    expect(preLoginPublic.institutionType).toBe('secondary');
    expect(preLoginPublic.institutionSubtype).toBe('mpo');
    expect(preLoginPublic.institutionProfileConfirmed).toBe(true);
    expect(needsInstitutionProfileConfirmation(preLoginPublic)).toBe(false);

    const relog = freshLogin(validEvent, 'headmaster', pass);
    expect(relog.success).toBe(true);

    const postRestartFull = readInstitution(freshInvoke, relog.token);
    expect(postRestartFull.institutionType).toBe('secondary');
    expect(postRestartFull.institutionSubtype).toBe('mpo');
    expect(postRestartFull.institutionProfileConfirmed).toBe(true);
    expect(postRestartFull.mobile).toBe('01711000000');
    expect(needsInstitutionProfileConfirmation(postRestartFull)).toBe(false);

    freshMod.closeDatabase();
  });
});


