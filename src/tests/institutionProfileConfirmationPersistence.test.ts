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
});
