import {
  useAppStore,
  defaultClasses,
  defaultGroups,
  defaultSections,
  defaultSessions,
  defaultAdmissionYears,
} from '../store/useAppStore';
import { useAuthStore, checkIsOnboarded } from '../store/useAuthStore';
import { DatabaseProvider } from './DatabaseProvider';
import { isDesktopApp } from '../store/sqliteBridge';
import { get, del } from 'idb-keyval';
import {
  hydrateAllDexieData,
  migrateZustandToDexie,
} from './database';
import {
  getCurriculumMappingTombstones,
  getExamResultTombstones,
} from './canonicalPersistence';
import { migratePhase09Finance } from './migrations/phase09FinanceMigration';
import { runCcaPhase1MigrationAndSeed } from './migrations/ccaSchemaMigration';
import { runHspStipendMigration } from './migrations/hspStipendMigration';
import { runCanonicalUpgradeReconciliation } from './upgradeReconciliationService';
import { ensureNctb2025CurriculumSeed } from '../data/defaultCurriculumData';
import { getInstitutionProfile } from '../constants/institutionProfiles';
import { ALL_CURRICULUM_DEFINITIONS } from '../data/curriculumCatalogMaster';
import { buildAutomaticCurriculumActivation } from '../services/curriculumActivationService';
import {
  defaultDivisions,
  defaultDistricts,
  defaultUpazilas,
  defaultUnions,
  LocationItem,
} from '../constants/bdLocations';
import {
  migrateAcademicClassesWithCodes,
  sortAcademicSessionsDesc,
  sortAdmissionYearsDesc,
} from '../utils/academicOrdering';

export type StartupStage = 'open' | 'migrate' | 'reconcile' | 'hydrate' | 'ready' | 'error';

const mergeById = <T extends { id?: string; updatedAt?: string; createdAt?: string }>(
  a: T[],
  b: T[]
): T[] => {
  const map = new Map<string, T>();
  for (const item of [...(a || []), ...(b || [])]) {
    if (!item || typeof item !== 'object' || !item.id) continue;
    const prev = map.get(item.id);
    if (!prev) {
      map.set(item.id, item);
    } else {
      const prevTs = prev.updatedAt || prev.createdAt || '';
      const nextTs = item.updatedAt || item.createdAt || '';
      if (nextTs >= prevTs) map.set(item.id, { ...prev, ...item });
    }
  }
  return Array.from(map.values());
};

class Orchestrator {
  private stage: StartupStage = 'open';
  private lastError: string | null = null;
  private startupPromise: Promise<void> | null = null;

  public getStage(): StartupStage {
    return this.stage;
  }

  public getLastError(): string | null {
    return this.lastError;
  }

  public runStartupSequence(): Promise<void> {
    if (this.startupPromise) return this.startupPromise;
    this.startupPromise = this.executeStartupSequence().finally(() => {
      this.startupPromise = null;
    });
    return this.startupPromise;
  }

  private async executeStartupSequence() {
    const isDesktop = isDesktopApp();
    this.lastError = null;

    try {
      this.setStage('open');

      // Hydrate durable IndexedDB auth vault on Browser/PWA before login
      if (!isDesktop) {
        try {
          await useAuthStore.getState().hydrateAuthVault();
        } catch (err) {
          console.warn('[Startup] Auth vault pre-hydration note:', err);
        }
      }

      this.setStage('migrate');
      // Browser/PWA local Dexie schema migrations run ONLY on Browser/PWA (Desktop runs SQLite migrations in main process)
      if (!isDesktop) {
        try {
          await migratePhase09Finance();
        } catch (err) {
          console.error('[Startup] Phase 09 finance migration failed:', err);
        }

        try {
          await runCcaPhase1MigrationAndSeed();
        } catch (err) {
          console.warn('[Startup] CCAM Phase 1 schema & master seed check note:', err);
        }

        try {
          const curState = useAppStore.getState();
          await runHspStipendMigration({
            legacyRecords: curState.hspStipends || [],
            institution: curState.institution,
          });
        } catch (err) {
          console.warn('[Startup] HSP Stipend schema migration note:', err);
        }
      }

      this.setStage('reconcile');
      // Legacy idb-keyval blob migration applies ONLY to Browser/PWA (never writes Dexie on Desktop)
      if (!isDesktop) {
        const legacyJson = await get('biddalok-app-storage');
        if (legacyJson) {
          console.log('[Startup] Found legacy idb-keyval blob, migrating to canonical Dexie store...');
          const parsed = typeof legacyJson === 'string' ? JSON.parse(legacyJson) : legacyJson;
          await migrateZustandToDexie(parsed?.state || parsed, true);
          await del('biddalok-app-storage');
          console.log('[Startup] Legacy blob migrated and archived.');
        }
      }

      this.setStage('hydrate');
      const currentStore = useAppStore.getState();
      const patch: Record<string, any> = {};

      // 0. Public/Branding Settings (Works on both Desktop pre-login and Browser/PWA via DatabaseProvider)
      const persistedInstitution = await DatabaseProvider.getSettings('institution');
      if (persistedInstitution && (persistedInstitution.name || persistedInstitution.nameBn || persistedInstitution.eiin)) {
        const storeInst = currentStore.institution;
        patch.institution = { ...storeInst, ...persistedInstitution };
        // On desktop pre-login, public branding may omit private/confirmation metadata; never overwrite confirmed state
        if (
          storeInst?.institutionProfileConfirmed === true &&
          Boolean(storeInst?.institutionType && storeInst?.institutionSubtype) &&
          persistedInstitution.institutionProfileConfirmed === undefined
        ) {
          patch.institution = {
            ...patch.institution,
            institutionType: storeInst.institutionType,
            institutionSubtype: storeInst.institutionSubtype,
            institutionProfileConfirmed: true,
            institutionProfileConfirmedAt: storeInst.institutionProfileConfirmedAt,
          };
        }
      }

      const persistedAuthorityLogos = await DatabaseProvider.getSettings('authorityLogos');
      if (Array.isArray(persistedAuthorityLogos) && persistedAuthorityLogos.length > 0) {
        const { mergeAuthorityLogoSlots } = await import('../constants/authorityLogos');
        patch.authorityLogos = mergeAuthorityLogoSlots(persistedAuthorityLogos);
      }

      const persistedWebsiteConfig = await DatabaseProvider.getSettings('websiteConfig');
      if (persistedWebsiteConfig && typeof persistedWebsiteConfig === 'object') {
        const { createDefaultWebsiteConfig } = await import('../services/websitePublicProjector');
        const defaults = createDefaultWebsiteConfig();
        patch.websiteConfig = {
          ...defaults,
          ...persistedWebsiteConfig,
          appearance: { ...defaults.appearance, ...(persistedWebsiteConfig.appearance || {}) },
          seo: { ...defaults.seo, ...(persistedWebsiteConfig.seo || {}) },
          enabledPages: { ...defaults.enabledPages, ...(persistedWebsiteConfig.enabledPages || {}) },
          narratives: { ...defaults.narratives, ...(persistedWebsiteConfig.narratives || {}) },
          entityVisibility: {
            ...defaults.entityVisibility,
            ...(persistedWebsiteConfig.entityVisibility || {}),
          },
          githubDeploy: { ...defaults.githubDeploy, ...(persistedWebsiteConfig.githubDeploy || {}) },
        };
      }

      if (!isDesktop) {
        // Browser/PWA Authoritative Hydration (Dexie ONLY; never touches SQLite)
        const dexieData = await hydrateAllDexieData();

        if (Array.isArray(dexieData.students)) {
          patch.students = dexieData.students;
        }
        if (Array.isArray(dexieData.staff)) {
          patch.staff = dexieData.staff;
        }

        const startupTombstones = await getExamResultTombstones();
        if (Array.isArray(dexieData.examResults)) {
          patch.examResults = dexieData.examResults.filter((r: any) => r?.id && !startupTombstones.has(r.id));
        }

        // Canonical Academic Master Data: Single owner = Dexie tables.
        // Non-destructively migrate legacy systemSettings JSON copies once ONLY if the canonical table is empty.
        const hydrateCanonicalAcademicTable = async <T extends { id: string }>(
          domainKey: 'academicClasses' | 'academicGroups' | 'academicSections' | 'academicSessions' | 'admissionYears',
          dexieRows: T[] | undefined,
          storeFallback: T[] | undefined,
          defaults: T[]
        ): Promise<T[]> => {
          if (Array.isArray(dexieRows) && dexieRows.length > 0) {
            return dexieRows;
          }
          const legacySettingsCopy = await DatabaseProvider.getSettings(domainKey);
          const seedRows: T[] =
            Array.isArray(legacySettingsCopy) && legacySettingsCopy.length > 0
              ? legacySettingsCopy
              : Array.isArray(storeFallback) && storeFallback.length > 0
                ? storeFallback
                : defaults;
          try {
            await DatabaseProvider.replaceAll(domainKey, seedRows);
          } catch {
            // May be blocked pre-login when RBAC is active; post-login reconciliation will persist
          }
          return seedRows;
        };

        const persistedRetiredCodes = await DatabaseProvider.getSettings('retiredClassCodes');
        const retiredClassCodes: string[] = Array.isArray(persistedRetiredCodes)
          ? persistedRetiredCodes.filter((c: unknown): c is string => typeof c === 'string')
          : currentStore.retiredClassCodes || [];
        patch.retiredClassCodes = retiredClassCodes;

        const rawAcademicClasses = await hydrateCanonicalAcademicTable(
          'academicClasses',
          dexieData.academicClasses,
          currentStore.academicClasses,
          defaultClasses
        );
        const migratedClasses = migrateAcademicClassesWithCodes(rawAcademicClasses, {
          institutionType: (patch.institution || currentStore.institution)?.institutionType,
          retiredCodes: retiredClassCodes,
        });
        patch.academicClasses = migratedClasses.classes;
        if (migratedClasses.changed) {
          try {
            await DatabaseProvider.replaceAll('academicClasses', migratedClasses.classes);
          } catch {
            // Deferred if pre-login RBAC blocks write
          }
        }

        patch.academicGroups = await hydrateCanonicalAcademicTable(
          'academicGroups',
          dexieData.academicGroups,
          currentStore.academicGroups,
          defaultGroups
        );
        patch.academicSections = await hydrateCanonicalAcademicTable(
          'academicSections',
          dexieData.academicSections,
          currentStore.academicSections,
          defaultSections
        );
        patch.academicSessions = sortAcademicSessionsDesc(
          await hydrateCanonicalAcademicTable(
            'academicSessions',
            dexieData.academicSessions,
            currentStore.academicSessions,
            defaultSessions
          )
        );
        patch.admissionYears = sortAdmissionYearsDesc(
          await hydrateCanonicalAcademicTable(
            'admissionYears',
            dexieData.admissionYears,
            currentStore.admissionYears,
            defaultAdmissionYears
          )
        );

        if (Array.isArray(dexieData.issuedTestimonials) && dexieData.issuedTestimonials.length > 0) {
          patch.issuedTestimonials = dexieData.issuedTestimonials;
        }
        if (Array.isArray(dexieData.curriculums) && dexieData.curriculums.length > 0) {
          patch.curriculums = dexieData.curriculums;
        }

        // Curriculum reconciliation (single-authority canonical tables)
        const curriculumTombstones = await getCurriculumMappingTombstones();
        const rawMappings =
          Array.isArray(dexieData.curriculumMappings) && dexieData.curriculumMappings.length > 0
            ? dexieData.curriculumMappings
            : currentStore.curriculumMappings;
        const rawMasterSubs =
          Array.isArray(dexieData.masterSubjects) && dexieData.masterSubjects.length > 0
            ? dexieData.masterSubjects
            : currentStore.masterSubjects;
        const currCheck = ensureNctb2025CurriculumSeed(rawMappings, rawMasterSubs, curriculumTombstones);

        const effectiveInst = patch.institution || currentStore.institution;
        if (effectiveInst?.institutionType && effectiveInst?.institutionSubtype) {
          const prof = getInstitutionProfile(effectiveInst.institutionType, effectiveInst.institutionSubtype);
          const repaired = buildAutomaticCurriculumActivation({
            profile: prof,
            wings: effectiveInst.academicWings,
            approvedSpecializedGroups: effectiveInst.approvedSpecializedGroups,
            academicClasses: patch.academicClasses || currentStore.academicClasses || [],
            academicGroups: patch.academicGroups || currentStore.academicGroups || [],
            existingCurriculums: patch.curriculums || currentStore.curriculums || ALL_CURRICULUM_DEFINITIONS,
            existingMasterSubjects: currCheck.masterSubjects,
            existingMappings: currCheck.curriculumMappings,
            deletedTombstones: curriculumTombstones,
          });
          patch.curriculums = repaired.curriculums;
          patch.masterSubjects = repaired.masterSubjects;
          patch.curriculumMappings = repaired.curriculumMappings;
          patch.subjects = repaired.subjects;
        } else {
          patch.curriculumMappings = currCheck.curriculumMappings;
          patch.masterSubjects = currCheck.masterSubjects;
        }

        if (Array.isArray(dexieData.examRoutines) && dexieData.examRoutines.length > 0) patch.examRoutines = dexieData.examRoutines;
        if (Array.isArray(dexieData.classTeacherAssignments) && dexieData.classTeacherAssignments.length > 0) patch.classTeacherAssignments = dexieData.classTeacherAssignments;
        if (Array.isArray(dexieData.subjectTeacherAssignments) && dexieData.subjectTeacherAssignments.length > 0) patch.subjectTeacherAssignments = dexieData.subjectTeacherAssignments;
        if (Array.isArray(dexieData.payrollMonthlySheets) && dexieData.payrollMonthlySheets.length > 0) patch.payrollMonthlySheets = dexieData.payrollMonthlySheets;
        if (Array.isArray(dexieData.financialTransactions) && dexieData.financialTransactions.length > 0) patch.financialTransactions = dexieData.financialTransactions;
        if (Array.isArray(dexieData.followupCampaigns) && dexieData.followupCampaigns.length > 0) patch.followupCampaigns = dexieData.followupCampaigns;
        if (Array.isArray(dexieData.followupTeams) && dexieData.followupTeams.length > 0) patch.followupTeams = dexieData.followupTeams;
        if (Array.isArray(dexieData.followupAssignments) && dexieData.followupAssignments.length > 0) patch.followupAssignments = dexieData.followupAssignments;
        if (Array.isArray(dexieData.followupVisits) && dexieData.followupVisits.length > 0) patch.followupVisits = dexieData.followupVisits;

        await this.hydrateCommonSettings(patch, currentStore);
        patch.isAuthoritativeHydrated = true;
      }

      if (Object.keys(patch).length > 0) {
        useAppStore.setState(patch);
        useAppStore.getState().syncCurriculumToExamSubjects();
      }

      // On Web/PWA, run canonical upgrade reconciliation if authenticated or security bypass enabled
      if (!isDesktop) {
        try {
          await runCanonicalUpgradeReconciliation({
            getState: () => useAppStore.getState(),
            setState: (p) => useAppStore.setState(p),
          });
        } catch (err) {
          console.warn('[Startup] Web upgrade reconciliation deferred:', err);
        }
      }

      // Authoritative Onboarding State Machine Resolution (SQLite auth_users on Desktop / Dexie + IDB vault on Browser)
      await useAuthStore.getState().resolveAuthoritativeOnboardingStatus();

      this.setStage('ready');
      console.log('[Startup] Sequence complete. Application Ready.');
      useAuthStore.getState().setHasHydrated(true);
    } catch (e: any) {
      console.error('[Startup] Sequence failed:', e);
      this.lastError = e?.message || 'Startup sequence failed';
      this.setStage('error');
      await useAuthStore.getState().resolveAuthoritativeOnboardingStatus().catch(() => {
        useAuthStore.setState({ isOnboarded: checkIsOnboarded() });
      });
      useAuthStore.getState().setHasHydrated(true);
    }
  }

  private async hydrateCommonSettings(patch: Record<string, any>, currentStore: any) {
    const fromDbSchol = await DatabaseProvider.getSettings('scholarships');
    const mergedSchol = mergeById(
      Array.isArray(fromDbSchol) ? fromDbSchol : [],
      currentStore.scholarships || []
    );
    if (mergedSchol.length > 0) {
      patch.scholarships = mergedSchol;
    }

    const fromDbOtherSchol = await DatabaseProvider.getSettings('otherScholarships');
    const mergedOtherSchol = mergeById(
      Array.isArray(fromDbOtherSchol) ? fromDbOtherSchol : [],
      currentStore.otherScholarships || []
    );
    if (mergedOtherSchol.length > 0) {
      patch.otherScholarships = mergedOtherSchol;
    }

    const fromDbManagingCommittees = await DatabaseProvider.getSettings('managingCommitteesList');
    if (Array.isArray(fromDbManagingCommittees) && fromDbManagingCommittees.length > 0) {
      patch.managingCommitteesList = fromDbManagingCommittees;
    }
    const fromDbSubCommittees = await DatabaseProvider.getSettings('subCommittees');
    if (Array.isArray(fromDbSubCommittees) && fromDbSubCommittees.length > 0) {
      patch.subCommittees = fromDbSubCommittees;
    }

    const fromDbScholSettings = await DatabaseProvider.getSettings('scholarshipSettings');
    if (fromDbScholSettings && typeof fromDbScholSettings === 'object') {
      patch.scholarshipSettings = fromDbScholSettings;
    }
    const fromDbExamTerms = await DatabaseProvider.getSettings('examTerms');
    if (Array.isArray(fromDbExamTerms) && fromDbExamTerms.length > 0) {
      patch.examTerms = fromDbExamTerms;
    }
    const fromDbRankingPolicy = await DatabaseProvider.getSettings('examRankingPolicy');
    if (fromDbRankingPolicy && typeof fromDbRankingPolicy === 'object') {
      patch.examRankingPolicy = fromDbRankingPolicy;
    }
    const fromDbRooms = await DatabaseProvider.getSettings('rooms');
    if (Array.isArray(fromDbRooms) && fromDbRooms.length > 0) {
      patch.rooms = fromDbRooms;
    }
    const fromDbGrading = await DatabaseProvider.getSettings('gradingRules');
    if (Array.isArray(fromDbGrading) && fromDbGrading.length > 0) {
      patch.gradingRules = fromDbGrading;
    }
    const fromDbAdmit = await DatabaseProvider.getSettings('admitCardSettings');
    if (fromDbAdmit && typeof fromDbAdmit === 'object') {
      patch.admitCardSettings = fromDbAdmit;
    }
    const fromDbMarksheet = await DatabaseProvider.getSettings('marksheetSettings');
    if (fromDbMarksheet && typeof fromDbMarksheet === 'object') {
      patch.marksheetSettings = fromDbMarksheet;
    }

    // Locations Reconcile & National Database Guarantee
    const defaults = [...defaultDivisions, ...defaultDistricts, ...defaultUpazilas, ...defaultUnions];
    const fromDbLocs = await DatabaseProvider.getSettings('learnedLocations');
    let locsToUse: LocationItem[] =
      Array.isArray(fromDbLocs) && fromDbLocs.length > 0
        ? fromDbLocs
        : Array.isArray(currentStore.learnedLocations) && currentStore.learnedLocations.length > 0
          ? currentStore.learnedLocations
          : defaults;

    const existingIds = new Set(locsToUse.map((l: any) => l.id));
    const missing = defaults.filter((d) => !existingIds.has(d.id));
    if (missing.length > 0 || locsToUse.length < defaults.length) {
      const mergedMap = new Map<string, LocationItem>();
      defaults.forEach((d) => mergedMap.set(d.id, d));
      locsToUse.forEach((l: any) => {
        if (l && l.id) {
          mergedMap.set(l.id, mergedMap.has(l.id) ? { ...mergedMap.get(l.id)!, ...l } : l);
        }
      });
      locsToUse = Array.from(mergedMap.values());
    }
    patch.learnedLocations = locsToUse;

    // Master Lookup Tables Hydration
    const { defaultMasterParas, defaultMasterHouseNames, defaultMasterProfessions } = await import('../constants/masterLookups');
    const masterKeys = [
      'masterGenders', 'masterReligions', 'masterBloodGroups', 'masterNationalities',
      'masterMaritalStatuses', 'masterDisabilities', 'masterProfessions', 'masterRelations',
      'masterInstitutions', 'masterBoards', 'masterFacilities', 'masterPublicExams',
      'masterCommitteeTypes', 'masterBankPayments', 'masterParas', 'masterHouseNames',
    ] as const;

    for (const mk of masterKeys) {
      const fromDbMaster = await DatabaseProvider.getSettings(mk);
      if (Array.isArray(fromDbMaster)) {
        if (mk === 'masterParas') {
          const seenIds = new Set(fromDbMaster.map((i: any) => i?.id));
          const missingDefaults = defaultMasterParas.filter((d) => !seenIds.has(d.id));
          patch[mk] = [...fromDbMaster, ...missingDefaults];
        } else if (mk === 'masterProfessions') {
          const seenIds = new Set(fromDbMaster.map((i: any) => i?.id));
          const missingDefaults = defaultMasterProfessions.filter((d) => d.id === 'prof_na' && !seenIds.has(d.id));
          patch[mk] = fromDbMaster.length > 0 ? [...fromDbMaster, ...missingDefaults] : defaultMasterProfessions;
        } else if (mk === 'masterHouseNames') {
          const cur = Array.isArray((currentStore as any)[mk]) ? (currentStore as any)[mk] : defaultMasterHouseNames;
          const map = new Map<string, any>();
          [...fromDbMaster, ...cur].forEach((i: any) => {
            if (i?.id) map.set(i.id, i);
          });
          patch[mk] = Array.from(map.values());
        } else if (fromDbMaster.length > 0) {
          patch[mk] = fromDbMaster;
        }
      }
    }
  }

  /**
   * Runs immediately after user authentication in Desktop (Electron) mode.
   * MASTER RULE A: Strictly SQLite-only via DatabaseProvider. ZERO Dexie reads or mirror writes!
   */
  public async hydrateAuthenticatedDesktopData(): Promise<void> {
    if (!isDesktopApp()) return;
    if (this.startupPromise) {
      try {
        await this.startupPromise;
      } catch {
        // continue post-login recovery
      }
    }

    const currentStore = useAppStore.getState();
    const patch: Record<string, any> = {};

    // 1. Hydrate all canonical relational entity tables strictly from SQLite
    const entityDomains: Array<[string, string]> = [
      ['students', 'students'],
      ['staff', 'staff'],
      ['academicClasses', 'academicClasses'],
      ['academicGroups', 'academicGroups'],
      ['academicSections', 'academicSections'],
      ['academicSessions', 'academicSessions'],
      ['admissionYears', 'admissionYears'],
      ['curriculums', 'curriculums'],
      ['curriculumMappings', 'curriculumMappings'],
      ['masterSubjects', 'masterSubjects'],
      ['examRoutines', 'examRoutines'],
      ['classTeacherAssignments', 'classTeacherAssignments'],
      ['subjectTeacherAssignments', 'subjectTeacherAssignments'],
      ['payrollMonthlySheets', 'payrollMonthlySheets'],
      ['financialTransactions', 'financialTransactions'],
      ['issuedTestimonials', 'issuedTestimonials'],
      ['followupCampaigns', 'followupCampaigns'],
      ['followupTeams', 'followupTeams'],
      ['followupAssignments', 'followupAssignments'],
      ['followupVisits', 'followupVisits'],
    ];

    for (const [domain, stateKey] of entityDomains) {
      try {
        const rows = await DatabaseProvider.getAll<any>(domain);
        if (Array.isArray(rows)) {
          if (domain === 'students' || domain === 'staff') {
            patch[stateKey] = rows;
          } else if (rows.length > 0) {
            patch[stateKey] = rows;
          }
        }
      } catch (e) {
        console.warn(`[PostLoginHydrate] ${domain} read skipped:`, e);
      }
    }

    // 2. Exam Results strictly from SQLite (tombstone-aware, deduplicated by logical key, ZERO Dexie fallback/mirror)
    try {
      const tombstones = await getExamResultTombstones();
      const sqliteResults = await DatabaseProvider.getAll<any>('examResults');
      const liveSqlite = (Array.isArray(sqliteResults) ? sqliteResults : []).filter(
        (r) => r?.id && !tombstones.has(r.id)
      );

      const logicalKey = (r: any) =>
        `${r.examId || ''}::${r.studentId || ''}::${r.subjectId || r.subjectCode || ''}`;
      const canonicalByKey = new Map<string, any>();
      for (const r of liveSqlite) {
        canonicalByKey.set(logicalKey(r), r);
      }
      patch.examResults = Array.from(canonicalByKey.values());
    } catch (e) {
      console.warn('[PostLoginHydrate] examResults read skipped:', e);
    }

    // 3. Common institutional settings & master lookups strictly from SQLite system_settings
    await this.hydrateCommonSettings(patch, currentStore);

    // 3.5 Deterministic canonical class-code migration & master-data ordering (SQLite)
    try {
      const persistedRetired = await DatabaseProvider.getSettings('retiredClassCodes');
      const retiredCodes: string[] = Array.isArray(persistedRetired)
        ? persistedRetired.filter((c: unknown): c is string => typeof c === 'string')
        : currentStore.retiredClassCodes || [];
      patch.retiredClassCodes = retiredCodes;

      if (Array.isArray(patch.academicClasses) && patch.academicClasses.length > 0) {
        const migrated = migrateAcademicClassesWithCodes(patch.academicClasses, {
          institutionType: (patch.institution || currentStore.institution)?.institutionType,
          retiredCodes,
        });
        patch.academicClasses = migrated.classes;
        if (migrated.changed) {
          await DatabaseProvider.replaceAll('academicClasses', migrated.classes);
        }
      }
      if (Array.isArray(patch.academicSessions) && patch.academicSessions.length > 0) {
        patch.academicSessions = sortAcademicSessionsDesc(patch.academicSessions);
      }
      if (Array.isArray(patch.admissionYears) && patch.admissionYears.length > 0) {
        patch.admissionYears = sortAdmissionYearsDesc(patch.admissionYears);
      }
    } catch (e) {
      console.warn('[PostLoginHydrate] Academic master ordering/code migration note:', e);
    }

    patch.isAuthoritativeHydrated = true;
    if (Object.keys(patch).length > 0) {
      useAppStore.setState(patch);
      useAppStore.getState().syncCurriculumToExamSubjects();
    }

    // 4. Run canonical, idempotent Upgrade Reconciliation (WAL backup -> reconcile -> persist -> verify -> ledger)
    await runCanonicalUpgradeReconciliation({
      getState: () => useAppStore.getState(),
      setState: (p) => useAppStore.setState(p),
    });
  }

  private setStage(stage: StartupStage) {
    this.stage = stage;
    console.log(`[Startup] Stage: ${stage.toUpperCase()}`);
  }
}

export const startupOrchestrator = new Orchestrator();
