import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  XCircle,
  HelpCircle,
  MinusCircle,
  ZoomIn,
  ZoomOut,
  RotateCw,
  X,
  Download,
  FileText,
  Maximize2,
} from 'lucide-react';
import { Student } from '../../types';
import { canonicalDb as db } from '../../db/canonicalClient';
import { executeCommand } from '../../store/commandBridge';
import { useAuthStore } from '../../store/useAuthStore';
import { useAppStore } from '../../store/useAppStore';
import { checkPermission } from '../../security/guard';
import { resolveBilingualLocationPair } from '../../services/layoutAndSchemaMergeService';
import { findClass, findGroup, findSection, findSession } from '../../utils/academicRelations';
import { toBengaliNumber } from '../../utils/bengaliUtils';
import { toast } from '../../utils/toast';

export type FieldVerificationStatus = 'matched' | 'mismatched' | 'unverified' | 'not_applicable';

export interface FieldVerificationRecord {
  id: string;
  studentId: string;
  documentType?: string;
  fieldKey: string;
  status: FieldVerificationStatus;
  enrolledValue: string;
  recordedValue?: string;
  note?: string;
  reviewer?: string;
  verifiedBy?: string;
  reviewedAt: string;
  verifiedAt?: string;
}

export interface OfficialVerificationRowDef {
  key: string;
  sectionBn: string;
  sectionEn: string;
  labelBn: string;
  labelEn: string;
  value: string;
  alwaysShow?: boolean;
}

export function buildOfficialStudentVerificationRows(
  student: Student,
  isBn: boolean,
  ctx?: {
    academicClasses?: any[];
    academicGroups?: any[];
    academicSections?: any[];
    academicSessions?: any[];
    learnedLocations?: any[];
  }
): OfficialVerificationRowDef[] {
  const fmt = (v: unknown) => {
    if (v === undefined || v === null || String(v).trim() === '') return '';
    return String(v).trim();
  };
  const fmtNum = (v: unknown) => {
    const s = fmt(v);
    return s ? (isBn ? toBengaliNumber(s) : s) : '';
  };

  const cls = findClass(student.classId || student.class, ctx?.academicClasses || []);
  const grp = findGroup(student.groupId || student.group, ctx?.academicGroups || []);
  const sec = findSection(student.sectionId || student.section, ctx?.academicSections || []);
  const sess = findSession(student.sessionId || student.session, ctx?.academicSessions || []);
  const locs = ctx?.learnedLocations || [];

  const vil = resolveBilingualLocationPair(student.villageId, student.village, student.villageBn, locs);
  const po = resolveBilingualLocationPair(student.postOfficeId, student.postOffice, student.postOfficeBn, locs);
  const uni = resolveBilingualLocationPair(student.unionId, student.union, student.unionBn, locs);
  const upz = resolveBilingualLocationPair(student.upazilaId, student.upazila, student.upazilaBn, locs);
  const dist = resolveBilingualLocationPair(student.districtId, student.district, student.districtBn, locs);

  const permAddr = [
    student.houseNo,
    student.para,
    isBn ? vil.bn || vil.en : vil.en || vil.bn,
    isBn ? po.bn || po.en : po.en || po.bn,
    isBn ? uni.bn || uni.en : uni.en || uni.bn,
    isBn ? upz.bn || upz.en : upz.en || upz.bn,
    isBn ? dist.bn || dist.en : dist.en || dist.bn,
  ]
    .filter(Boolean)
    .join(', ');

  const allCandidates: OfficialVerificationRowDef[] = [
    // 1. Student Identity & Academic
    { key: 'studentId', sectionBn: 'শিক্ষার্থীর তথ্য', sectionEn: 'Student Details', labelBn: 'শিক্ষার্থী আইডি', labelEn: 'Student ID', value: fmtNum(student.studentId), alwaysShow: true },
    { key: 'nameBn', sectionBn: 'শিক্ষার্থীর তথ্য', sectionEn: 'Student Details', labelBn: 'শিক্ষার্থীর নাম (বাংলা)', labelEn: 'Student Name (Bangla)', value: fmt(student.nameBn), alwaysShow: true },
    { key: 'name', sectionBn: 'শিক্ষার্থীর তথ্য', sectionEn: 'Student Details', labelBn: 'শিক্ষার্থীর নাম (ইংরেজি)', labelEn: 'Student Name (English)', value: fmt(student.name), alwaysShow: true },
    { key: 'birthRegistrationNo', sectionBn: 'শিক্ষার্থীর তথ্য', sectionEn: 'Student Details', labelBn: 'অনলাইন জন্ম নিবন্ধন নম্বর (১৭ ডিজিট)', labelEn: 'Online Birth Reg. No (17-digit)', value: fmt(student.birthRegistrationNo), alwaysShow: true },
    { key: 'dateOfBirth', sectionBn: 'শিক্ষার্থীর তথ্য', sectionEn: 'Student Details', labelBn: 'জন্ম তারিখ', labelEn: 'Date of Birth', value: fmtNum(student.dateOfBirth), alwaysShow: true },
    { key: 'class_roll', sectionBn: 'শিক্ষার্থীর তথ্য', sectionEn: 'Student Details', labelBn: 'শ্রেণি, শাখা, বিভাগ ও রোল', labelEn: 'Class, Section, Group & Roll', value: [isBn ? cls?.nameBn || student.class : cls?.name || student.class, isBn ? sec?.nameBn || student.section : sec?.name || student.section, isBn ? grp?.nameBn || student.group : grp?.name || student.group, student.roll ? `${isBn ? 'রোল:' : 'Roll:'} ${fmtNum(student.roll)}` : ''].filter(Boolean).join(' • '), alwaysShow: true },
    { key: 'session_year', sectionBn: 'শিক্ষার্থীর তথ্য', sectionEn: 'Student Details', labelBn: 'ভর্তি সাল ও সেশন', labelEn: 'Admission Year & Session', value: [fmtNum(student.year), isBn ? sess?.nameBn || fmtNum(student.session) : sess?.name || student.session].filter(Boolean).join(' / ') },
    { key: 'gender_religion_blood', sectionBn: 'শিক্ষার্থীর তথ্য', sectionEn: 'Student Details', labelBn: 'লিঙ্গ, ধর্ম ও রক্তের গ্রুপ', labelEn: 'Gender, Religion & Blood Group', value: [student.gender, student.religion, student.bloodGroup].filter(Boolean).join(' • ') },
    { key: 'permanentAddress', sectionBn: 'শিক্ষার্থীর তথ্য', sectionEn: 'Student Details', labelBn: 'স্থায়ী ঠিকানা', labelEn: 'Permanent Address', value: permAddr, alwaysShow: true },

    // 2. Father Details (Always shown per official attestation policy)
    { key: 'fatherNameBn', sectionBn: 'পিতার তথ্য', sectionEn: "Father's Details", labelBn: 'পিতার নাম (বাংলা)', labelEn: "Father's Name (Bangla)", value: fmt(student.fatherNameBn), alwaysShow: true },
    { key: 'fatherName', sectionBn: 'পিতার তথ্য', sectionEn: "Father's Details", labelBn: 'পিতার নাম (ইংরেজি)', labelEn: "Father's Name (English)", value: fmt(student.fatherName), alwaysShow: true },
    { key: 'fatherNid', sectionBn: 'পিতার তথ্য', sectionEn: "Father's Details", labelBn: 'পিতার এনআইডি (NID) নম্বর', labelEn: "Father's NID Number", value: student.fatherNidStatus === 'unavailable' ? (isBn ? 'এনআইডি নেই' : 'Unavailable') : fmtNum(student.fatherNid), alwaysShow: true },
    { key: 'fatherDob', sectionBn: 'পিতার তথ্য', sectionEn: "Father's Details", labelBn: 'পিতার জন্ম তারিখ', labelEn: "Father's Date of Birth", value: fmtNum(student.fatherDob), alwaysShow: true },
    { key: 'fatherMobile', sectionBn: 'পিতার তথ্য', sectionEn: "Father's Details", labelBn: 'পিতার মোবাইল নম্বর', labelEn: "Father's Mobile", value: fmtNum(student.fatherMobile) },

    // 3. Mother Details (Always shown per official attestation policy)
    { key: 'motherNameBn', sectionBn: 'মাতার তথ্য', sectionEn: "Mother's Details", labelBn: 'মাতার নাম (বাংলা)', labelEn: "Mother's Name (Bangla)", value: fmt(student.motherNameBn), alwaysShow: true },
    { key: 'motherName', sectionBn: 'মাতার তথ্য', sectionEn: "Mother's Details", labelBn: 'মাতার নাম (ইংরেজি)', labelEn: "Mother's Name (English)", value: fmt(student.motherName), alwaysShow: true },
    { key: 'motherNid', sectionBn: 'মাতার তথ্য', sectionEn: "Mother's Details", labelBn: 'মাতার এনআইডি (NID) নম্বর', labelEn: "Mother's NID Number", value: student.motherNidStatus === 'unavailable' ? (isBn ? 'এনআইডি নেই' : 'Unavailable') : fmtNum(student.motherNid), alwaysShow: true },
    { key: 'motherDob', sectionBn: 'মাতার তথ্য', sectionEn: "Mother's Details", labelBn: 'মাতার জন্ম তারিখ', labelEn: "Mother's Date of Birth", value: fmtNum(student.motherDob), alwaysShow: true },
    { key: 'motherMobile', sectionBn: 'মাতার তথ্য', sectionEn: "Mother's Details", labelBn: 'মাতার মোবাইল নম্বর', labelEn: "Mother's Mobile", value: fmtNum(student.motherMobile) },

    // 4. Legal Guardian Details (Always shown per official attestation policy)
    { key: 'guardianName', sectionBn: 'অভিভাবকের তথ্য', sectionEn: "Guardian's Details", labelBn: 'অভিভাবকের নাম (বাংলা) ও সম্পর্ক', labelEn: 'Guardian Name (Bangla) & Relation', value: [fmt(student.guardianName), fmt(student.guardianRelation) ? `(${fmt(student.guardianRelation)})` : ''].filter(Boolean).join(' '), alwaysShow: true },
    { key: 'guardianNameEn', sectionBn: 'অভিভাবকের তথ্য', sectionEn: "Guardian's Details", labelBn: 'অভিভাবকের নাম (ইংরেজি)', labelEn: 'Guardian Name (English)', value: fmt(student.guardianNameEn), alwaysShow: true },
    { key: 'guardianNid', sectionBn: 'অভিভাবকের তথ্য', sectionEn: "Guardian's Details", labelBn: 'অভিভাবকের এনআইডি (NID) নম্বর', labelEn: 'Guardian NID Number', value: fmtNum((student as any).guardianNid || (student.guardianRelationId === 'rel_father' ? student.fatherNid : student.guardianRelationId === 'rel_mother' ? student.motherNid : '')), alwaysShow: true },
    { key: 'guardianDob', sectionBn: 'অভিভাবকের তথ্য', sectionEn: "Guardian's Details", labelBn: 'অভিভাবকের জন্ম তারিখ', labelEn: 'Guardian Date of Birth', value: fmtNum((student as any).guardianDob || (student.guardianRelationId === 'rel_father' ? student.fatherDob : student.guardianRelationId === 'rel_mother' ? student.motherDob : '')), alwaysShow: true },
    { key: 'guardianMobile', sectionBn: 'অভিভাবকের তথ্য', sectionEn: "Guardian's Details", labelBn: 'অভিভাবকের মোবাইল', labelEn: 'Guardian Mobile', value: fmtNum(student.guardianMobile) },

    // 5. Previous Academic / Admission Info (shown when entered)
    { key: 'prevSchoolName', sectionBn: 'পূর্ববর্তী শিক্ষা তথ্য', sectionEn: 'Previous Education', labelBn: 'পূর্ববর্তী শিক্ষা প্রতিষ্ঠান ও শ্রেণি', labelEn: 'Previous School & Class', value: [fmt(student.prevSchoolName), fmt(student.prevClass)].filter(Boolean).join(' • ') },
    { key: 'registrationNo', sectionBn: 'পূর্ববর্তী শিক্ষা তথ্য', sectionEn: 'Previous Education', labelBn: 'বোর্ড রেজিস্ট্রেশন ও রোল', labelEn: 'Board Reg & Roll', value: [fmt(student.registrationNo), fmt(student.board)].filter(Boolean).join(' • ') },
  ];

  return allCandidates.filter((row) => row.alwaysShow || row.value !== '');
}

const STATUS_META: Record<
  FieldVerificationStatus,
  { labelBn: string; labelEn: string; cls: string; icon: React.ReactNode }
> = {
  matched: {
    labelBn: 'মিল আছে',
    labelEn: 'Matched',
    cls: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    icon: <CheckCircle2 className="w-3.5 h-3.5" />,
  },
  mismatched: {
    labelBn: 'মিল নেই',
    labelEn: 'Mismatch',
    cls: 'bg-rose-50 text-rose-700 border-rose-200',
    icon: <XCircle className="w-3.5 h-3.5" />,
  },
  unverified: {
    labelBn: 'যাচাই হয়নি',
    labelEn: 'Unverified',
    cls: 'bg-slate-100 text-slate-600 border-slate-200',
    icon: <HelpCircle className="w-3.5 h-3.5" />,
  },
  not_applicable: {
    labelBn: 'প্রযোজ্য নয়',
    labelEn: 'N/A',
    cls: 'bg-amber-50 text-amber-700 border-amber-200',
    icon: <MinusCircle className="w-3.5 h-3.5" />,
  },
};

interface Props {
  student: Student;
  isBn: boolean;
}

export const StudentDocumentVerificationPanel: React.FC<Props> = ({ student, isBn }) => {
  const { currentUser } = useAuthStore();
  const { academicClasses, academicGroups, academicSections, academicSessions, learnedLocations } = useAppStore();
  const canVerify = checkPermission('students:edit') || checkPermission('testimonial:verify');
  const canDownloadMedia = checkPermission('media:read');

  const [records, setRecords] = useState<Record<string, FieldVerificationRecord>>({});
  const [previewDoc, setPreviewDoc] = useState<{ label: string; src: string } | null>(null);
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);

  useEffect(() => {
    let active = true;
    if (typeof indexedDB === 'undefined') return;
    db.studentDocumentVerifications
      .where('studentId')
      .equals(student.id)
      .toArray()
      .then((rows) => {
        if (!active) return;
        const map: Record<string, FieldVerificationRecord> = {};
        for (const r of rows) {
          if (r && r.fieldKey) map[r.fieldKey] = r;
        }
        setRecords(map);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [student.id]);

  const verificationRows = buildOfficialStudentVerificationRows(student, isBn, {
    academicClasses,
    academicGroups,
    academicSections,
    academicSessions,
    learnedLocations,
  });

  const handleSetStatus = async (fieldKey: string, enrolledValue: string, status: FieldVerificationStatus) => {
    if (!canVerify) {
      toast.error(
        isBn
          ? 'ডকুমেন্ট যাচাই পরিবর্তনের অনুমতি আপনার নেই।'
          : 'You do not have permission to update verification status.'
      );
      return;
    }
    const nowIso = new Date().toISOString();
    const actor = currentUser?.username || 'authorized_user';
    const rec: FieldVerificationRecord = {
      id: `ver_${student.id}_${fieldKey}`,
      studentId: student.id,
      documentType: 'profile_reconciliation',
      fieldKey,
      status,
      enrolledValue,
      recordedValue: enrolledValue,
      reviewer: actor,
      verifiedBy: actor,
      reviewedAt: nowIso,
      verifiedAt: nowIso,
    };
    try {
      await db.studentDocumentVerifications.put(rec as any);
      try {
        await executeCommand('insertOrReplace', 'studentDocumentVerifications', rec);
      } catch {
        // ignore if desktop IPC unavailable
      }
      setRecords((prev) => ({ ...prev, [fieldKey]: rec }));
    } catch {
      toast.error(isBn ? 'যাচাই স্ট্যাটাস সংরক্ষণ ব্যর্থ হয়েছে।' : 'Failed to save verification status.');
    }
  };

  const docEntries: Array<{ id: string; label: string; src?: string }> = [
    { id: 'photo', label: isBn ? 'শিক্ষার্থীর ছবি' : 'Student Photo', src: student.photo },
    { id: 'documentBirthCertificate', label: isBn ? 'অনলাইন জন্ম নিবন্ধন সনদ' : 'Birth Registration Certificate', src: (student as any).documentBirthCertificate },
    { id: 'documentFatherNid', label: isBn ? 'পিতার এনআইডি' : "Father's NID", src: (student as any).documentFatherNid },
    { id: 'documentMotherNid', label: isBn ? 'মাতার এনআইডি' : "Mother's NID", src: (student as any).documentMotherNid },
    { id: 'documentRegistrationCard', label: isBn ? 'রেজিস্ট্রেশন কার্ড' : 'Registration Card', src: (student as any).documentRegistrationCard },
    { id: 'documentTc', label: isBn ? 'ছাড়পত্র (TC)' : 'Transfer Certificate (TC)', src: (student as any).documentTc },
  ];

  return (
    <div className="space-y-6">
      {/* 1. Uploaded Documents with Click-to-Zoom Large Preview */}
      <div className="bg-white p-4 sm:p-5 rounded-xl border border-slate-200 shadow-xs">
        <h3 className="text-sm font-bold text-slate-800 mb-3 flex items-center gap-2">
          <FileText className="w-4 h-4 text-indigo-600" />
          <span>{isBn ? 'আপলোডকৃত ডকুমেন্টসমূহ (বড় করে দেখতে ক্লিক করুন)' : 'Uploaded Documents (Click to Enlarge)'}</span>
        </h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
          {docEntries.map((doc) => (
            <div key={doc.id} className="border border-slate-200 rounded-xl overflow-hidden bg-slate-50/40">
              <div className="bg-slate-50 px-3 py-2 border-b border-slate-200 flex items-center justify-between">
                <span className="font-semibold text-xs text-slate-700">{doc.label}</span>
                {doc.src && (
                  <button
                    type="button"
                    onClick={() => {
                      setPreviewDoc({ label: doc.label, src: doc.src! });
                      setZoom(1);
                      setRotation(0);
                    }}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-indigo-600 hover:text-indigo-800 cursor-pointer"
                  >
                    <Maximize2 className="w-3 h-3" />
                    <span>{isBn ? 'বড় করে দেখুন' : 'Enlarge'}</span>
                  </button>
                )}
              </div>
              <div className="p-3 h-36 flex items-center justify-center">
                {doc.src ? (
                  <button
                    type="button"
                    onClick={() => {
                      setPreviewDoc({ label: doc.label, src: doc.src! });
                      setZoom(1);
                      setRotation(0);
                    }}
                    className="w-full h-full flex items-center justify-center cursor-zoom-in group"
                  >
                    <img
                      src={doc.src}
                      alt={doc.label}
                      className="max-h-full max-w-full object-contain rounded transition-transform group-hover:scale-105"
                    />
                  </button>
                ) : (
                  <span className="text-xs text-slate-400">
                    {isBn ? 'সংযুক্ত নেই' : 'Not attached'}
                  </span>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* 2. Official Per-Field Verification Table (Student + Father/Mother/Guardian Name BN/EN, NID, DOB) */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              {isBn
                ? 'এন্ট্রিকৃত তথ্য ও ডকুমেন্ট মিলকরণ তালিকা (শিক্ষার্থী, পিতা, মাতা ও অভিভাবক)'
                : 'Entered Data & Document Reconciliation (Student, Father, Mother & Guardian)'}
            </h3>
            <p className="text-[11px] text-slate-500">
              {isBn
                ? 'মূল সনদ ও এনআইডি দেখে প্রতিটি তথ্যের পাশে “মিল আছে” অথবা “মিল নেই” চিহ্নিত করুন।'
                : 'Compare against original certificates & NIDs and mark Matched or Mismatch.'}
            </p>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left border-collapse">
            <thead className="bg-slate-100 text-slate-700 font-bold border-b border-slate-200">
              <tr>
                <th className="py-2.5 px-3 w-40 border-r border-slate-200">{isBn ? 'বিভাগ' : 'Category'}</th>
                <th className="py-2.5 px-3 w-56 border-r border-slate-200">{isBn ? 'তথ্যের নাম' : 'Field'}</th>
                <th className="py-2.5 px-3 border-r border-slate-200">{isBn ? 'এন্ট্রিকৃত ডাটা' : 'Entered Value'}</th>
                <th className="py-2.5 px-3 w-52 text-center">{isBn ? 'মন্তব্য (মিল আছে / মিল নেই)' : 'Verification Remark'}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {verificationRows.map((row) => {
                const rec = records[row.key];
                const storedVal = rec?.enrolledValue ?? rec?.recordedValue;
                const isStale = Boolean(rec && storedVal !== undefined && storedVal !== row.value);
                const effectiveStatus: FieldVerificationStatus = isStale
                  ? 'unverified'
                  : rec?.status || 'unverified';
                const meta = STATUS_META[effectiveStatus];

                return (
                  <tr key={row.key} className="hover:bg-slate-50/70">
                    <td className="py-2 px-3 font-semibold text-slate-600 border-r border-slate-100">
                      {isBn ? row.sectionBn : row.sectionEn}
                    </td>
                    <td className="py-2 px-3 font-medium text-slate-800 border-r border-slate-100">
                      {isBn ? row.labelBn : row.labelEn}
                    </td>
                    <td className="py-2 px-3 font-semibold text-slate-900 border-r border-slate-100">
                      {row.value || (
                        <span className="text-slate-400 font-normal">
                          {isBn ? 'তথ্য দেওয়া হয়নি' : 'Not provided'}
                        </span>
                      )}
                      {isStale && (
                        <span className="ml-2 text-[10px] font-semibold text-amber-700 bg-amber-50 px-1.5 py-0.5 rounded border border-amber-200">
                          {isBn ? 'তথ্য পরিবর্তিত — পুনরায় যাচাই করুন' : 'Changed — re-verify'}
                        </span>
                      )}
                    </td>
                    <td className="py-2 px-3">
                      {canVerify ? (
                        <div className="flex items-center justify-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleSetStatus(row.key, row.value, 'matched')}
                            className={`px-2.5 py-1 rounded-md text-[11px] font-bold border transition cursor-pointer ${
                              effectiveStatus === 'matched'
                                ? 'bg-emerald-600 text-white border-emerald-600'
                                : 'bg-white text-slate-700 border-slate-300 hover:bg-emerald-50 hover:border-emerald-300'
                            }`}
                          >
                            {isBn ? 'মিল আছে' : 'Matched'}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleSetStatus(row.key, row.value, 'mismatched')}
                            className={`px-2.5 py-1 rounded-md text-[11px] font-bold border transition cursor-pointer ${
                              effectiveStatus === 'mismatched'
                                ? 'bg-rose-600 text-white border-rose-600'
                                : 'bg-white text-slate-700 border-slate-300 hover:bg-rose-50 hover:border-rose-300'
                            }`}
                          >
                            {isBn ? 'মিল নেই' : 'Mismatch'}
                          </button>
                        </div>
                      ) : (
                        <div className="flex justify-center">
                          <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[11px] font-bold ${meta.cls}`}>
                            {meta.icon}
                            <span>{isBn ? meta.labelBn : meta.labelEn}</span>
                          </span>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* 3. Accessible Full-Screen Document Lightbox */}
      {previewDoc && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-70 bg-slate-950/85 flex flex-col"
        >
          <div className="px-4 py-3 bg-slate-900 text-white flex items-center justify-between border-b border-slate-800">
            <span className="font-bold text-sm">{previewDoc.label}</span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.25).toFixed(2))))}
                className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 cursor-pointer"
                title="Zoom Out"
              >
                <ZoomOut className="w-4 h-4" />
              </button>
              <span className="text-xs font-mono w-12 text-center">{Math.round(zoom * 100)}%</span>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(3.5, Number((z + 0.25).toFixed(2))))}
                className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 cursor-pointer"
                title="Zoom In"
              >
                <ZoomIn className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setRotation((r) => (r + 90) % 360)}
                className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 cursor-pointer"
                title="Rotate 90°"
              >
                <RotateCw className="w-4 h-4" />
              </button>
              {canDownloadMedia && (
                <a
                  href={previewDoc.src}
                  download={`${student.studentId || student.id}_${previewDoc.label}.svg`}
                  className="p-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white"
                  title="Download"
                >
                  <Download className="w-4 h-4" />
                </a>
              )}
              <button
                type="button"
                onClick={() => setPreviewDoc(null)}
                className="p-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div
            className="flex-1 overflow-auto flex items-center justify-center p-6"
            onClick={(e) => {
              if (e.target === e.currentTarget) setPreviewDoc(null);
            }}
          >
            <img
              src={previewDoc.src}
              alt={previewDoc.label}
              style={{
                transform: `scale(${zoom}) rotate(${rotation}deg)`,
                transition: 'transform 150ms ease-out',
              }}
              className="max-w-full max-h-full object-contain bg-white rounded shadow-2xl"
            />
          </div>
        </div>
      )}
    </div>
  );
};
