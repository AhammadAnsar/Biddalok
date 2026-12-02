import { db } from '../db/database';
import { DatabaseProvider } from '../db/DatabaseProvider';
import { DocumentService, fileToUint8Array } from './documentService';
import { assertPermission } from '../security/guard';
import { recordAuditEvent } from '../security/auditLog';
import { useAuthStore } from '../store/useAuthStore';
import { useAppStore } from '../store/useAppStore';
import { HspEvidenceType } from '../pages/scholarships/hsp/hspFormDefinition';
import {
  HspCommitteeDecision,
  HspDecisionHistoryEntry,
  HspEvidenceAttachment,
  HspExternalPortalStatus,
  HspFinalizedSnapshot,
  HspStipendApplication,
  HspSyncConflictError,
} from '../pages/scholarships/hsp/hspTypes';
import {
  sanitizeHspApplicationForAudit,
  sanitizePaymentForActiveChannel,
  validateHspApplicationForFinalization,
} from '../pages/scholarships/hsp/hspValidation';
import {
  resolveHspApplicationFromSources,
  resolveInstitutionId,
} from '../pages/scholarships/hsp/hspDataResolver';
import { Institution, MasterLookupItem, Student } from '../types';
import { StudentEnrollmentRecord } from '../types/cca';
import { Guardian, StudentGuardian } from '../store/useGuardianStore';

/**
 * Relationally determines whether a student's special facility corresponds to
 * Government Stipend (উপবৃত্তি) using the institution's masterFacilities lookup table.
 */
export function isStipendFacilityMatch(
  facilityId?: string | null,
  facilityLabel?: string | null,
  masterFacilities?: MasterLookupItem[]
): boolean {
  if (facilityId === 'fac_stipend') return true;

  const list = masterFacilities || [];
  if (facilityId) {
    const matchedById = list.find((f) => f.id === facilityId);
    if (matchedById) {
      const n = `${matchedById.id} ${matchedById.name} ${matchedById.nameBn}`.toLowerCase();
      return n.includes('stipend') || n.includes('উপবৃত্তি');
    }
  }

  if (facilityLabel && facilityLabel.trim()) {
    const clean = facilityLabel.trim().toLowerCase();
    const matchedByLabel = list.find(
      (f) => f.name.trim().toLowerCase() === clean || f.nameBn.trim().toLowerCase() === clean
    );
    if (matchedByLabel) {
      if (matchedByLabel.id === 'fac_stipend') return true;
      const n = `${matchedByLabel.name} ${matchedByLabel.nameBn}`.toLowerCase();
      return n.includes('stipend') || n.includes('উপবৃত্তি');
    }
    return clean.includes('stipend') || clean.includes('উপবৃত্তি');
  }

  return false;
}

export interface BulkRegisterHspParams {
  students: Student[];
  institution: Institution;
  explicitAdmissionSession?: string;
  enrollments?: StudentEnrollmentRecord[];
  guardians?: Guardian[];
  studentGuardians?: StudentGuardian[];
  masterFacilities?: MasterLookupItem[];
}

export interface BulkRegisterHspResult {
  created: HspStipendApplication[];
  skippedExistingCount: number;
  updatedStudentIds: string[];
}

export class HspSyncConflictException extends Error {
  public readonly conflict: HspSyncConflictError;

  constructor(conflict: HspSyncConflictError) {
    super(
      `অন্য ডিভাইস বা সেশনে আবেদনটি ইতিমধ্যে হালনাগাদ হয়েছে (সর্বশেষ সংস্করণ: ${conflict.actualRevision})। নীরবে ওভাররাইট করা হয়নি; অনুগ্রহ করে পার্থক্য পর্যালোচনা করুন।`
    );
    this.name = 'HspSyncConflictException';
    this.conflict = conflict;
  }
}

export function getOrCreateLocalDeviceId(): string {
  try {
    const existing = localStorage.getItem('biddalok_device_id');
    if (existing) return existing;
    const generated = `dev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    localStorage.setItem('biddalok_device_id', generated);
    return generated;
  } catch {
    return 'dev_offline_local';
  }
}

function getCurrentActorInfo() {
  const auth = useAuthStore.getState();
  return {
    userId: auth.currentUser?.id || 'system',
    username: auth.currentUser?.username || 'system',
    name: auth.currentUser?.nameBn || auth.currentUser?.name || 'System User',
    role: auth.activeRole || 'unknown',
  };
}

/**
 * Enqueues an idempotent offline sync record in Dexie syncQueue (never duplicates identical revisions).
 */
async function enqueueIdempotentSyncOp(
  institutionId: string,
  domain: 'hspStipendApplications' | 'hspStipendEvidences',
  action: 'upsert' | 'delete',
  entityId: string,
  revision: number,
  payload: unknown
): Promise<void> {
  try {
    const actor = getCurrentActorInfo();
    const operationId = `sync_${domain}_${entityId}_${action}_r${revision}`;
    await db.syncQueue.put({
      id: operationId,
      operationId,
      deviceId: getOrCreateLocalDeviceId(),
      institutionId,
      actorId: actor.userId,
      domain,
      action,
      entityId,
      baseServerRevision: Math.max(0, revision - 1),
      payload: JSON.stringify(payload),
      status: 'pending',
      createdAt: new Date().toISOString(),
    });
  } catch (err) {
    console.warn('[HspStipendService] Offline syncQueue enqueue note:', err);
  }
}

/**
 * Keeps Zustand store mirror in sync for StudentProfileModal & StudentClassOverview without losing Dexie authority.
 */
async function refreshStoreHspMirror(institutionId: string): Promise<void> {
  try {
    const allApps = await db.hspStipendApplications
      .where('institutionId')
      .equals(institutionId)
      .toArray();

    // Update student stipendEligible flags cleanly based on active HSP applications
    const appStudentIds = new Set(allApps.map((a) => a.studentId));
    const currentStudents = useAppStore.getState().students || [];
    let studentChanged = false;
    const nextStudents = currentStudents.map((st) => {
      const hasApp = appStudentIds.has(st.id);
      if (hasApp && (!st.stipendEligible || !st.isStipend)) {
        studentChanged = true;
        return { ...st, stipendEligible: true, isStipend: true, stipend: true };
      }
      return st;
    });

    if (studentChanged) {
      useAppStore.setState({ students: nextStudents });
    }
  } catch {
    // non-fatal mirror refresh
  }
}

export const HspStipendService = {
  /**
   * Lists all HSP Stipend applications scoped strictly to the active institution.
   */
  async listApplications(institutionId: string): Promise<HspStipendApplication[]> {
    const list = await db.hspStipendApplications
      .where('institutionId')
      .equals(institutionId)
      .toArray();
    return list.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
  },

  /**
   * Lists all HSP Stipend applications for a specific student within the institution.
   */
  async listApplicationsByStudent(
    institutionId: string,
    studentId: string
  ): Promise<HspStipendApplication[]> {
    const list = await db.hspStipendApplications
      .where('studentId')
      .equals(studentId)
      .filter((a) => a.institutionId === institutionId)
      .toArray();
    return list.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
  },

  /**
   * Finds an existing application by composite relational key (institutionId + studentId + admissionSession).
   */
  async findByCompositeKey(
    institutionId: string,
    studentId: string,
    admissionSession: string
  ): Promise<HspStipendApplication | undefined> {
    return await db.hspStipendApplications
      .where('[institutionId+studentId+admissionSession]')
      .equals([institutionId, studentId, admissionSession])
      .first();
  },

  /**
   * Loads an application by ID, enforcing institution isolation.
   */
  async getApplication(
    id: string,
    institutionId: string
  ): Promise<HspStipendApplication | undefined> {
    const app = await db.hspStipendApplications.get(id);
    if (!app) return undefined;
    if (app.institutionId !== institutionId) {
      throw new Error('প্রতিষ্ঠানভিত্তিক অনুমতির সীমা লঙ্ঘন: অন্য প্রতিষ্ঠানের আবেদন দেখা যাবে না।');
    }
    return app;
  },

  /**
   * Lists all evidence attachments for a given application (institution-scoped).
   */
  async listEvidences(
    applicationId: string,
    institutionId: string
  ): Promise<HspEvidenceAttachment[]> {
    return await db.hspStipendEvidences
      .where('applicationId')
      .equals(applicationId)
      .filter((e) => e.institutionId === institutionId)
      .toArray();
  },

  /**
   * Saves a draft (or updated draft) application durably into Dexie with:
   * - Permission check ('scholarships:manage')
   * - Composite-key deduplication
   * - Optimistic concurrency check (never silently overwrites changes from another device!)
   * - Inactive payment channel sanitization
   * - Masked security audit logging
   */
  async saveDraft(
    application: HspStipendApplication,
    expectedRevision: number
  ): Promise<HspStipendApplication> {
    assertPermission('scholarships:manage', 'Save HSP Stipend Application Draft', {
      institutionId: application.institutionId,
      studentId: application.studentId,
    });

    const actor = getCurrentActorInfo();
    const now = new Date().toISOString();

    // Sanitize inactive payment channel fields before saving
    const sanitizedPayment = sanitizePaymentForActiveChannel(
      application.payment,
      application.guardianSelection
    );

    const saved = await db.transaction('rw', [db.hspStipendApplications, db.syncQueue], async () => {
      // Check existing by ID or composite key to prevent duplicates
      let existing = await db.hspStipendApplications.get(application.id);
      if (!existing && application.admissionSession) {
        existing = await db.hspStipendApplications
          .where('[institutionId+studentId+admissionSession]')
          .equals([
            application.institutionId,
            application.studentId,
            application.admissionSession,
          ])
          .first();
      }

      if (existing) {
        if (existing.institutionId !== application.institutionId) {
          throw new Error('অন্য প্রতিষ্ঠানের আবেদন সম্পাদনা অনুমোদিত নয়।');
        }
        if (existing.revision !== expectedRevision) {
          throw new HspSyncConflictException({
            code: 'SYNC_CONFLICT',
            applicationId: existing.id,
            expectedRevision,
            actualRevision: existing.revision,
            remoteRecord: existing,
            localAttempt: application,
          });
        }
      }

      const nextRevision = existing ? existing.revision + 1 : 1;
      const targetId = existing ? existing.id : application.id;

      const recordToPersist: HspStipendApplication = {
        ...application,
        id: targetId,
        payment: sanitizedPayment,
        workflowStatus: existing?.workflowStatus === 'finalized' ? 'finalized' : 'draft',
        // Preserve finalizedSnapshot immutability if already finalized!
        finalizedSnapshot: existing?.finalizedSnapshot ?? application.finalizedSnapshot,
        revision: nextRevision,
        deviceId: getOrCreateLocalDeviceId(),
        createdAt: existing?.createdAt || application.createdAt || now,
        updatedAt: now,
        createdByUserId: existing?.createdByUserId || actor.userId,
        updatedByUserId: actor.userId,
      };

      await db.hspStipendApplications.put(recordToPersist);
      await enqueueIdempotentSyncOp(
        recordToPersist.institutionId,
        'hspStipendApplications',
        'upsert',
        recordToPersist.id,
        recordToPersist.revision,
        recordToPersist
      );
      return recordToPersist;
    });

    // Mirror to desktop SQLite if present (non-blocking)
    DatabaseProvider.insertOrReplace('hsp_stipend_applications', {
      id: saved.id,
      institutionId: saved.institutionId,
      studentId: saved.studentId,
      programCode: saved.programCode,
      admissionSession: saved.admissionSession,
      currentSessionId: saved.currentSessionId || null,
      templateVersion: saved.templateVersion,
      workflowStatus: saved.workflowStatus,
      committeeDecision: saved.committeeReview.decision,
      hspMisSyncStatus: saved.hspMisSyncStatus,
      revision: saved.revision,
      deviceId: saved.deviceId,
      createdAt: saved.createdAt,
      updatedAt: saved.updatedAt,
      rawJson: JSON.stringify(saved),
    }).catch(() => {});

    recordAuditEvent({
      eventType: 'HSP_STIPEND_MUTATION',
      userId: actor.userId,
      username: actor.username,
      role: actor.role,
      action: 'HSP_STIPEND_SAVE_DRAFT',
      status: 'SUCCESS',
      details: sanitizeHspApplicationForAudit(saved),
    });

    await refreshStoreHspMirror(saved.institutionId);
    return saved;
  },

  /**
   * Finalizes an HSP Stipend application after full 30-question + payment + proof validation.
   * Freezes an immutable finalizedSnapshot so future profile changes NEVER alter historical PDFs.
   * Does NOT auto-set committee decision or external HSP-MIS entered/approved status!
   */
  async finalizeApplication(
    application: HspStipendApplication,
    expectedRevision: number
  ): Promise<HspStipendApplication> {
    assertPermission('scholarships:manage', 'Finalize HSP Stipend Application', {
      institutionId: application.institutionId,
      studentId: application.studentId,
    });

    const sanitizedPayment = sanitizePaymentForActiveChannel(
      application.payment,
      application.guardianSelection
    );
    const candidate: HspStipendApplication = {
      ...application,
      payment: sanitizedPayment,
    };

    const evidences = await this.listEvidences(candidate.id, candidate.institutionId);
    const validation = validateHspApplicationForFinalization(candidate, evidences);
    if (!validation.isValid) {
      throw new Error(validation.errors[0]?.messageBn || 'চূড়ান্ত করার আগে আবশ্যক তথ্য ও প্রমাণপত্র পূর্ণ করুন।');
    }

    const actor = getCurrentActorInfo();
    const now = new Date().toISOString();

    const snapshot: HspFinalizedSnapshot = {
      templateVersion: candidate.templateVersion,
      capturedAt: now,
      capturedByUserId: actor.userId,
      capturedByName: actor.name,
      studentInfo: { ...candidate.studentInfo },
      father: { ...candidate.father },
      mother: { ...candidate.mother },
      guardianSelection: candidate.guardianSelection as 'father' | 'mother' | 'other',
      otherGuardianRelation: candidate.otherGuardianRelation || '',
      selectedGuardian: { ...candidate.selectedGuardian },
      payment: { ...sanitizedPayment },
      permanentAddress: { ...candidate.permanentAddress },
      presentAddressSameAsPermanent: candidate.presentAddressSameAsPermanent,
      presentAddress: candidate.presentAddressSameAsPermanent
        ? { ...candidate.permanentAddress }
        : { ...candidate.presentAddress },
      institutionInfo: { ...candidate.institutionInfo },
      familyAnswers: JSON.parse(JSON.stringify(candidate.familyAnswers)),
      evidenceRefs: evidences.map((e) => ({
        id: e.id,
        evidenceType: e.evidenceType,
        labelBn: e.labelBn,
        documentId: e.documentId,
        fileName: e.fileName,
        sha256: e.sha256,
      })),
    };

    const finalized = await db.transaction(
      'rw',
      [db.hspStipendApplications, db.syncQueue],
      async () => {
        const existing = await db.hspStipendApplications.get(candidate.id);
        if (existing) {
          if (existing.institutionId !== candidate.institutionId) {
            throw new Error('অন্য প্রতিষ্ঠানের আবেদন চূড়ান্ত করা অনুমোদিত নয়।');
          }
          if (existing.revision !== expectedRevision) {
            throw new HspSyncConflictException({
              code: 'SYNC_CONFLICT',
              applicationId: existing.id,
              expectedRevision,
              actualRevision: existing.revision,
              remoteRecord: existing,
              localAttempt: candidate,
            });
          }
        }

        const nextRevision = existing ? existing.revision + 1 : 1;
        const persisted: HspStipendApplication = {
          ...candidate,
          workflowStatus: 'finalized',
          finalizedAt: now,
          finalizedByUserId: actor.userId,
          finalizedByName: actor.name,
          finalizedSnapshot: snapshot,
          // Keep HSP-MIS status untouched (never auto-marked entered/approved!)
          hspMisSyncStatus: existing?.hspMisSyncStatus || 'not_submitted',
          revision: nextRevision,
          deviceId: getOrCreateLocalDeviceId(),
          createdAt: existing?.createdAt || candidate.createdAt || now,
          updatedAt: now,
          updatedByUserId: actor.userId,
        };

        await db.hspStipendApplications.put(persisted);
        await enqueueIdempotentSyncOp(
          persisted.institutionId,
          'hspStipendApplications',
          'upsert',
          persisted.id,
          persisted.revision,
          persisted
        );
        return persisted;
      }
    );

    recordAuditEvent({
      eventType: 'HSP_STIPEND_MUTATION',
      userId: actor.userId,
      username: actor.username,
      role: actor.role,
      action: 'HSP_STIPEND_FINALIZE',
      status: 'SUCCESS',
      details: sanitizeHspApplicationForAudit(finalized),
    });

    await refreshStoreHspMirror(finalized.institutionId);
    return finalized;
  },

  /**
   * Records institutional verification committee decision (recommended / not_recommended / pending)
   * with separate permission enforcement ('scholarships:committee_decide') and immutable decision history.
   */
  async recordCommitteeDecision(params: {
    applicationId: string;
    institutionId: string;
    decision: HspCommitteeDecision;
    presidentNameBn?: string;
    memberNameBn?: string;
    memberSecretaryNameBn?: string;
    memberSecretaryStaffId?: string;
    remarks?: string;
    expectedRevision: number;
  }): Promise<HspStipendApplication> {
    assertPermission('scholarships:committee_decide', 'Record HSP Committee Decision', {
      institutionId: params.institutionId,
      applicationId: params.applicationId,
    });

    const actor = getCurrentActorInfo();
    const now = new Date().toISOString();

    const updated = await db.transaction(
      'rw',
      [db.hspStipendApplications, db.syncQueue],
      async () => {
        const existing = await db.hspStipendApplications.get(params.applicationId);
        if (!existing) {
          throw new Error('সংশ্লিষ্ট উপবৃত্তির আবেদন পাওয়া যায়নি।');
        }
        if (existing.institutionId !== params.institutionId) {
          throw new Error('অন্য প্রতিষ্ঠানের আবেদনে কমিটির সিদ্ধান্ত দেওয়া অনুমোদিত নয়।');
        }
        if (existing.revision !== params.expectedRevision) {
          throw new HspSyncConflictException({
            code: 'SYNC_CONFLICT',
            applicationId: existing.id,
            expectedRevision: params.expectedRevision,
            actualRevision: existing.revision,
            remoteRecord: existing,
            localAttempt: existing,
          });
        }

        const historyEntry: HspDecisionHistoryEntry = {
          id: `hist_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          decision: params.decision,
          previousDecision: existing.committeeReview.decision,
          remarks: params.remarks?.trim() || undefined,
          decidedByUserId: actor.userId,
          decidedByName: actor.name,
          decidedByRole: actor.role,
          decidedAt: now,
        };

        const nextRecord: HspStipendApplication = {
          ...existing,
          committeeReview: {
            ...existing.committeeReview,
            decision: params.decision,
            presidentNameBn: params.presidentNameBn ?? existing.committeeReview.presidentNameBn,
            memberNameBn: params.memberNameBn ?? existing.committeeReview.memberNameBn,
            memberSecretaryNameBn:
              params.memberSecretaryNameBn ?? existing.committeeReview.memberSecretaryNameBn,
            memberSecretaryStaffId:
              params.memberSecretaryStaffId ?? existing.committeeReview.memberSecretaryStaffId,
            decidedAt: now,
            decidedByUserId: actor.userId,
            decidedByName: actor.name,
            remarks: params.remarks?.trim() || undefined,
            decisionHistory: [...(existing.committeeReview.decisionHistory || []), historyEntry],
          },
          revision: existing.revision + 1,
          deviceId: getOrCreateLocalDeviceId(),
          updatedAt: now,
          updatedByUserId: actor.userId,
        };

        await db.hspStipendApplications.put(nextRecord);
        await enqueueIdempotentSyncOp(
          nextRecord.institutionId,
          'hspStipendApplications',
          'upsert',
          nextRecord.id,
          nextRecord.revision,
          nextRecord
        );
        return nextRecord;
      }
    );

    recordAuditEvent({
      eventType: 'HSP_STIPEND_MUTATION',
      userId: actor.userId,
      username: actor.username,
      role: actor.role,
      action: 'HSP_COMMITTEE_DECISION',
      status: 'SUCCESS',
      details: {
        ...sanitizeHspApplicationForAudit(updated),
        decision: params.decision,
      },
    });

    return updated;
  },

  /**
   * Explicitly records external HSP-MIS portal tracking status (strictly manual, never automatic).
   */
  async updateExternalPortalStatus(
    applicationId: string,
    institutionId: string,
    status: HspExternalPortalStatus,
    expectedRevision: number
  ): Promise<HspStipendApplication> {
    assertPermission('scholarships:committee_decide', 'Update HSP-MIS Portal Status', {
      institutionId,
      applicationId,
    });
    const actor = getCurrentActorInfo();
    const now = new Date().toISOString();

    return await db.transaction('rw', [db.hspStipendApplications, db.syncQueue], async () => {
      const existing = await db.hspStipendApplications.get(applicationId);
      if (!existing || existing.institutionId !== institutionId) {
        throw new Error('আবেদন পাওয়া যায়নি।');
      }
      if (existing.revision !== expectedRevision) {
        throw new HspSyncConflictException({
          code: 'SYNC_CONFLICT',
          applicationId: existing.id,
          expectedRevision,
          actualRevision: existing.revision,
          remoteRecord: existing,
          localAttempt: existing,
        });
      }
      const next: HspStipendApplication = {
        ...existing,
        hspMisSyncStatus: status,
        hspMisStatusUpdatedAt: now,
        hspMisStatusUpdatedBy: actor.name,
        revision: existing.revision + 1,
        updatedAt: now,
        updatedByUserId: actor.userId,
      };
      await db.hspStipendApplications.put(next);
      await enqueueIdempotentSyncOp(
        next.institutionId,
        'hspStipendApplications',
        'upsert',
        next.id,
        next.revision,
        next
      );
      return next;
    });
  },

  /**
   * Uploads and attaches a proof document via DocumentService with SHA-256 deduplication.
   */
  async attachEvidenceFile(params: {
    applicationId: string;
    institutionId: string;
    studentId: string;
    evidenceType: HspEvidenceType;
    labelBn: string;
    file: File | { name: string; type: string; bytes: Uint8Array };
  }): Promise<HspEvidenceAttachment> {
    assertPermission('scholarships:manage', 'Attach HSP Stipend Proof Document', {
      institutionId: params.institutionId,
      evidenceType: params.evidenceType,
    });

    const bytes =
      params.file instanceof File ? await fileToUint8Array(params.file) : params.file.bytes;
    const fileName = params.file.name;
    const mimeType = params.file.type || 'application/octet-stream';
    const docId = `doc_hsp_${params.applicationId}_${params.evidenceType}_${Date.now()}`;

    const stored = await DocumentService.storeDocument(
      {
        id: docId,
        ownerType: 'hsp_stipend_application',
        ownerId: params.applicationId,
        mimeType,
        byteSize: bytes.byteLength,
        source: 'hsp_stipend_evidence',
      },
      bytes
    );

    if (!stored.success) {
      throw new Error(stored.error || 'প্রমাণপত্র সংরক্ষণ ব্যর্থ হয়েছে।');
    }

    const actor = getCurrentActorInfo();
    const now = new Date().toISOString();

    return await db.transaction('rw', [db.hspStipendEvidences, db.syncQueue], async () => {
      // Deduplicate identical SHA-256 proof for same application & evidenceType
      const existingSameType = await db.hspStipendEvidences
        .where('[applicationId+evidenceType]')
        .equals([params.applicationId, params.evidenceType])
        .toArray();

      const duplicate = existingSameType.find(
        (e) => stored.sha256 && e.sha256 === stored.sha256
      );
      if (duplicate) {
        return duplicate;
      }

      const attachment: HspEvidenceAttachment = {
        id: `ev_${params.applicationId}_${params.evidenceType}_${Date.now().toString(36)}`,
        applicationId: params.applicationId,
        institutionId: params.institutionId,
        studentId: params.studentId,
        evidenceType: params.evidenceType,
        labelBn: params.labelBn,
        documentId: stored.id || docId,
        fileName,
        mimeType,
        byteSize: bytes.byteLength,
        sha256: stored.sha256,
        uploadedAt: now,
        uploadedByUserId: actor.userId,
      };

      await db.hspStipendEvidences.put(attachment);
      await enqueueIdempotentSyncOp(
        params.institutionId,
        'hspStipendEvidences',
        'upsert',
        attachment.id,
        1,
        attachment
      );
      return attachment;
    });
  },

  /**
   * Removes an evidence attachment (allowed while editing draft).
   */
  async removeEvidence(evidenceId: string, institutionId: string): Promise<void> {
    assertPermission('scholarships:manage', 'Remove HSP Stipend Proof Document', {
      institutionId,
      evidenceId,
    });
    const existing = await db.hspStipendEvidences.get(evidenceId);
    if (!existing) return;
    if (existing.institutionId !== institutionId) {
      throw new Error('অন্য প্রতিষ্ঠানের প্রমাণপত্র মুছা অনুমোদিত নয়।');
    }
    await db.hspStipendEvidences.delete(evidenceId);
  },

  /**
   * Deletes an HSP Stipend application & its evidence records permanently across Dexie,
   * desktop SQLite, legacy store mirror, and clears student stipend/specialFacility flags durably.
   */
  async deleteApplication(applicationId: string, institutionId: string): Promise<void> {
    assertPermission('scholarships:manage', 'Delete HSP Stipend Application', {
      institutionId,
      applicationId,
    });
    const actor = getCurrentActorInfo();

    const target = await db.hspStipendApplications.get(applicationId);
    if (!target) return;
    if (target.institutionId !== institutionId) {
      throw new Error('অন্য প্রতিষ্ঠানের আবেদন মুছা অনুমোদিত নয়।');
    }

    await db.transaction(
      'rw',
      [db.hspStipendApplications, db.hspStipendEvidences, db.syncQueue],
      async () => {
        await db.hspStipendApplications.delete(applicationId);
        const evs = await db.hspStipendEvidences
          .where('applicationId')
          .equals(applicationId)
          .toArray();
        if (evs.length > 0) {
          await db.hspStipendEvidences.bulkDelete(evs.map((e) => e.id));
        }
        await enqueueIdempotentSyncOp(
          institutionId,
          'hspStipendApplications',
          'delete',
          applicationId,
          target.revision + 1,
          { id: applicationId }
        );
      }
    );

    // 1. Delete from desktop SQLite mirror if active
    DatabaseProvider.bulkDelete('hsp_stipend_applications', [applicationId]).catch(() => {});

    // 2. Purge any matching legacy hspStipends entries so migration never resurrects the deleted record
    const storeState = useAppStore.getState();
    const legacyList = storeState.hspStipends || [];
    const nextLegacy = legacyList.filter(
      (r) =>
        r.id !== applicationId &&
        r.id !== target.migratedFromLegacyId &&
        !(
          r.studentId === target.studentId &&
          (!target.admissionSession || (r.sessionYear || '').trim() === target.admissionSession)
        )
    );
    if (nextLegacy.length !== legacyList.length) {
      useAppStore.setState({ hspStipends: nextLegacy });
      DatabaseProvider.saveSettings('hspStipends', nextLegacy).catch(() => {});
    }

    recordAuditEvent({
      eventType: 'HSP_STIPEND_MUTATION',
      userId: actor.userId,
      username: actor.username,
      role: actor.role,
      action: 'HSP_STIPEND_DELETE',
      status: 'SUCCESS',
      details: sanitizeHspApplicationForAudit(target),
    });

    // 3. Reset student stipend flags AND stipend specialFacility durably if no remaining HSP apps exist
    const remaining = await db.hspStipendApplications
      .where('studentId')
      .equals(target.studentId)
      .filter((a) => a.institutionId === institutionId)
      .count();

    if (remaining === 0) {
      const facilitiesMaster = storeState.masterFacilities || [];
      let updatedStudent: Student | null = null;
      const nextStudents = (storeState.students || []).map((st) => {
        if (st.id !== target.studentId) return st;
        const hasStipendFacility = isStipendFacilityMatch(
          st.specialFacilityId,
          st.specialFacility,
          facilitiesMaster
        );
        updatedStudent = {
          ...st,
          stipendEligible: false,
          isStipend: false,
          stipend: false,
          ...(hasStipendFacility ? { specialFacilityId: '', specialFacility: '' } : {}),
        };
        return updatedStudent;
      });

      if (updatedStudent) {
        useAppStore.setState({ students: nextStudents });
        await db.students.put(updatedStudent).catch(() => {});
        DatabaseProvider.insertOrReplace('students', updatedStudent).catch(() => {});
      }
    }
  },

  /**
   * Bulk registers selected students into the HSP Stipend Register (Dexie hspStipendApplications).
   * - Deduplicates cleanly by [institutionId + studentId + admissionSession] (zero duplicates)
   * - Pulls all existing student/guardian/enrollment/location/exam/committee records relationally
   * - Never hardcodes session or academic year
   * - Updates students' stipend flags and specialFacility relationally from masterFacilities
   */
  async bulkRegisterStudents(params: BulkRegisterHspParams): Promise<BulkRegisterHspResult> {
    assertPermission('scholarships:manage', 'Bulk Register HSP Stipend Applications', {
      count: params.students.length,
    });

    if (!params.students || params.students.length === 0) {
      return { created: [], skippedExistingCount: 0, updatedStudentIds: [] };
    }

    const storeState = useAppStore.getState();
    const institution = params.institution || storeState.institution;
    const institutionId = resolveInstitutionId(institution);
    const actor = getCurrentActorInfo();
    const deviceId = getOrCreateLocalDeviceId();
    const now = new Date().toISOString();

    let enrollments = params.enrollments;
    if (!enrollments) {
      try {
        enrollments = await db.enrollments.toArray();
      } catch {
        enrollments = [];
      }
    }

    let guardians = params.guardians;
    let studentGuardians = params.studentGuardians;
    if (!guardians || !studentGuardians) {
      try {
        guardians = (await db.table('guardians').toArray()) as Guardian[];
        studentGuardians = (await db.table('student_guardians').toArray()) as StudentGuardian[];
      } catch {
        guardians = [];
        studentGuardians = [];
      }
    }

    const existingApps = await db.hspStipendApplications
      .where('institutionId')
      .equals(institutionId)
      .toArray();
    const existingKeys = new Set(
      existingApps.map((a) => `${a.institutionId}::${a.studentId}::${a.admissionSession}`)
    );

    const created: HspStipendApplication[] = [];
    let skippedExistingCount = 0;
    const updatedStudentIds: string[] = [];

    for (const student of params.students) {
      const admissionSession = (
        student.admissionYear ||
        student.year ||
        params.explicitAdmissionSession ||
        student.session ||
        ''
      ).trim();

      const compKey = `${institutionId}::${student.id}::${admissionSession}`;
      if (existingKeys.has(compKey)) {
        skippedExistingCount++;
        updatedStudentIds.push(student.id);
        continue;
      }

      const resolved = resolveHspApplicationFromSources({
        institution,
        student,
        enrollments,
        guardians,
        studentGuardians,
        examResults: storeState.examResults || [],
        academicClasses: storeState.academicClasses || [],
        academicSections: storeState.academicSections || [],
        academicGroups: storeState.academicGroups || [],
        academicSessions: storeState.academicSessions || [],
        learnedLocations: storeState.learnedLocations || [],
        staff: storeState.staff || [],
        classTeacherAssignments: storeState.classTeacherAssignments || [],
        managingCommittee: storeState.managingCommittee,
        subCommittees: storeState.subCommittees || [],
        priorApplications: existingApps.filter((a) => a.studentId === student.id),
        explicitAdmissionSession: admissionSession,
        deviceId,
        currentUserId: actor.userId,
      });

      const appToSave: HspStipendApplication = {
        ...resolved.draft,
        admissionSession,
        studentInfo: {
          ...resolved.draft.studentInfo,
          admissionSession,
        },
        workflowStatus: 'draft',
        revision: 1,
        createdAt: now,
        updatedAt: now,
        createdByUserId: actor.userId,
        updatedByUserId: actor.userId,
      };

      created.push(appToSave);
      existingKeys.add(compKey);
      updatedStudentIds.push(student.id);
    }

    if (created.length > 0) {
      await db.transaction('rw', [db.hspStipendApplications, db.syncQueue], async () => {
        await db.hspStipendApplications.bulkPut(created);
        for (const app of created) {
          await enqueueIdempotentSyncOp(
            app.institutionId,
            'hspStipendApplications',
            'upsert',
            app.id,
            app.revision,
            app
          );
        }
      });

      // Mirror non-blockingly to desktop SQLite if present
      for (const saved of created) {
        DatabaseProvider.insertOrReplace('hsp_stipend_applications', {
          id: saved.id,
          institutionId: saved.institutionId,
          studentId: saved.studentId,
          programCode: saved.programCode,
          admissionSession: saved.admissionSession,
          currentSessionId: saved.currentSessionId || null,
          templateVersion: saved.templateVersion,
          workflowStatus: saved.workflowStatus,
          committeeDecision: saved.committeeReview.decision,
          hspMisSyncStatus: saved.hspMisSyncStatus,
          revision: saved.revision,
          deviceId: saved.deviceId,
          createdAt: saved.createdAt,
          updatedAt: saved.updatedAt,
          rawJson: JSON.stringify(saved),
        }).catch(() => {});
      }

      recordAuditEvent({
        eventType: 'HSP_STIPEND_MUTATION',
        userId: actor.userId,
        username: actor.username,
        role: actor.role,
        action: 'HSP_STIPEND_BULK_REGISTER',
        status: 'SUCCESS',
        details: {
          institutionId,
          createdCount: created.length,
          skippedExistingCount,
        },
      });
    }

    // Relationally sync stipend flag & specialFacilityId from masterFacilities on students
    const facilitiesMaster = params.masterFacilities || storeState.masterFacilities || [];
    const stipendMasterItem =
      facilitiesMaster.find((f) => f.id === 'fac_stipend') ||
      facilitiesMaster.find((f) =>
        `${f.name} ${f.nameBn}`.toLowerCase().includes('stipend') ||
        `${f.name} ${f.nameBn}`.includes('উপবৃত্তি')
      );

    const targetIdSet = new Set(updatedStudentIds);
    const currentStudents = useAppStore.getState().students || [];
    const changedStudents: Student[] = [];
    const nextStudents = currentStudents.map((st) => {
      if (!targetIdSet.has(st.id)) return st;
      const alreadyHasStipendFac = isStipendFacilityMatch(
        st.specialFacilityId,
        st.specialFacility,
        facilitiesMaster
      );
      if (st.stipendEligible && st.isStipend && alreadyHasStipendFac) return st;
      const updatedSt: Student = {
        ...st,
        stipendEligible: true,
        isStipend: true,
        stipend: true,
        ...(stipendMasterItem && !alreadyHasStipendFac
          ? {
              specialFacilityId: stipendMasterItem.id,
              specialFacility: stipendMasterItem.nameBn || stipendMasterItem.name,
            }
          : {}),
      };
      changedStudents.push(updatedSt);
      return updatedSt;
    });

    if (changedStudents.length > 0) {
      useAppStore.setState({ students: nextStudents });
      await db.students.bulkPut(changedStudents).catch(() => {});
      DatabaseProvider.bulkInsertOrReplace('students', changedStudents).catch(() => {});
    }

    return { created, skippedExistingCount, updatedStudentIds };
  },

  /**
   * Synchronizes students whose specialFacility was set to Stipend (via Bulk Edit or Enrollment)
   * directly into the HSP Stipend Register in Dexie (idempotently, zero duplicates).
   */
  async syncStudentsWithStipendFacility(
    studentsList: Student[],
    institution: Institution,
    masterFacilities?: MasterLookupItem[]
  ): Promise<BulkRegisterHspResult> {
    const storeState = useAppStore.getState();
    const facilities = masterFacilities || storeState.masterFacilities || [];
    const eligibleStudents = (studentsList || []).filter((s) =>
      isStipendFacilityMatch(s.specialFacilityId, s.specialFacility, facilities)
    );
    if (eligibleStudents.length === 0) {
      return { created: [], skippedExistingCount: 0, updatedStudentIds: [] };
    }
    return await this.bulkRegisterStudents({
      students: eligibleStudents,
      institution,
      masterFacilities: facilities,
    });
  },
};
