import React, { useState } from 'react';
import { X, CheckCircle2 } from 'lucide-react';
import {
  AcademicClass,
  AcademicGroup,
  AcademicSection,
  AcademicSession,
  AdmissionApplicant,
  AdmissionApplication,
  AdmissionCampaign,
  AdmissionOffer,
} from '../../types';
import { finalizeAdmission } from '../../services/admission/admissionEnrollmentService';
import { formatRollRRR } from '../../utils/generateId';
import { toast } from '../../utils/toast';

interface FinalizeAdmissionModalProps {
  isOpen: boolean;
  onClose: () => void;
  onFinalized: () => Promise<void>;
  campaign: AdmissionCampaign;
  application: AdmissionApplication;
  applicant: AdmissionApplicant;
  offer?: AdmissionOffer | null;
  academicClasses: AcademicClass[];
  academicSections: AcademicSection[];
  academicGroups: AcademicGroup[];
  academicSessions: AcademicSession[];
  isBn: boolean;
}

export const FinalizeAdmissionModal: React.FC<FinalizeAdmissionModalProps> = ({
  isOpen,
  onClose,
  onFinalized,
  campaign,
  application,
  applicant,
  offer,
  academicClasses,
  academicSections,
  academicGroups,
  academicSessions,
  isBn,
}) => {
  const [classId, setClassId] = useState(offer?.classId || application.classId || campaign.classId);
  const [sectionId, setSectionId] = useState(offer?.sectionId || application.sectionId || campaign.sectionId || '');
  const [groupId, setGroupId] = useState(offer?.groupId || application.groupId || campaign.groupId || '');
  const [sessionId, setSessionId] = useState(application.sessionId || campaign.sessionId);
  const [roll, setRoll] = useState('');
  const [feeAmountMajor, setFeeAmountMajor] = useState(
    campaign.admissionFeeMinor ? String(Math.round(campaign.admissionFeeMinor / 100)) : ''
  );
  const [paymentMethod, setPaymentMethod] = useState('Cash');
  const [transactionNo, setTransactionNo] = useState('');
  const [waiverReason, setWaiverReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Stable idempotency key per modal instance + application so double-clicks never duplicate Student masters
  const [idempotencyKey] = useState(
    () => `finalize_${application.id}_${offer?.id || 'direct'}`
  );

  if (!isOpen) return null;

  const handleConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const amountNum = parseFloat(feeAmountMajor || '0');
      const amountMinor = Number.isFinite(amountNum) && amountNum > 0 ? Math.round(amountNum * 100) : 0;

      const res = await finalizeAdmission({
        applicationId: application.id,
        offerId: offer?.id,
        placement: {
          classId,
          sectionId: sectionId || undefined,
          groupId: groupId || undefined,
          sessionId,
          admissionYearLabel: campaign.admissionYearLabel,
          roll: roll.trim() ? formatRollRRR(roll.trim()) : undefined,
        },
        finance:
          amountMinor > 0 || waiverReason.trim()
            ? {
                amountMinor,
                paymentMethod: amountMinor > 0 ? paymentMethod : undefined,
                transactionNo: amountMinor > 0 ? transactionNo.trim() || undefined : undefined,
                waiverReason: waiverReason.trim() || undefined,
              }
            : undefined,
        idempotencyKey,
      });

      toast.success(
        isBn
          ? `চূড়ান্ত ভর্তি সম্পন্ন! শিক্ষার্থী আইডি: ${res.data.student.studentId}, শ্রেণি রোল: ${res.data.enrollment.roll}`
          : `Admission finalized! Student ID: ${res.data.student.studentId}, Class Roll: ${res.data.enrollment.roll}`
      );
      await onFinalized();
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Final admission failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xl w-full max-w-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
              {isBn ? 'চূড়ান্ত ভর্তি নিশ্চিত করুন' : 'Confirm Final Student Enrollment'}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {application.applicationNo} &middot; {isBn ? applicant.nameBn || applicant.name : applicant.name || applicant.nameBn}
              {offer ? ` (${offer.offerNo})` : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleConfirm} className="p-5 space-y-4 text-xs">
          {error && (
            <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 font-medium">
              {error}
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">{isBn ? 'শিক্ষাবর্ষ' : 'Session'}</label>
              <select
                value={sessionId}
                onChange={(e) => setSessionId(e.target.value)}
                required
                className="w-full px-3 py-2 rounded-lg border border-slate-300"
              >
                {academicSessions.map((s) => (
                  <option key={s.id} value={s.id}>
                    {isBn ? s.nameBn || s.name : s.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">{isBn ? 'শ্রেণি' : 'Class'}</label>
              <select
                value={classId}
                onChange={(e) => setClassId(e.target.value)}
                required
                className="w-full px-3 py-2 rounded-lg border border-slate-300"
              >
                {academicClasses.map((c) => (
                  <option key={c.id} value={c.id}>
                    {isBn ? c.nameBn || c.name : c.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">{isBn ? 'বিভাগ' : 'Group'}</label>
              <select
                value={groupId}
                onChange={(e) => setGroupId(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300"
              >
                <option value="">{isBn ? 'প্রযোজ্য নয়' : 'N/A'}</option>
                {academicGroups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {isBn ? g.nameBn || g.name : g.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">{isBn ? 'শাখা' : 'Section'}</label>
              <select
                value={sectionId}
                onChange={(e) => setSectionId(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300"
              >
                <option value="">{isBn ? 'প্রযোজ্য নয়' : 'N/A'}</option>
                {academicSections.map((s) => (
                  <option key={s.id} value={s.id}>
                    {isBn ? s.nameBn || s.name : s.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">
                {isBn ? 'শ্রেণি রোল (০০১–৯৯৯, ফাঁকা রাখলে স্বয়ংক্রিয়)' : 'Class Roll (001–999, blank for auto)'}
              </label>
              <input
                type="text"
                maxLength={3}
                value={roll}
                onChange={(e) => setRoll(e.target.value.replace(/[^0-9]/g, '').slice(0, 3))}
                placeholder="001"
                className="w-full px-3 py-2 rounded-lg border border-slate-300 font-mono"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">
                {isBn ? 'প্রাপ্ত ভর্তি ফি (৳, ঐচ্ছিক)' : 'Collected Admission Fee (BDT, Optional)'}
              </label>
              <input
                type="number"
                min={0}
                value={feeAmountMajor}
                onChange={(e) => setFeeAmountMajor(e.target.value)}
                placeholder="0"
                className="w-full px-3 py-2 rounded-lg border border-slate-300 font-mono"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">{isBn ? 'পেমেন্ট মাধ্যম' : 'Payment Method'}</label>
              <select
                value={paymentMethod}
                onChange={(e) => setPaymentMethod(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300"
              >
                <option value="Cash">{isBn ? 'নগদ (Cash)' : 'Cash'}</option>
                <option value="Bank">{isBn ? 'ব্যাংক (Bank)' : 'Bank'}</option>
                <option value="bKash">{isBn ? 'বিকাশ (bKash)' : 'bKash'}</option>
                <option value="Nagad">{isBn ? 'নগদ এমএফএস (Nagad)' : 'Nagad'}</option>
              </select>
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">
                {isBn ? 'রসিদ / ট্রানজেকশন নং বা মওকুফের কারণ' : 'Receipt/Tx No or Waiver Reason'}
              </label>
              <input
                type="text"
                value={Number(feeAmountMajor) > 0 ? transactionNo : waiverReason}
                onChange={(e) =>
                  Number(feeAmountMajor) > 0
                    ? setTransactionNo(e.target.value)
                    : setWaiverReason(e.target.value)
                }
                placeholder={isBn ? 'রসিদ নং / মওকুফ' : 'Receipt No / Waiver'}
                className="w-full px-3 py-2 rounded-lg border border-slate-300"
              />
            </div>
          </div>

          <div className="pt-3 border-t border-slate-200 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-lg border border-slate-300 text-slate-700 font-semibold hover:bg-slate-50 cursor-pointer"
            >
              {isBn ? 'বাতিল' : 'Cancel'}
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-1.5 px-5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold disabled:opacity-50 cursor-pointer"
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>
                {submitting
                  ? isBn
                    ? 'চূড়ান্ত ভর্তি হচ্ছে...'
                    : 'Finalizing...'
                  : isBn
                    ? 'চূড়ান্ত ভর্তি সম্পন্ন করুন'
                    : 'Finalize Admission'}
              </span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
