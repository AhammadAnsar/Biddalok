/**
 * শিক্ষার্থী → নতুন ভর্তি (Direct Student Enrollment & Excel Student Import)
 *
 * Restores Biddalok's simple, direct canonical enrollment workflow:
 *  - ম্যানুয়াল এনরোলমেন্ট (`StudentEnrollmentModal` -> `addStudent` / `updateStudent`)
 *  - শিক্ষার্থী ইমপোর্ট (`AddStudentHubModal` -> `bulkAddStudents`, plus Blank Excel Template & Smart Fill)
 *  - Direct 2-page Filled Official Admission Form download and Integrated Form Design Studio (`ফরম ডিজাইন সেটিংস`).
 *  - Actionable Review, Direct Admit & Permanent Delete decisions for historical archived applications.
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import * as XLSX from 'xlsx';
import {
  UserPlus,
  FileSpreadsheet,
  Sparkles,
  Download,
  FileText,
  Palette,
  Search,
  Eye,
  Edit3,
  Trash2,
  Users,
  CreditCard,
  ClipboardCheck,
  Archive,
  CheckCircle2,
  X,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { useAuthStore } from '../store/useAuthStore';
import { hasRolePermission } from '../security/permissions';
import { Student } from '../types';
import { StudentEnrollmentModal } from '../components/StudentEnrollmentModal';
import { AddStudentHubModal } from '../components/AddStudentHubModal';
import { SmartImportModal } from '../components/SmartImportModal';
import { StudentProfileModal } from '../components/StudentProfileModal';
import {
  AdmissionDocumentMode,
  AdmissionDocumentStudioModal,
} from '../components/admission/AdmissionDocumentStudioModal';
import {
  buildAdmissionDocumentPropsFromStudent,
  exportBulkStudentAdmissionFormsPdf,
  exportStudentAdmissionFormPdf,
  lookupStudentSelectionContext,
  StudentSelectionSnapshot,
} from '../utils/studentAdmissionDocumentMapper';
import {
  admitLegacyUnadmittedApplications,
  deleteLegacyUnadmittedApplications,
  exportLegacyUnadmittedApplicantsExcel,
  getLegacyUnadmittedApplicants,
  LegacyUnadmittedApplicantItem,
} from '../services/admission/enrolledSelectionService';
import { buildBlankStudentTemplateHeaders } from '../utils/studentFieldRegistry';
import { generateStudentId } from '../utils/generateId';
import { isClassMatch, isSessionMatch } from '../utils/academicRelations';
import { sortAcademicClasses, sortAcademicSessionsDesc } from '../utils/academicOrdering';
import { isActiveStudent } from '../utils/studentStatus';
import { toBengaliNumber } from '../utils/bengaliUtils';
import { notifyStudentAdded, notifyStudentUpdated, toast } from '../utils/toast';

const AdmissionEnrollment: React.FC = () => {
  const {
    students,
    addStudent,
    updateStudent,
    deleteStudent,
    bulkAddStudents,
    institution,
    staff,
    language,
    academicClasses,
    academicSections,
    academicGroups,
    academicSessions,
    designationPermissions,
  } = useAppStore();

  const { activeRole, currentUser } = useAuthStore();
  const isBn = language === 'bn';

  const allowedModules = useMemo(() => {
    if (activeRole === 'super_admin') return undefined;
    if (currentUser?.allowedModules) return currentUser.allowedModules;
    if (currentUser?.designationId) {
      const dp = designationPermissions?.find((p) => p.designationId === currentUser.designationId);
      if (dp) return dp.allowedModules;
    }
    return undefined;
  }, [activeRole, currentUser, designationPermissions]);

  const canCreate = Boolean(
    activeRole && hasRolePermission(activeRole, 'students:create', allowedModules)
  );
  const canEdit = Boolean(
    activeRole && hasRolePermission(activeRole, 'students:edit', allowedModules)
  );
  const canDelete = Boolean(
    activeRole && hasRolePermission(activeRole, 'students:delete', allowedModules)
  );

  const [searchTerm, setSearchTerm] = useState('');
  const [filterClassId, setFilterClassId] = useState('');
  const [filterSessionId, setFilterSessionId] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  // Modals
  const [showEnrollModal, setShowEnrollModal] = useState(false);
  const [editingStudent, setEditingStudent] = useState<Student | null>(null);
  const [smartPrefill, setSmartPrefill] = useState<Partial<Student> | null>(null);
  const [showHubModal, setShowHubModal] = useState(false);
  const [showSmartModal, setShowSmartModal] = useState(false);
  const [viewingStudent, setViewingStudent] = useState<Student | null>(null);

  // Integrated Admission Form & Design Studio modal state
  const [docStudioState, setDocStudioState] = useState<{
    student: Student;
    mode: AdmissionDocumentMode;
    selectionContext: StudentSelectionSnapshot;
  } | null>(null);
  const [exportingBulkPdf, setExportingBulkPdf] = useState(false);

  // Historical unadmitted legacy applicants review & decision state
  const [legacyUnadmitted, setLegacyUnadmitted] = useState<LegacyUnadmittedApplicantItem[]>([]);
  const [showLegacyModal, setShowLegacyModal] = useState(false);
  const [selectedLegacyAppIds, setSelectedLegacyAppIds] = useState<string[]>([]);
  const [legacyBusy, setLegacyBusy] = useState(false);

  const refreshLegacyUnadmitted = useCallback(async () => {
    const items = await getLegacyUnadmittedApplicants();
    setLegacyUnadmitted(items);
    setSelectedLegacyAppIds((prev) =>
      prev.filter((id) => items.some((it) => it.application.id === id))
    );
    if (items.length === 0) {
      setShowLegacyModal(false);
    }
  }, []);

  useEffect(() => {
    refreshLegacyUnadmitted();
  }, [refreshLegacyUnadmitted]);

  const sortedClasses = useMemo(() => sortAcademicClasses(academicClasses || []), [academicClasses]);
  const sortedSessions = useMemo(
    () => sortAcademicSessionsDesc(academicSessions || []),
    [academicSessions]
  );

  const activeStudentList = useMemo(
    () => [...(students || [])].filter((s) => isActiveStudent(s)).reverse(),
    [students]
  );

  const filteredStudents = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return activeStudentList.filter((s) => {
      if (filterClassId && !isClassMatch(s, filterClassId, academicClasses || [])) return false;
      if (filterSessionId && !isSessionMatch(s, filterSessionId, academicSessions || [])) return false;
      if (!q) return true;
      return (
        (s.name || '').toLowerCase().includes(q) ||
        (s.nameBn || '').toLowerCase().includes(q) ||
        (s.studentId || '').toLowerCase().includes(q) ||
        (s.formNo || '').toLowerCase().includes(q) ||
        (s.roll || '').toLowerCase().includes(q) ||
        (s.fatherMobile || '').toLowerCase().includes(q)
      );
    });
  }, [activeStudentList, filterClassId, filterSessionId, searchTerm, academicClasses, academicSessions]);

  const visibleStudents = useMemo(() => filteredStudents.slice(0, 25), [filteredStudents]);

  const handleSaveStudent = useCallback(
    async (data: Partial<Student>) => {
      if (editingStudent) {
        await updateStudent(editingStudent.id, data);
        notifyStudentUpdated(data.nameBn || data.name);
      } else {
        const newStudent: Student = {
          ...data,
          id: data.id || `std_${Date.now()}`,
        } as Student;
        await addStudent(newStudent);
        notifyStudentAdded(newStudent.nameBn || newStudent.name);
      }
      setShowEnrollModal(false);
      setEditingStudent(null);
      setSmartPrefill(null);
    },
    [editingStudent, updateStudent, addStudent]
  );

  const handleBulkExcelImport = useCallback(
    async (importedStudents: Student[]) => {
      await bulkAddStudents(importedStudents);
      toast.success(
        isBn
          ? `${toBengaliNumber(importedStudents.length)} জন শিক্ষার্থী সফলভাবে ভর্তি ও সংরক্ষিত হয়েছে!`
          : `${importedStudents.length} students enrolled and saved!`
      );
      setShowHubModal(false);
    },
    [bulkAddStudents, isBn]
  );

  const handleDownloadBlankTemplate = () => {
    const headerDefs = buildBlankStudentTemplateHeaders(isBn ? 'bn' : 'en');
    const ws = XLSX.utils.aoa_to_sheet([headerDefs.map((h) => h.header)]);
    ws['!cols'] = headerDefs.map((h) => ({
      wch: Math.max(16, h.header.length + 4),
      ...(h.textFormat ? { z: '@' } : {}),
    }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, isBn ? 'শিক্ষার্থী_তালিকা' : 'Students_Template');
    XLSX.writeFile(wb, `biddalok_student_template_${isBn ? 'bn' : 'en'}.xlsx`);
  };

  const openDocumentStudio = async (student: Student, mode: AdmissionDocumentMode = 'form') => {
    const selectionContext = await lookupStudentSelectionContext(student.id);
    setDocStudioState({ student, mode, selectionContext });
  };

  const handleSelectedAdmissionFormDownload = async () => {
    const targets = filteredStudents.filter((s) => selectedIds.includes(s.id));
    if (targets.length === 0) return;
    if (targets.length > 20) {
      toast.error(
        isBn
          ? 'হ্যাং এড়াতে একসাথে সর্বোচ্চ ২০ জন নির্বাচিত শিক্ষার্থীর ফরম PDF ডাউনলোড করুন।'
          : 'Select at most 20 students at once for PDF generation.'
      );
      return;
    }
    setExportingBulkPdf(true);
    try {
      await exportBulkStudentAdmissionFormsPdf({
        students: targets,
        institution,
        staff,
        academicClasses,
        academicSections,
        academicGroups,
        academicSessions,
        isBn,
      });
    } finally {
      setExportingBulkPdf(false);
    }
  };

  const handleDeleteLegacyApps = async (appIds: string[], isAll = false) => {
    if (appIds.length === 0) return;
    const ok = window.confirm(
      isBn
        ? isAll
          ? `আর্কাইভে থাকা সকল (${toBengaliNumber(appIds.length)}টি) অনিষ্পন্ন আবেদন স্থায়ীভাবে মুছে ফেলতে চান? এই কাজ আর ফিরিয়ে আনা যাবে না।`
          : `নির্বাচিত ${toBengaliNumber(appIds.length)}টি অনিষ্পন্ন আর্কাইভ আবেদন স্থায়ীভাবে মুছে ফেলতে চান?`
        : `Permanently delete ${appIds.length} archived unadmitted application(s)?`
    );
    if (!ok) return;
    setLegacyBusy(true);
    try {
      const res = await deleteLegacyUnadmittedApplications(appIds);
      toast.success(
        isBn
          ? `${toBengaliNumber(res.deletedCount)}টি আর্কাইভ আবেদন স্থায়ীভাবে মুছে ফেলা হয়েছে।`
          : `${res.deletedCount} archived application(s) permanently deleted.`
      );
      await refreshLegacyUnadmitted();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Failed to delete archived applications.');
    } finally {
      setLegacyBusy(false);
    }
  };

  const handleAdmitLegacyApps = async (appIds: string[]) => {
    if (appIds.length === 0) return;
    setLegacyBusy(true);
    try {
      const { createdStudents } = await admitLegacyUnadmittedApplications(appIds);
      if (createdStudents.length > 0) {
        useAppStore.setState((state) => ({
          students: [...createdStudents, ...(state.students || [])],
        }));
      }
      toast.success(
        isBn
          ? `${toBengaliNumber(createdStudents.length)} জন আবেদনকারীকে সরাসরি ভর্তি করে মূল শিক্ষার্থী তালিকায় যুক্ত করা হয়েছে!`
          : `${createdStudents.length} applicant(s) directly admitted into main student database!`
      );
      await refreshLegacyUnadmitted();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Failed to admit archived applications.');
    } finally {
      setLegacyBusy(false);
    }
  };

  const studioDocProps = useMemo(() => {
    if (!docStudioState) return null;
    return buildAdmissionDocumentPropsFromStudent({
      student: docStudioState.student,
      institution,
      staff,
      academicClasses,
      academicSections,
      academicGroups,
      academicSessions,
      selectionContext: docStudioState.selectionContext,
      isBn,
    });
  }, [
    docStudioState,
    institution,
    staff,
    academicClasses,
    academicSections,
    academicGroups,
    academicSessions,
    isBn,
  ]);

  return (
    <div className="space-y-5">
      {/* Cohesive Module Header & Smart Navigation */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2.5">
              <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">
                {isBn ? 'নতুন ভর্তি' : 'New Admission'}
              </h1>
              <span className="px-2.5 py-0.5 text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 rounded-full">
                {isBn
                  ? `${toBengaliNumber(activeStudentList.length)} জন ভর্তিকৃত`
                  : `${activeStudentList.length} Enrolled`}
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              {isBn
                ? 'ম্যানুয়াল এনরোলমেন্ট বা এক্সেল ইমপোর্টের মাধ্যমে সরাসরি শিক্ষার্থী ভর্তি ও পূরণকৃত ভর্তি ফরম ডাউনলোড।'
                : 'Enroll students directly via Manual Form or Excel Import and download filled official admission forms.'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            {canCreate && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setEditingStudent(null);
                    setSmartPrefill(null);
                    setShowEnrollModal(true);
                  }}
                  className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-semibold cursor-pointer shadow-xs"
                >
                  <UserPlus className="w-4 h-4" />
                  <span>{isBn ? 'ম্যানুয়াল এনরোলমেন্ট' : 'Manual Enrollment'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => setShowHubModal(true)}
                  className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-semibold cursor-pointer shadow-xs"
                >
                  <FileSpreadsheet className="w-4 h-4" />
                  <span>{isBn ? 'শিক্ষার্থী ইমপোর্ট' : 'Student Import'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => setShowSmartModal(true)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 text-slate-800 dark:text-slate-100 font-semibold cursor-pointer"
                >
                  <Sparkles className="w-3.5 h-3.5 text-indigo-600" />
                  <span>{isBn ? 'স্মার্ট ফিল' : 'Smart Fill'}</span>
                </button>
              </>
            )}

            <button
              type="button"
              onClick={handleDownloadBlankTemplate}
              className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 text-slate-700 dark:text-slate-200 font-semibold cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{isBn ? 'এক্সেল টেমপ্লেট' : 'Excel Template'}</span>
            </button>
          </div>
        </div>

        {/* Smart Unified Student Sub-Module Navigation */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-100 dark:border-slate-800 text-xs">
          <div className="flex items-center gap-2 overflow-x-auto no-scrollbar">
            <span className="px-3.5 py-1.5 rounded-xl bg-indigo-600 text-white font-bold">
              {isBn ? 'নতুন ভর্তি' : 'New Admission'}
            </span>
            <Link
              to="/students/admission-selection"
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 text-slate-700 dark:text-slate-200 font-bold transition-colors"
            >
              <ClipboardCheck className="w-3.5 h-3.5 text-emerald-600" />
              <span>{isBn ? 'ভর্তি নির্বাচন (পরীক্ষা ও লটারি)' : 'Admission Selection'}</span>
            </Link>
            <Link
              to="/students/list"
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 text-slate-700 dark:text-slate-200 font-bold transition-colors"
            >
              <Users className="w-3.5 h-3.5 text-slate-600" />
              <span>{isBn ? 'শিক্ষার্থী তালিকা' : 'Student List'}</span>
            </Link>
          </div>

          {visibleStudents.length > 0 && (
            <button
              type="button"
              onClick={() => openDocumentStudio(visibleStudents[0], 'form')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-50 font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
            >
              <Palette className="w-3.5 h-3.5 text-indigo-600" />
              <span>{isBn ? 'ফরম ডিজাইন সেটিংস' : 'Form Design Settings'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Actionable Decision Notice for Historical Unresolved Legacy Applicants */}
      {legacyUnadmitted.length > 0 && (
        <div className="bg-amber-50/90 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2.5 text-amber-950 dark:text-amber-200">
            <Archive className="w-4 h-4 shrink-0 text-amber-700" />
            <span className="font-medium">
              {isBn
                ? `পূর্ববর্তী ভর্তি কার্যক্রমের ${toBengaliNumber(legacyUnadmitted.length)}টি অনিষ্পন্ন আবেদন আর্কাইভে সংরক্ষিত আছে। এগুলো পর্যালোচনা করে সরাসরি ভর্তি অথবা স্থায়ীভাবে মুছে ফেলার সিদ্ধান্ত নিন।`
                : `${legacyUnadmitted.length} historical unadmitted application(s) exist in archive. Review to admit directly or delete permanently.`}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setSelectedLegacyAppIds(legacyUnadmitted.map((x) => x.application.id));
                setShowLegacyModal(true);
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-amber-900 hover:bg-amber-950 text-white font-bold cursor-pointer"
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>{isBn ? 'আর্কাইভ দেখুন ও সিদ্ধান্ত নিন' : 'Review & Decide'}</span>
            </button>

            <button
              type="button"
              onClick={() => exportLegacyUnadmittedApplicantsExcel(legacyUnadmitted, isBn)}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-amber-300 bg-white hover:bg-amber-100 text-amber-950 font-semibold cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{isBn ? 'Excel ডাউনলোড' : 'Export Excel'}</span>
            </button>

            {(canDelete || canEdit) && (
              <button
                type="button"
                disabled={legacyBusy}
                onClick={() =>
                  handleDeleteLegacyApps(
                    legacyUnadmitted.map((x) => x.application.id),
                    true
                  )
                }
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-rose-300 bg-rose-50 hover:bg-rose-100 text-rose-800 font-semibold cursor-pointer disabled:opacity-50"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{isBn ? 'সব স্থায়ীভাবে মুছুন' : 'Delete All Permanently'}</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Enrolled Students Table */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
        <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[240px]">
            <div className="relative flex-1 max-w-xs">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder={
                  isBn
                    ? 'নাম, আইডি, ফরম নং বা মোবাইল খুঁজুন...'
                    : 'Search name, ID, form no or mobile...'
                }
                className="w-full pl-8 pr-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-800"
              />
            </div>

            <select
              value={filterClassId}
              onChange={(e) => setFilterClassId(e.target.value)}
              className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800"
            >
              <option value="">{isBn ? 'সকল শ্রেণি' : 'All Classes'}</option>
              {sortedClasses.map((c) => (
                <option key={c.id} value={c.id}>
                  {isBn ? c.nameBn || c.name : c.name}
                </option>
              ))}
            </select>

            <select
              value={filterSessionId}
              onChange={(e) => setFilterSessionId(e.target.value)}
              className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800"
            >
              <option value="">{isBn ? 'সকল সেশন' : 'All Sessions'}</option>
              {sortedSessions.map((s) => (
                <option key={s.id} value={s.id}>
                  {isBn ? s.nameBn || s.name : s.name}
                </option>
              ))}
            </select>
          </div>

          {selectedIds.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={exportingBulkPdf}
                onClick={handleSelectedAdmissionFormDownload}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-indigo-200 bg-indigo-50 text-indigo-900 hover:bg-indigo-100 font-semibold cursor-pointer disabled:opacity-50"
              >
                <Download className="w-3.5 h-3.5" />
                <span>
                  {exportingBulkPdf
                    ? isBn
                      ? 'PDF তৈরি হচ্ছে...'
                      : 'Generating...'
                    : isBn
                      ? `নির্বাচিত ভর্তি ফরম PDF (${toBengaliNumber(selectedIds.length)})`
                      : `Selected Forms PDF (${selectedIds.length})`}
                </span>
              </button>
              <button
                type="button"
                onClick={() => setSelectedIds([])}
                className="px-3 py-2 rounded-xl border border-slate-200 hover:bg-slate-50 font-semibold text-slate-600 cursor-pointer"
              >
                {isBn ? 'নির্বাচন মুছুন' : 'Clear'}
              </button>
            </div>
          )}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300">
                <th className="px-3.5 py-2.5 w-9">
                  <input
                    type="checkbox"
                    checked={
                      visibleStudents.length > 0 &&
                      visibleStudents.every((s) => selectedIds.includes(s.id))
                    }
                    onChange={(e) =>
                      setSelectedIds(e.target.checked ? visibleStudents.map((s) => s.id) : [])
                    }
                    aria-label="Select all visible"
                    className="rounded text-indigo-600 cursor-pointer"
                  />
                </th>
                <th className="px-3.5 py-2.5 font-semibold">{isBn ? 'আইডি / ফরম নং' : 'Student / Form ID'}</th>
                <th className="px-3.5 py-2.5 font-semibold">{isBn ? 'শিক্ষার্থীর নাম' : 'Student Name'}</th>
                <th className="px-3.5 py-2.5 font-semibold">{isBn ? 'শ্রেণি, শাখা ও রোল' : 'Class, Section & Roll'}</th>
                <th className="px-3.5 py-2.5 font-semibold">{isBn ? 'পিতা ও মোবাইল' : 'Father & Mobile'}</th>
                <th className="px-3.5 py-2.5 font-semibold">{isBn ? 'ভর্তি ফি' : 'Fee'}</th>
                <th className="px-3.5 py-2.5 font-semibold text-right">{isBn ? 'ভর্তি ফরম ও কার্যক্রম' : 'Admission Form & Actions'}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {visibleStudents.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-6 py-12 text-center text-slate-500">
                    <Users className="w-8 h-8 mx-auto text-slate-300 mb-2" />
                    <div className="font-semibold text-sm text-slate-700 dark:text-slate-300">
                      {isBn ? 'কোনো ভর্তিকৃত শিক্ষার্থী পাওয়া যায়নি' : 'No enrolled students found'}
                    </div>
                    <p className="text-xs text-slate-400 mt-1">
                      {isBn
                        ? 'উপরের "ম্যানুয়াল এনরোলমেন্ট" বা "শিক্ষার্থী ইমপোর্ট" বাটন ব্যবহার করে সরাসরি শিক্ষার্থী ভর্তি করুন।'
                        : 'Use Manual Enrollment or Student Import above to enroll students directly.'}
                    </p>
                  </td>
                </tr>
              ) : (
                visibleStudents.map((student) => {
                  const isChecked = selectedIds.includes(student.id);
                  return (
                    <tr
                      key={student.id}
                      className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition-colors"
                    >
                      <td className="px-3.5 py-2.5">
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() =>
                            setSelectedIds((prev) =>
                              isChecked
                                ? prev.filter((id) => id !== student.id)
                                : [...prev, student.id]
                            )
                          }
                          aria-label={student.studentId}
                          className="rounded text-indigo-600 cursor-pointer"
                        />
                      </td>
                      <td className="px-3.5 py-2.5 font-mono">
                        <div className="font-bold text-slate-900 dark:text-slate-100">
                          {student.studentId}
                        </div>
                        {student.formNo && (
                          <div className="text-[11px] text-slate-500">
                            {isBn ? `ফরম: ${student.formNo}` : `Form: ${student.formNo}`}
                          </div>
                        )}
                      </td>
                      <td className="px-3.5 py-2.5">
                        <div className="font-semibold text-slate-900 dark:text-slate-100">
                          {isBn ? student.nameBn || student.name : student.name || student.nameBn}
                        </div>
                        {student.nameBn && student.name && (
                          <div className="text-[11px] text-slate-500">
                            {isBn ? student.name : student.nameBn}
                          </div>
                        )}
                      </td>
                      <td className="px-3.5 py-2.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="px-2 py-0.5 rounded bg-indigo-50 text-indigo-800 font-semibold">
                            {student.class}
                          </span>
                          {student.section && student.section !== 'প্রযোজ্য নয়' && (
                            <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700">
                              {student.section}
                            </span>
                          )}
                          <span className="font-semibold text-slate-700 dark:text-slate-300">
                            {isBn
                              ? `রোল ${toBengaliNumber(student.roll || '-')}`
                              : `Roll ${student.roll || '-'}`}
                          </span>
                        </div>
                      </td>
                      <td className="px-3.5 py-2.5">
                        <div className="text-slate-700 dark:text-slate-300">
                          {(isBn ? student.fatherNameBn : student.fatherName) ||
                            student.fatherName ||
                            student.guardianName ||
                            '-'}
                        </div>
                        <div className="font-mono text-[11px] text-slate-500">
                          {student.fatherMobile || student.guardianMobile || '-'}
                        </div>
                      </td>
                      <td className="px-3.5 py-2.5">
                        {student.admissionPayment ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 font-semibold">
                            <CreditCard className="w-3 h-3" />
                            ৳{isBn ? toBengaliNumber(student.admissionPayment) : student.admissionPayment}
                          </span>
                        ) : (
                          <span className="text-slate-400">-</span>
                        )}
                      </td>
                      <td className="px-3.5 py-2.5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              exportStudentAdmissionFormPdf({
                                student,
                                institution,
                                staff,
                                academicClasses,
                                academicSections,
                                academicGroups,
                                academicSessions,
                                isBn,
                              })
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-indigo-200 bg-indigo-50/80 hover:bg-indigo-100 text-indigo-900 font-semibold cursor-pointer"
                            title={isBn ? 'পূরণকৃত ভর্তি ফরম ডাউনলোড (২ পাতা PDF)' : 'Download Filled Admission Form (2-page PDF)'}
                          >
                            <Download className="w-3.5 h-3.5" />
                            <span>{isBn ? 'ভর্তি ফরম' : 'Form PDF'}</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => openDocumentStudio(student, 'form')}
                            className="p-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-700 cursor-pointer"
                            title={isBn ? 'ফরম প্রিভিউ, প্রবেশপত্র/নিশ্চায়ন ও ডিজাইন সেটিংস' : 'Preview Form, Confirmation & Design Studio'}
                          >
                            <FileText className="w-3.5 h-3.5" />
                          </button>

                          <button
                            type="button"
                            onClick={() => setViewingStudent(student)}
                            className="p-1.5 rounded-lg text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 cursor-pointer"
                            title={isBn ? 'প্রোফাইল দেখুন' : 'View Profile'}
                          >
                            <Eye className="w-4 h-4" />
                          </button>

                          {canEdit && (
                            <button
                              type="button"
                              onClick={() => {
                                setEditingStudent(student);
                                setShowEnrollModal(true);
                              }}
                              className="p-1.5 rounded-lg text-slate-500 hover:text-emerald-600 hover:bg-emerald-50 cursor-pointer"
                              title={isBn ? 'সম্পাদনা' : 'Edit'}
                            >
                              <Edit3 className="w-4 h-4" />
                            </button>
                          )}

                          {canDelete && (
                            <button
                              type="button"
                              onClick={async () => {
                                const ok = window.confirm(
                                  isBn
                                    ? `"${student.nameBn || student.name}"-এর রেকর্ড স্থায়ীভাবে মুছে ফেলতে চান?`
                                    : `Delete student "${student.name}"?`
                                );
                                if (!ok) return;
                                try {
                                  await deleteStudent(student.id);
                                  setSelectedIds((prev) => prev.filter((id) => id !== student.id));
                                  toast.success(
                                    isBn
                                      ? 'শিক্ষার্থীর তথ্য স্থায়ীভাবে মুছে ফেলা হয়েছে।'
                                      : 'Student deleted permanently.'
                                  );
                                } catch (err: unknown) {
                                  toast.error(
                                    err instanceof Error
                                      ? err.message
                                      : isBn
                                        ? 'শিক্ষার্থী মুছতে সমস্যা হয়েছে।'
                                        : 'Delete failed.'
                                  );
                                }
                              }}
                              className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
                              title={isBn ? 'মুছুন' : 'Delete'}
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Legacy Archived Applications Review & Decision Modal */}
      {showLegacyModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-label={isBn ? 'আর্কাইভ আবেদন পর্যালোচনা ও সিদ্ধান্ত' : 'Review Archived Applications'}
            className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-2xl w-full max-w-4xl max-h-[88vh] flex flex-col overflow-hidden text-xs"
          >
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
                  {isBn
                    ? `পূর্ববর্তী আর্কাইভকৃত অনিষ্পন্ন আবেদন (${toBengaliNumber(legacyUnadmitted.length)}টি)`
                    : `Archived Unadmitted Applications (${legacyUnadmitted.length})`}
                </h2>
                <p className="text-slate-500 mt-0.5">
                  {isBn
                    ? 'আবেদনগুলো যাচাই করে সরাসরি ভর্তি তালিকায় যুক্ত করুন অথবা স্থায়ীভাবে মুছে ফেলুন।'
                    : 'Select archived applications to directly admit as students or permanently delete.'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowLegacyModal(false)}
                className="p-1.5 rounded-lg hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="px-5 py-3 bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
              {/* Left-aligned bulk selection controls */}
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setSelectedLegacyAppIds(legacyUnadmitted.map((x) => x.application.id))}
                  className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 font-semibold cursor-pointer"
                >
                  {isBn ? 'সবাই নির্বাচন' : 'Select All'}
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedLegacyAppIds([])}
                  className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 font-semibold cursor-pointer"
                >
                  {isBn ? 'নির্বাচন মুছুন' : 'Clear Selection'}
                </button>
                <span className="text-slate-500 font-medium">
                  {isBn
                    ? `নির্বাচিত: ${toBengaliNumber(selectedLegacyAppIds.length)}টি`
                    : `Selected: ${selectedLegacyAppIds.length}`}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {canCreate && (
                  <button
                    type="button"
                    disabled={legacyBusy || selectedLegacyAppIds.length === 0}
                    onClick={() => handleAdmitLegacyApps(selectedLegacyAppIds)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold cursor-pointer disabled:opacity-50"
                  >
                    <UserPlus className="w-3.5 h-3.5" />
                    <span>{isBn ? 'নির্বাচিতদের সরাসরি ভর্তি করুন' : 'Admit Selected'}</span>
                  </button>
                )}
                {(canDelete || canEdit) && (
                  <button
                    type="button"
                    disabled={legacyBusy || selectedLegacyAppIds.length === 0}
                    onClick={() => handleDeleteLegacyApps(selectedLegacyAppIds, false)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-semibold cursor-pointer disabled:opacity-50"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>{isBn ? 'নির্বাচিতদের স্থায়ীভাবে মুছুন' : 'Delete Selected Permanently'}</span>
                  </button>
                )}
              </div>
            </div>

            <div className="flex-1 overflow-y-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50 dark:bg-slate-800 border-b border-slate-200 dark:border-slate-700">
                    <th className="px-4 py-2.5 w-9">
                      <input
                        type="checkbox"
                        checked={
                          legacyUnadmitted.length > 0 &&
                          selectedLegacyAppIds.length === legacyUnadmitted.length
                        }
                        onChange={(e) =>
                          setSelectedLegacyAppIds(
                            e.target.checked ? legacyUnadmitted.map((x) => x.application.id) : []
                          )
                        }
                        className="rounded text-indigo-600"
                      />
                    </th>
                    <th className="px-3 py-2.5 font-semibold">{isBn ? 'আবেদন নং' : 'App No'}</th>
                    <th className="px-3 py-2.5 font-semibold">{isBn ? 'আবেদনকারীর নাম' : 'Applicant Name'}</th>
                    <th className="px-3 py-2.5 font-semibold">{isBn ? 'পিতার নাম ও মোবাইল' : 'Father & Mobile'}</th>
                    <th className="px-3 py-2.5 font-semibold">{isBn ? 'শ্রেণি ও সেশন' : 'Class & Session'}</th>
                    <th className="px-4 py-2.5 font-semibold text-right">{isBn ? 'সিদ্ধান্ত' : 'Decision'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {legacyUnadmitted.map((item) => {
                    const checked = selectedLegacyAppIds.includes(item.application.id);
                    return (
                      <tr key={item.application.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/50">
                        <td className="px-4 py-2.5">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setSelectedLegacyAppIds((prev) =>
                                checked
                                  ? prev.filter((x) => x !== item.application.id)
                                  : [...prev, item.application.id]
                              )
                            }
                            className="rounded text-indigo-600"
                          />
                        </td>
                        <td className="px-3 py-2.5 font-mono font-bold">{item.application.applicationNo}</td>
                        <td className="px-3 py-2.5 font-semibold">
                          {item.applicant.nameBn || item.applicant.name}
                        </td>
                        <td className="px-3 py-2.5">
                          <div>{item.applicant.fatherNameBn || item.applicant.fatherName || '-'}</div>
                          <div className="font-mono text-[11px] text-slate-500">
                            {item.applicant.fatherMobile || item.applicant.guardianMobile || '-'}
                          </div>
                        </td>
                        <td className="px-3 py-2.5">
                          <span className="font-semibold">{item.classLabel}</span> · {item.sessionLabel}
                        </td>
                        <td className="px-4 py-2.5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            {canCreate && (
                              <button
                                type="button"
                                disabled={legacyBusy}
                                onClick={() => handleAdmitLegacyApps([item.application.id])}
                                className="px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-800 border border-emerald-200 hover:bg-emerald-100 font-semibold cursor-pointer"
                              >
                                {isBn ? 'ভর্তি করুন' : 'Admit'}
                              </button>
                            )}
                            {(canDelete || canEdit) && (
                              <button
                                type="button"
                                disabled={legacyBusy}
                                onClick={() => handleDeleteLegacyApps([item.application.id], false)}
                                className="px-2.5 py-1 rounded-lg bg-rose-50 text-rose-700 border border-rose-200 hover:bg-rose-100 font-semibold cursor-pointer"
                              >
                                {isBn ? 'স্থায়ীভাবে মুছুন' : 'Delete'}
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Direct Student Enrollment Modal */}
      <StudentEnrollmentModal
        isOpen={showEnrollModal}
        onClose={() => {
          setShowEnrollModal(false);
          setEditingStudent(null);
          setSmartPrefill(null);
        }}
        student={editingStudent || (smartPrefill as Student | null)}
        onSave={handleSaveStudent}
        generateId={(cls) => generateStudentId(cls, students || [])}
      />

      {/* Original Direct Student Excel Import Hub */}
      <AddStudentHubModal
        isOpen={showHubModal}
        onClose={() => setShowHubModal(false)}
        onExcelImportSubmit={handleBulkExcelImport}
      />

      {/* Smart Fill -> Direct Enrollment Form */}
      <SmartImportModal
        isOpen={showSmartModal}
        onClose={() => setShowSmartModal(false)}
        onImport={(parsed) => {
          setSmartPrefill(parsed);
          setEditingStudent(null);
          setShowSmartModal(false);
          setShowEnrollModal(true);
        }}
      />

      {/* Student Profile Modal */}
      <StudentProfileModal
        student={viewingStudent}
        isOpen={Boolean(viewingStudent)}
        onClose={() => setViewingStudent(null)}
        onEdit={(st) => {
          setViewingStudent(null);
          setEditingStudent(st);
          setShowEnrollModal(true);
        }}
      />

      {/* Integrated Official Admission Form Preview & Design Studio */}
      {docStudioState && studioDocProps && (
        <AdmissionDocumentStudioModal
          isOpen={Boolean(docStudioState)}
          onClose={() => setDocStudioState(null)}
          initialMode={docStudioState.mode}
          {...studioDocProps}
          isBn={isBn}
        />
      )}
    </div>
  );
};

export default AdmissionEnrollment;
