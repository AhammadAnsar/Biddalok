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
import { db } from '../../db/database';
import { useAuthStore } from '../../store/useAuthStore';
import { checkPermission } from '../../security/guard';
import { STUDENT_FIELD_REGISTRY } from '../../utils/studentFieldRegistry';
import { toast } from '../../utils/toast';

export type FieldVerificationStatus = 'matched' | 'mismatched' | 'unverified' | 'not_applicable';

export interface FieldVerificationRecord {
  id: string;
  studentId: string;
  fieldKey: string;
  status: FieldVerificationStatus;
  enrolledValue: string;
  note?: string;
  reviewer?: string;
  reviewedAt: string;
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

  // Build field rows from canonical STUDENT_FIELD_REGISTRY (never omits father/mother/guardian BN+EN/NID/DOB)
  const enteredFields = STUDENT_FIELD_REGISTRY.filter((spec) => {
    const val = (student as any)[spec.key];
    return val !== undefined && val !== null && String(val).trim() !== '';
  });

  const handleSetStatus = async (fieldKey: string, enrolledValue: string, status: FieldVerificationStatus) => {
    if (!canVerify) {
      toast.error(isBn ? 'ডকুমেন্ট যাচাই পরিবর্তনের অনুমতি আপনার নেই।' : 'You do not have permission to update verification status.');
      return;
    }
    const rec: FieldVerificationRecord = {
      id: `ver_${student.id}_${fieldKey}`,
      studentId: student.id,
      fieldKey,
      status,
      enrolledValue,
      reviewer: currentUser?.username || 'authorized_user',
      reviewedAt: new Date().toISOString(),
    };
    try {
      await db.studentDocumentVerifications.put(rec);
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
          <span>{isBn ? 'সংযুক্ত ডকুমেন্টসমূহ (বড় করে দেখতে ক্লিক করুন)' : 'Attached Documents (Click to Zoom)'}</span>
        </h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {docEntries.map((doc) => (
            <div key={doc.id} className="border border-slate-200 rounded-xl overflow-hidden bg-slate-50/40">
              <div className="bg-slate-50 px-3 py-2 border-b border-slate-200 flex items-center justify-between">
                <span className="font-semibold text-xs text-slate-700">{doc.label}</span>
                {doc.src && (
                  <button
                    type="button"
                    onClick={() => {
                      setZoom(1);
                      setRotation(0);
                      setPreviewDoc({ label: doc.label, src: doc.src! });
                    }}
                    className="inline-flex items-center gap-1 text-[11px] text-indigo-600 hover:text-indigo-800 font-semibold cursor-pointer"
                  >
                    <Maximize2 className="w-3 h-3" />
                    {isBn ? 'বড় দেখুন' : 'Zoom'}
                  </button>
                )}
              </div>
              <div className="p-3 flex items-center justify-center min-h-[130px]">
                {doc.src ? (
                  <button
                    type="button"
                    onClick={() => {
                      setZoom(1);
                      setRotation(0);
                      setPreviewDoc({ label: doc.label, src: doc.src! });
                    }}
                    className="group relative cursor-zoom-in focus:outline-none"
                  >
                    <img
                      src={doc.src}
                      alt={doc.label}
                      className="max-w-full max-h-32 object-contain rounded shadow-xs group-hover:opacity-90 transition"
                    />
                  </button>
                ) : (
                  <div className="text-center text-slate-400">
                    <FileText className="w-5 h-5 mx-auto mb-1 opacity-40" />
                    <p className="text-xs">{isBn ? 'আপলোড করা হয়নি' : 'Not uploaded'}</p>
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* 2. Per-Field Evidence-Based Reconciliation Table (§13.4) */}
      <div className="bg-white p-4 sm:p-5 rounded-xl border border-slate-200 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <div>
            <h3 className="text-sm font-bold text-slate-800">
              {isBn ? 'ফিল্ড-ভিত্তিক ডকুমেন্ট যাচাই তালিকা' : 'Field-by-Field Document Verification'}
            </h3>
            <p className="text-xs text-slate-500">
              {isBn
                ? 'প্রতিটি তথ্য মূল ডকুমেন্টের সাথে মিলিয়ে অনুমোদিত যাচাইকারী স্ট্যাটাস নির্ধারণ করবেন (স্বয়ংক্রিয়ভাবে মিল আছে ধরা হয় না)।'
                : 'Each field starts unverified and must be explicitly confirmed against source documents.'}
            </p>
          </div>
          <span className="text-xs font-semibold text-slate-600 bg-slate-100 px-2.5 py-1 rounded-lg">
            {isBn
              ? `মোট এন্ট্রিকৃত ফিল্ড: ${enteredFields.length}`
              : `Entered Fields: ${enteredFields.length}`}
          </span>
        </div>

        <div className="overflow-x-auto border border-slate-200 rounded-lg">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
              <tr>
                <th className="px-3 py-2">{isBn ? 'তথ্যের ক্ষেত্র' : 'Field'}</th>
                <th className="px-3 py-2">{isBn ? 'ভর্তিকৃত মান' : 'Enrolled Value'}</th>
                <th className="px-3 py-2">{isBn ? 'যাচাই স্ট্যাটাস' : 'Verification Status'}</th>
                {canVerify && <th className="px-3 py-2 text-right">{isBn ? 'সিদ্ধান্ত' : 'Action'}</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {enteredFields.map((spec) => {
                const rawVal = String((student as any)[spec.key] ?? '').trim();
                const saved = records[spec.key];
                // Stale check: if student field value changed after verification, reset visual status to unverified
                const isStale = saved && saved.enrolledValue !== rawVal;
                const status: FieldVerificationStatus = isStale ? 'unverified' : saved?.status || 'unverified';
                const meta = STATUS_META[status];

                return (
                  <tr key={spec.key} className="hover:bg-slate-50/70">
                    <td className="px-3 py-2 font-medium text-slate-700 whitespace-nowrap">
                      {isBn ? spec.labelBn : spec.labelEn}
                    </td>
                    <td className="px-3 py-2 text-slate-800 break-words max-w-xs">{rawVal}</td>
                    <td className="px-3 py-2 whitespace-nowrap">
                      <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[11px] font-semibold ${meta.cls}`}>
                        {meta.icon}
                        {isBn ? meta.labelBn : meta.labelEn}
                      </span>
                      {isStale && (
                        <span className="ml-1.5 text-[10px] text-amber-700 font-medium">
                          ({isBn ? 'মান পরিবর্তিত — পুনরায় যাচাই করুন' : 'Changed — re-verify'})
                        </span>
                      )}
                    </td>
                    {canVerify && (
                      <td className="px-3 py-2 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          {(['matched', 'mismatched', 'unverified', 'not_applicable'] as FieldVerificationStatus[]).map((st) => (
                            <button
                              key={st}
                              type="button"
                              onClick={() => handleSetStatus(spec.key, rawVal, st)}
                              className={`px-2 py-1 rounded text-[11px] font-medium border cursor-pointer transition ${
                                status === st
                                  ? STATUS_META[st].cls + ' ring-1 ring-offset-1 ring-slate-300'
                                  : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100'
                              }`}
                            >
                              {isBn ? STATUS_META[st].labelBn : STATUS_META[st].labelEn}
                            </button>
                          ))}
                        </div>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* 3. Large Secure Document Preview Lightbox (§13.4) */}
      {previewDoc && (
        <div
          className="fixed inset-0 z-70 flex items-center justify-center bg-slate-950/80 p-4"
          role="dialog"
          aria-modal="true"
          aria-label={previewDoc.label}
        >
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-4xl max-h-[92vh] flex flex-col overflow-hidden">
            <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200 bg-slate-50">
              <span className="font-bold text-sm text-slate-800">{previewDoc.label}</span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.25).toFixed(2))))}
                  className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-700"
                  title="Zoom Out"
                >
                  <ZoomOut className="w-4 h-4" />
                </button>
                <span className="text-xs font-semibold text-slate-600 min-w-[44px] text-center">
                  {Math.round(zoom * 100)}%
                </span>
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.min(3, Number((z + 0.25).toFixed(2))))}
                  className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-700"
                  title="Zoom In"
                >
                  <ZoomIn className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setRotation((r) => (r + 90) % 360)}
                  className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-700"
                  title="Rotate 90°"
                >
                  <RotateCw className="w-4 h-4" />
                </button>
                {canDownloadMedia && (
                  <a
                    href={previewDoc.src}
                    download={`${student.studentId || student.id}_${previewDoc.label}.svg`}
                    className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-indigo-700"
                    title={isBn ? 'ডাউনলোড' : 'Download'}
                  >
                    <Download className="w-4 h-4" />
                  </a>
                )}
                <button
                  type="button"
                  onClick={() => setPreviewDoc(null)}
                  className="p-1.5 rounded-lg bg-slate-200 hover:bg-slate-300 text-slate-700"
                  aria-label="Close preview"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="flex-1 overflow-auto bg-slate-900 flex items-center justify-center p-6 min-h-[60vh]">
              <img
                src={previewDoc.src}
                alt={previewDoc.label}
                style={{
                  transform: `scale(${zoom}) rotate(${rotation}deg)`,
                  transition: 'transform 150ms ease',
                }}
                className="max-w-full max-h-[75vh] object-contain rounded shadow-lg"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
