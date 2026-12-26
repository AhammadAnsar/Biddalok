import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import 'fake-indexeddb/auto';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { createRequire } from 'module';
import { db } from '../db/database';
import { DatabaseProvider } from '../db/DatabaseProvider';
import { useAppStore } from '../store/useAppStore';
import { useAuthStore, writeIdbAuthVault } from '../store/useAuthStore';
import { AuthorizationError, setSecurityBypassForTesting } from '../security/guard';
import {
  CANONICAL_HEADMASTER_STAFF_ID,
  OnboardingSetupDraft,
  OnboardingStateError,
  assertValidOnboardingTransition,
  buildHeadmasterStaffRecord,
  buildOnboardingBootstrapBundle,
  completeOnboardingBootstrap,
  isValidOnboardingTransition,
  loadOnboardingDraft,
  saveOnboardingDraftAndStep,
  validateStep2Draft,
  validateStep3Draft,
  validateStep4Credentials,
} from '../services/onboardingService';

const require = createRequire(import.meta.url);

function makeMemoryLocalStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    setItem: (k: string, v: string) => {
      map.set(k, String(v));
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
    clear: () => map.clear(),
    key: (i: number) => Array.from(map.keys())[i] ?? null,
    get length() {
      return map.size;
    },
  };
}

function createSyntheticDraft(
  overrides: Partial<OnboardingSetupDraft> = {}
): OnboardingSetupDraft {
  return {
    institutionType: 'secondary',
    institutionSubtype: 'mpo',
    academicWings: ['secondary_wing'],
    name: 'Synthetic Model High School',
    nameBn: 'সিন্থেটিক মডেল উচ্চ বিদ্যালয়',
    eiin: '109988',
    mpoCode: '220011',
    schoolCode: '3301',
    emisCode: '',
    collegeCode: '',
    madrasahCode: '',
    board: 'Dhaka',
    established: '1998',
    logoUrl: '',
    headmasterName: 'Md. Rafiqul Islam',
    headmasterNameBn: 'মোঃ রফিকুল ইসলাম',
    headmasterPdsId: 'PDS-202601',
    headmasterDesignationId: 'des_head_teacher',
    headmasterTitle: 'Head Teacher',
    headmasterTitleBn: 'প্রধান শিক্ষক',
    headmasterSignature: '',
    district: 'Dhaka',
    districtId: 'dist_dhaka',
    upazila: 'Savar',
    upazilaId: 'upz_savar',
    union: 'Ashulia',
    unionId: 'uni_ashulia',
    postOffice: 'Ashulia',
    postOfficeId: 'po_ashulia',
    houseNo: 'Holding-14',
    para: 'School Road',
    customLocations: [],
    mobile: '01711000111',
    email: 'head@synthetic-school.edu.bd',
    website: 'www.synthetic-school.edu.bd',
    examCenter: 'Savar-1',
    examCenterBn: 'সাভার-১',
    adminUsername: '109988',
    isUsernameCustomized: false,
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
}

async function resetBrowserFreshState() {
  setSecurityBypassForTesting(false);
  await db.staff.clear();
  await db.classes.clear();
  await db.curriculums.clear();
  await db.masterSubjects.clear();
  await db.curriculumMappings.clear();
  await db.systemSettings.clear();
  await writeIdbAuthVault({
    localAdminAuth: null,
    users: [],
    onboardingProgress: null,
    onboardingDraft: null,
    lastUsername: '',
  });
  useAuthStore.setState({
    isOnboarded: false,
    onboardingStatus: 'NOT_STARTED',
    onboardingStep: 1,
    isAuthenticated: false,
    sessionToken: null,
    currentUser: null,
    activeRole: null,
    sessionExpiresAt: null,
    users: [],
  });
  useAppStore.setState({
    staff: [],
    students: [],
    institution: {
      ...useAppStore.getState().institution,
      name: '',
      nameBn: '',
      eiin: '',
      headmasterName: '',
      headmasterNameBn: '',
      headmasterStaffId: '',
    },
  });
}

describe('Onboarding Lifecycle, First-Admin Bootstrap & Security Regression Suite', () => {
  let prevLocalStorage: unknown;

  beforeEach(async () => {
    prevLocalStorage = (globalThis as any).localStorage;
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      writable: true,
      value: makeMemoryLocalStorage(),
    });
    await resetBrowserFreshState();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    setSecurityBypassForTesting(false);
    if (prevLocalStorage === undefined) {
      delete (globalThis as any).localStorage;
    } else {
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        writable: true,
        value: prevLocalStorage,
      });
    }
  });

  describe('1. Security Boundaries & Source-Level Lifecycle Invariants', () => {
    it('strictly denies unauthenticated HR addStaffMember, updateStaffMember, and direct DB staff writes', async () => {
      expect(() =>
        useAppStore.getState().addStaffMember({
          id: 'staff_unauth_1',
          name: 'Unauthorized Attempt',
          role: 'headmaster',
          designation: 'Head Teacher',
          status: 'active',
        } as any)
      ).toThrow(AuthorizationError);

      expect(() =>
        useAppStore.getState().updateStaffMember('staff_unauth_1', { name: 'Tampered' })
      ).toThrow(AuthorizationError);

      await expect(
        DatabaseProvider.insertOrReplace('staff', {
          id: 'staff_unauth_2',
          name: 'Direct DB Attempt',
          role: 'headmaster',
          status: 'active',
        })
      ).rejects.toThrow(AuthorizationError);

      expect(await db.staff.count()).toBe(0);
    });

    it('OnboardingWizard never invokes authenticated HR mutations or /api/upload-document pre-auth', () => {
      const wizardSrc = fs.readFileSync(
        path.resolve(__dirname, '../pages/OnboardingWizard.tsx'),
        'utf8'
      );
      expect(wizardSrc).not.toContain('addStaffMember');
      expect(wizardSrc).not.toContain('updateStaffMember');
      expect(wizardSrc).not.toContain('saveHeadmasterToStaff');
      expect(wizardSrc).not.toContain("fetch('/api/upload-document'");
    });

    it('enforces valid onboarding state machine transitions and blocks replay from COMPLETED', () => {
      expect(isValidOnboardingTransition('NOT_STARTED', 'IN_PROGRESS')).toBe(true);
      expect(isValidOnboardingTransition('IN_PROGRESS', 'COMMITTING')).toBe(true);
      expect(isValidOnboardingTransition('COMMITTING', 'COMPLETED')).toBe(true);
      expect(isValidOnboardingTransition('COMMITTING', 'FAILED_RECOVERABLE')).toBe(true);
      expect(isValidOnboardingTransition('FAILED_RECOVERABLE', 'COMMITTING')).toBe(true);
      expect(isValidOnboardingTransition('COMPLETED', 'IN_PROGRESS')).toBe(false);
      expect(isValidOnboardingTransition('COMPLETED', 'COMMITTING')).toBe(false);

      expect(() => assertValidOnboardingTransition('COMPLETED', 'IN_PROGRESS')).toThrow(
        OnboardingStateError
      );
    });
  });

  describe('2. Fresh 4-Step Installation, Draft Persistence & Institution Head Variations (Browser/Dexie)', () => {
    it('completes all 4 steps with realistic complete data without pre-auth HR errors and persists single linked headmaster', async () => {
      const draft = createSyntheticDraft();

      // Step 1 -> 2 -> 3 -> 4 (all unauthenticated; zero HR writes permitted yet)
      await saveOnboardingDraftAndStep(draft, 2);
      expect(useAuthStore.getState().onboardingStatus).toBe('IN_PROGRESS');
      expect(useAuthStore.getState().onboardingStep).toBe(2);

      await saveOnboardingDraftAndStep(draft, 3);
      expect(useAuthStore.getState().onboardingStep).toBe(3);

      // Step 3 -> 4 with populated institution head (the exact previously failing transition!)
      await saveOnboardingDraftAndStep(draft, 4);
      expect(useAuthStore.getState().onboardingStep).toBe(4);
      expect(useAuthStore.getState().isAuthenticated).toBe(false);
      expect(await db.staff.count()).toBe(0);

      // Simulate browser refresh / restart before Step 4 commit: draft must reload completely
      const restoredDraft = await loadOnboardingDraft();
      expect(restoredDraft).toBeTruthy();
      expect(restoredDraft?.headmasterName).toBe('Md. Rafiqul Islam');
      expect(restoredDraft?.headmasterNameBn).toBe('মোঃ রফিকুল ইসলাম');
      expect(restoredDraft?.headmasterPdsId).toBe('PDS-202601');
      expect(restoredDraft?.district).toBe('Dhaka');

      // Step 4: Secure first-admin bootstrap
      const result = await completeOnboardingBootstrap(
        draft,
        { username: '109988', password: 'Synthetic-Strong-2026!' },
        { isBn: false }
      );

      expect(result.success).toBe(true);
      expect(result.headmasterStaffId).toBe(CANONICAL_HEADMASTER_STAFF_ID);
      expect(useAuthStore.getState().isOnboarded).toBe(true);
      expect(useAuthStore.getState().onboardingStatus).toBe('COMPLETED');
      expect(useAuthStore.getState().isAuthenticated).toBe(true);
      expect(useAuthStore.getState().activeRole).toBe('super_admin');

      // Verify durable Dexie records
      const staffRows = await db.staff.toArray();
      expect(staffRows).toHaveLength(1);
      expect(staffRows[0].id).toBe(CANONICAL_HEADMASTER_STAFF_ID);
      expect(staffRows[0].name).toBe('Md. Rafiqul Islam');
      expect(staffRows[0].nameBn).toBe('মোঃ রফিকুল ইসলাম');
      expect(staffRows[0].pdsId).toBe('PDS-202601');
      expect(staffRows[0].role).toBe('headmaster');

      const savedInst = await DatabaseProvider.getSettings('institution');
      expect(savedInst.headmasterStaffId).toBe(CANONICAL_HEADMASTER_STAFF_ID);
      expect(savedInst.name).toBe('Synthetic Model High School');
      expect(savedInst.addressEn || savedInst.address).toContain('District: Dhaka');
      expect(savedInst.addressBn).toContain('জেলা: Dhaka');

      expect(await db.classes.count()).toBeGreaterThanOrEqual(5);
      expect(await db.curriculumMappings.count()).toBeGreaterThanOrEqual(20);
      expect(await db.systemSettings.get('onboardingDraft')).toBeUndefined();

      // Verify login survives logout and localStorage clear
      await useAuthStore.getState().logout();
      localStorage.clear();
      const loginOk = await useAuthStore.getState().login('109988', 'Synthetic-Strong-2026!');
      expect(loginOk).toBe(true);
    });

    it('handles institution head name variants: Bengali only, English only, both, and blank', async () => {
      // A. Bengali only
      const bnOnly = createSyntheticDraft({ headmasterName: '', headmasterNameBn: 'ড. কামাল হোসেন' });
      const recBn = buildHeadmasterStaffRecord(bnOnly);
      expect(recBn).not.toBeNull();
      expect(recBn?.name).toBe('ড. কামাল হোসেন');
      expect(recBn?.nameBn).toBe('ড. কামাল হোসেন');

      // B. English only
      const enOnly = createSyntheticDraft({ headmasterName: 'Dr. Kamal Hossain', headmasterNameBn: '' });
      const recEn = buildHeadmasterStaffRecord(enOnly);
      expect(recEn).not.toBeNull();
      expect(recEn?.name).toBe('Dr. Kamal Hossain');
      expect(recEn?.nameBn).toBe('Dr. Kamal Hossain');

      // C. Both
      const both = createSyntheticDraft({
        headmasterName: 'Dr. Kamal Hossain',
        headmasterNameBn: 'ড. কামাল হোসেন',
      });
      const recBoth = buildHeadmasterStaffRecord(both);
      expect(recBoth?.name).toBe('Dr. Kamal Hossain');
      expect(recBoth?.nameBn).toBe('ড. কামাল হোসেন');

      // D. Genuinely blank -> completes cleanly with zero staff rows created
      const blankHead = createSyntheticDraft({
        headmasterName: '',
        headmasterNameBn: '',
        headmasterPdsId: '',
      });
      expect(buildHeadmasterStaffRecord(blankHead)).toBeNull();
      const res = await completeOnboardingBootstrap(
        blankHead,
        { username: 'admin_blank', password: 'Synthetic-Strong-2026!' },
        { isBn: true }
      );
      expect(res.headmasterStaffId).toBeNull();
      expect(await db.staff.count()).toBe(0);
    });

    it('supports diverse institution types, subtypes, optional wings, and custom bilingual locations', () => {
      const combos: Array<{
        type: OnboardingSetupDraft['institutionType'];
        subtype: OnboardingSetupDraft['institutionSubtype'];
        wings: OnboardingSetupDraft['academicWings'];
      }> = [
        { type: 'primary', subtype: 'government', wings: ['primary_wing'] },
        { type: 'secondary', subtype: 'mpo', wings: ['secondary_wing', 'primary_wing'] },
        { type: 'college', subtype: 'private', wings: ['higher_secondary_wing'] },
        { type: 'madrasah', subtype: 'mpo', wings: ['dakhil_wing', 'alim_wing'] },
      ];

      for (const combo of combos) {
        const draft = createSyntheticDraft({
          institutionType: combo.type,
          institutionSubtype: combo.subtype,
          academicWings: combo.wings,
          customLocations: [
            { id: 'uni_synthetic_custom', name: 'Synthetic Union', nameBn: 'সিন্থেটিক ইউনিয়ন', parentId: 'upz_savar' },
          ],
        });
        const bundle = buildOnboardingBootstrapBundle(draft);
        expect(bundle.institution.institutionType).toBe(combo.type);
        expect(bundle.academicClasses.length).toBeGreaterThan(0);
        expect(bundle.curriculumMappings.length).toBeGreaterThan(0);
        expect(bundle.learnedLocations?.some((l) => l.id === 'uni_synthetic_custom')).toBe(true);
      }
    });
  });

  describe('3. Failure Recovery, Validation, Back/Next, Retry Idempotency & Replay Blocking', () => {
    it('preserves draft across Step 3 back/next transitions and rejects invalid Step 2/3/4 inputs', async () => {
      const draft = createSyntheticDraft();
      await saveOnboardingDraftAndStep(draft, 3);
      await saveOnboardingDraftAndStep(draft, 2); // Back to Step 2
      await saveOnboardingDraftAndStep(draft, 3); // Forward to Step 3
      await saveOnboardingDraftAndStep(draft, 4); // Forward to Step 4

      const loaded = await loadOnboardingDraft();
      expect(loaded?.headmasterName).toBe(draft.headmasterName);
      expect(await db.staff.count()).toBe(0);

      expect(validateStep2Draft({ ...draft, name: '', nameBn: '' }, true).valid).toBe(false);
      expect(validateStep3Draft({ ...draft, email: 'not-an-email' }, false).valid).toBe(false);
      expect(validateStep4Credentials('admin', 'short', false).valid).toBe(false);
      expect(validateStep4Credentials('admin', 'admin12345', false).valid).toBe(true);
      expect(validateStep4Credentials('admin', 'password', true).valid).toBe(false);
    });

    it('recovers cleanly from an interrupted Step 4 HR persistence error without leaking auth or creating duplicates on retry', async () => {
      const draft = createSyntheticDraft();
      await saveOnboardingDraftAndStep(draft, 4);

      // Inject a transient failure specifically on the HR staff write
      const origInsert = DatabaseProvider.insertOrReplace.bind(DatabaseProvider);
      let failOnce = true;
      vi.spyOn(DatabaseProvider, 'insertOrReplace').mockImplementation(async (table, data) => {
        if (table === 'staff' && failOnce) {
          failOnce = false;
          throw new Error('Simulated transient IndexedDB write failure');
        }
        return origInsert(table, data);
      });

      await expect(
        completeOnboardingBootstrap(
          draft,
          { username: '109988', password: 'Synthetic-Strong-2026!' },
          { isBn: false }
        )
      ).rejects.toThrow(/Simulated transient IndexedDB write failure/);

      // Must roll back transient auth session and stay resumable (NOT onboarded, NOT authenticated)
      expect(useAuthStore.getState().isAuthenticated).toBe(false);
      expect(useAuthStore.getState().isOnboarded).toBe(false);
      expect(useAuthStore.getState().onboardingStatus).toBe('FAILED_RECOVERABLE');
      expect(await loadOnboardingDraft()).toBeTruthy();

      // Retry after transient error clears -> succeeds idempotently with exactly 1 headmaster record
      const retryRes = await completeOnboardingBootstrap(
        draft,
        { username: '109988', password: 'Synthetic-Strong-2026!' },
        { isBn: false }
      );
      expect(retryRes.success).toBe(true);
      expect(useAuthStore.getState().isOnboarded).toBe(true);
      expect(useAuthStore.getState().onboardingStatus).toBe('COMPLETED');

      const staffRows = await db.staff.toArray();
      expect(staffRows).toHaveLength(1);
      expect(staffRows[0].id).toBe(CANONICAL_HEADMASTER_STAFF_ID);
    });

    it('strictly blocks replaying completeOnboardingBootstrap or setOnboarded after completion', async () => {
      const draft = createSyntheticDraft();
      await completeOnboardingBootstrap(
        draft,
        { username: '109988', password: 'Original-Strong-2026!' },
        { isBn: false }
      );

      // Replay attempts MUST be rejected
      await expect(
        completeOnboardingBootstrap(
          draft,
          { username: 'attacker', password: 'Attacker-Strong-2026!' },
          { isBn: false }
        )
      ).rejects.toThrow(/already completed/i);

      await expect(
        useAuthStore.getState().setOnboarded('attacker', 'Attacker-Strong-2026!')
      ).rejects.toThrow(/already completed/i);

      // Original admin credential MUST still work and attacker credential MUST fail
      await useAuthStore.getState().logout();
      expect(await useAuthStore.getState().login('attacker', 'Attacker-Strong-2026!')).toBe(false);
      expect(await useAuthStore.getState().login('109988', 'Original-Strong-2026!')).toBe(true);
    });
  });

  describe('4. Desktop SQLite (electron/database.cjs) Atomic Bootstrap, Security & Upgrade Integrity', () => {
    it('executes atomic auth:setup with headmaster HR linkage, rejects unauth HR writes and replay, and preserves login', () => {
      let Database: any;
      try {
        Database = require('better-sqlite3');
      } catch {
        return; // Skip only if native binary unavailable
      }
      expect(Database).toBeTruthy();

      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'biddalok-onboarding-sqlite-'));
      const handlers = new Map<string, (...args: any[]) => any>();

      const mockElectron = {
        ipcMain: {
          handle: (channel: string, fn: (...args: any[]) => any) => handlers.set(channel, fn),
        },
        app: {
          getPath: () => tempDir,
          getAppPath: () => tempDir,
          isPackaged: false,
        },
        dialog: {},
        shell: {},
      };

      const Module = require('module');
      const origLoad = Module._load;
      Module._load = function (request: string, ...args: any[]) {
        if (request === 'electron') return mockElectron;
        return origLoad.call(this, request, ...args);
      };

      const dbModulePath = path.resolve(__dirname, '../../electron/database.cjs');
      delete require.cache[dbModulePath];
      let closeDatabase: (() => void) | null = null;

      try {
        const dbMod = require(dbModulePath);
        closeDatabase = dbMod.closeDatabase;
        dbMod.initDatabase({});

        const trustedEvent = {
          senderFrame: { url: 'file:///app/index.html' },
          sender: { mainFrame: null as any },
        };
        trustedEvent.sender.mainFrame = trustedEvent.senderFrame;

        const invoke = (ch: string, ...args: any[]) => handlers.get(ch)!(trustedEvent, ...args);

        // 1. Fresh DB status is NOT_STARTED
        const status0 = invoke('auth:status');
        expect(status0.success).toBe(true);
        expect(status0.state).toBe('NOT_STARTED');
        expect(status0.hasCompletedAdmin).toBe(false);

        // 2. Unauthenticated HR staff write MUST be denied
        const unauthStaff = invoke('db:invoke', 'insertOrReplace', 'staff', {
          id: 'staff_illegal',
          name: 'Illegal Staff',
          role: 'headmaster',
        }, '');
        expect(unauthStaff.success).toBe(false);
        expect(unauthStaff.error).toMatch(/Unauthorized/i);

        // 3. Scoped onboardingDraft write & read IS allowed before any admin exists
        const draft = createSyntheticDraft();
        const saveDraftRes = invoke(
          'db:invoke',
          'insertOrReplace',
          'system_settings',
          { key: 'onboardingDraft', value: JSON.stringify(draft) },
          ''
        );
        expect(saveDraftRes.success).toBe(true);

        const preAuthSettings = invoke('db:invoke', 'getAll', 'system_settings', {}, '');
        expect(preAuthSettings.success).toBe(true);
        expect(preAuthSettings.data.some((r: any) => r.key === 'onboardingDraft')).toBe(true);

        // 4. Atomic auth:setup commits admin + institution + academicClasses + linked headmaster in 1 transaction
        const bundle = buildOnboardingBootstrapBundle(draft);
        const setupRes = invoke('auth:setup', '109988', 'Desktop-Strong-2026!', {
          institution: bundle.institution,
          academicClasses: bundle.academicClasses,
          curriculums: bundle.curriculums,
          masterSubjects: bundle.masterSubjects,
          curriculumMappings: bundle.curriculumMappings,
          headmasterStaff: bundle.headmasterStaff,
        });
        expect(setupRes.success).toBe(true);
        expect(setupRes.token).toBeTruthy();
        expect(setupRes.headmasterStaffId).toBe(CANONICAL_HEADMASTER_STAFF_ID);

        // 5. Verify status is COMPLETED, draft is deleted, and exactly 1 linked headmaster exists
        const status1 = invoke('auth:status');
        expect(status1.state).toBe('COMPLETED');
        expect(status1.hasCompletedAdmin).toBe(true);

        const staffRead = invoke('db:invoke', 'getAll', 'staff', {}, setupRes.token);
        expect(staffRead.success).toBe(true);
        expect(staffRead.data).toHaveLength(1);
        expect(staffRead.data[0].id).toBe(CANONICAL_HEADMASTER_STAFF_ID);
        expect(staffRead.data[0].name).toBe('Md. Rafiqul Islam');
        expect(staffRead.data[0].nameBn).toBe('মোঃ রফিকুল ইসলাম');

        const settingsAfter = invoke('db:invoke', 'getAll', 'system_settings', {}, setupRes.token);
        expect(settingsAfter.data.some((r: any) => r.key === 'onboardingDraft')).toBe(false);
        const instRow = settingsAfter.data.find((r: any) => r.key === 'institution');
        expect(JSON.parse(instRow.value).headmasterStaffId).toBe(CANONICAL_HEADMASTER_STAFF_ID);

        // 6. Completed setup CANNOT be replayed and unauth onboardingDraft write is now DENIED
        const replayRes = invoke('auth:setup', 'hacker', 'Hacker-Strong-2026!', {
          institution: bundle.institution,
        });
        expect(replayRes.success).toBe(false);
        expect(replayRes.error).toMatch(/already completed/i);

        const postAuthDraftWrite = invoke(
          'db:invoke',
          'insertOrReplace',
          'system_settings',
          { key: 'onboardingDraft', value: '{}' },
          ''
        );
        expect(postAuthDraftWrite.success).toBe(false);

        // 7. Existing user can sign in with committed credentials
        const loginRes = invoke('auth:login', '109988', 'Desktop-Strong-2026!', '109988');
        expect(loginRes.success).toBe(true);
        expect(loginRes.user.role).toBe('super_admin');
      } finally {
        Module._load = origLoad;
        if (closeDatabase) {
          try {
            closeDatabase();
          } catch {}
        }
        try {
          fs.rmSync(tempDir, { recursive: true, force: true });
        } catch {}
      }
    });
  });
});
