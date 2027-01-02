import React, { useMemo, useState } from 'react';
import { X, CheckCircle2, ChevronDown, ChevronUp } from 'lucide-react';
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
import { confirmApplicationAdmission } from '../../services/admission/admissionOrchestrationService';
import { formatRollRRR } from '../../utils/generateId';
import { toBengaliNumber } from '../../utils/bengaliUtils';
import { toast } from '../../utils/toast';
import { sortAcademicClasses, sortAcademicSessionsDesc } from '../../utils/academicOrdering';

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
  const sortedClasses = useMemo(() => sortAcademicClasses(academicClasses), [academicClasses]);
  const sortedSessions = useMemo(() => sortAcademicSessionsDesc(academicSessions), [academicSessions]);

  const initialClassId = offer?.classId || application.classId || campaign.classId || '';
  const initialSessionId = application.sessionId || campaign.sessionId || '';
  const initialGroupId = offer?.groupId || application.groupId || campaign.groupId || '';
  const initialSectionId = offer?.sectionId || application.sectionId || campaign.sectionId || '';

  const [classId, setClassId] = useState(initialClassId);
  const [sectionId, setSectionId] = useState(initialSectionId);
  const [groupId, setGroupId] = useState(initialGroupId);
  const [sessionId, setSessionId] = useState(initialSessionId);
  const [roll, setRoll] = useState('');

  // Auto-open placement override ONLY when a required placement ID is missing
  const [showPlacementOverride, setShowPlacementOverride] = useState(
    !initialClassId || !initialSessionId
  );

  // Show fee section automatically ONLY when the campaign has a configured admission fee
  const hasConfiguredFee = Boolean(campaign.admissionFeeMinor && campaign.admissionFeeMinor > 0);
  const [showFeeSection, setShowFeeSection] = useState(hasConfiguredFee);
  const [feeAmountMajor, setFeeAmountMajor] = useState(
    hasConfiguredFee ? String(Math.round((campaign.admissionFeeMinor || 0) / 100)) : ''
  );
  const [paymentMethod, setPaymentMethod] = useState('Cash');
  const [transactionNo, setTransactionNo] = useState('');
  const [waiverReason, setWaiverReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [idempotencyKey] = useState(
    () => `confirm_${application.id}_${offer?.id || 'direct'}`
  );

  const resolvedSummary = useMemo(() => {
    const cls = sortedClasses.find((c) => c.id === classId);
    const ses = sortedSessions.find((s) => s.id === sessionId);
    const grp = academicGroups.find((g) => g.id === groupId);
    const sec = academicSections.find((s) => s.id === sectionId);
    return {
      classLabel: cls ? (isBn ? cls.nameBn || cls.name : cls.name) : campaign.classLabelBn || campaign.classLabel,
      sessionLabel: ses ? (isBn ? ses.nameBn || ses.name : ses.name) : campaign.sessionLabel,
      groupLabel: grp ? (isBn ? grp.nameBn || grp.name : grp.name) : '',
      sectionLabel: sec ? (isBn ? sec.nameBn || sec.name : sec.name) : '',
    };
  }, [sortedClasses, sortedSessions, academicGroups, academicSections, classId, sessionId, groupId, sectionId, campaign, isBn]);

  if (!isOpen) return null;

  const handleConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const amountNum = showFeeSection ? parseFloat(feeAmountMajor || '0') : 0;
      const amountMinor = Number.isFinite(amountNum) && amountNum > 0 ? Math.round(amountNum * 100) : 0;

      const res = await confirmApplicationAdmission({
        applicationId: application.id,
        placementOverride: {
          classId,
          sectionId: sectionId || undefined,
          groupId: groupId || undefined,
          sessionId,
          admissionYearLabel: campaign.admissionYearLabel,
          roll: roll.trim() ? formatRollRRR(roll.trim()) : undefined,
        },
        finance:
          showFeeSection && (amountMinor > 0 || waiverReason.trim())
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
          ? `ভর্তি সম্পন্ন! শিক্ষার্থী আইডি: ${res.data.student.studentId}, শ্রেণি রোল: ${toBengaliNumber(res.data.enrollment.roll)}`
          : `Admission confirmed! Student ID: ${res.data.student.studentId}, Roll: ${res.data.enrollment.roll}`
      );
      await onFinalized();
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Final admission failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
      <div
        role="dialog"
        aria-modal="true"
        className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xl w-full max-w-md overflow-hidden"
      >
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
              {isBn ? 'ভর্তি নিশ্চিত করুন' : 'Confirm Admission'}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {application.applicationNo} &middot; {isBn ? applicant.nameBn || applicant.name : applicant.name || applicant.nameBn}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={isBn ? 'বন্ধ করুন' : 'Close'}
            className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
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

          {/* Inherited Placement Summary */}
          <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 p-3.5 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-500">{isBn ? 'ভর্তির শ্রেণি ও সেশন' : 'Class & Session'}</span>
              <span className="font-bold text-slate-900 dark:text-slate-100">
                {resolvedSummary.classLabel} &middot; {isBn ? toBengaliNumber(resolvedSummary.sessionLabel) : resolvedSummary.sessionLabel}
              </span>
            </div>
            {(resolvedSummary.groupLabel || resolvedSummary.sectionLabel) && (
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-500">{isBn ? 'বিভাগ / শাখা' : 'Group / Section'}</span>
                <span className="font-semibold text-slate-800 dark:text-slate-200">
                  {[resolvedSummary.groupLabel, resolvedSummary.sectionLabel].filter(Boolean).join(' · ')}
                </span>
              </div>
            )}
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-500">{isBn ? 'শ্রেণি রোল ও শিক্ষার্থী আইডি' : 'Class Roll & Student ID'}</span>
              <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                {roll.trim() ? formatRollRRR(roll.trim()) : isBn ? 'স্বয়ংক্রিয়ভাবে বরাদ্দ হবে' : 'Auto-assigned'}
              </span>
            </div>
          </div>

          {/* Progressive Disclosure: Optional Placement / Roll Override */}
          <div>
            <button
              type="button"
              onClick={() => setShowPlacementOverride((v) => !v)}
              className="inline-flex items-center gap-1 text-slate-600 dark:text-slate-300 hover:text-slate-900 font-semibold cursor-pointer"
            >
              {showPlacementOverride ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              <span>{isBn ? 'শ্রেণি, শাখা বা রোল পরিবর্তন করুন (ঐচ্ছিক)' : 'Adjust Class, Section or Roll (Optional)'}</span>
            </button>

            {showPlacementOverride && (
              <div className="mt-2.5 grid grid-cols-2 gap-2.5 p-3 rounded-lg border border-slate-200 dark:border-slate-700">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">{isBn ? 'শিক্ষাবর্ষ' : 'Session'}</label>
                  <select
                    value={sessionId}
                    onChange={(e) => setSessionId(e.target.value)}
                    required
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white dark:bg-slate-800"
                  >
                    {sortedSessions.map((s) => (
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
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white dark:bg-slate-800"
                  >
                    {sortedClasses.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.code ? `${c.code} — ` : ''}{isBn ? c.nameBn || c.name : c.name}
                      </option>
                    ))}
                  </select>
                </div>
                {academicGroups.length > 0 && (
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">{isBn ? 'বিভাগ' : 'Group'}</label>
                    <select
                      value={groupId}
                      onChange={(e) => setGroupId(e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white dark:bg-slate-800"
                    >
                      <option value="">{isBn ? 'প্রযোজ্য নয়' : 'N/A'}</option>
                      {academicGroups.map((g) => (
                        <option key={g.id} value={g.id}>
                          {isBn ? g.nameBn || g.name : g.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
                {academicSections.length > 0 && (
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">{isBn ? 'শাখা' : 'Section'}</label>
                    <select
                      value={sectionId}
                      onChange={(e) => setSectionId(e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white dark:bg-slate-800"
                    >
                      <option value="">{isBn ? 'প্রযোজ্য নয়' : 'N/A'}</option>
                      {academicSections.map((s) => (
                        <option key={s.id} value={s.id}>
                          {isBn ? s.nameBn || s.name : s.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
                <div className="col-span-2">
                  <label className="block font-semibold text-slate-700 mb-1">
                    {isBn ? 'নির্দিষ্ট শ্রেণি রোল (০০১–৯৯৯, ফাঁকা রাখলে স্বয়ংক্রিয়)' : 'Specific Class Roll (001–999, blank for auto)'}
                  </label>
                  <input
                    type="text"
                    maxLength={3}
                    value={roll}
                    onChange={(e) => setRoll(e.target.value.replace(/[^0-9]/g, '').slice(0, 3))}
                    placeholder="001"
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 font-mono bg-white dark:bg-slate-800"
                  />
                </div>
              </div>
            )}
          </div>

          {/* Progressive Disclosure: Optional Authorized Fee Recording (only shown if applicable) */}
          <div>
            {!showFeeSection ? (
              <button
                type="button"
                onClick={() => setShowFeeSection(true)}
                className="inline-flex items-center gap-1 text-indigo-600 hover:text-indigo-700 font-semibold cursor-pointer"
              >
                <span>{isBn ? '+ প্রাপ্ত ভর্তি ফি বা মওকুফ যুক্ত করুন (ঐচ্ছিক)' : '+ Record Admission Fee or Waiver (Optional)'}</span>
              </button>
            ) : (
              <div className="space-y-2.5 p-3 rounded-lg border border-slate-200 dark:border-slate-700">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-800 dark:text-slate-200">
                    {isBn ? 'ভর্তি ফি তথ্য (কেবল প্রকৃত প্রাপ্ত অর্থ লিখুন)' : 'Admission Fee (Record actual collected payment only)'}
                  </span>
                  {!hasConfiguredFee && (
                    <button
                      type="button"
                      onClick={() => {
                        setShowFeeSection(false);
                        setFeeAmountMajor('');
                        setTransactionNo('');
                        setWaiverReason('');
                      }}
                      className="text-slate-400 hover:text-slate-600 cursor-pointer"
                    >
                      {isBn ? 'সরান' : 'Remove'}
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">{isBn ? 'প্রাপ্ত টাকা (৳)' : 'Amount (BDT)'}</label>
                    <input
                      type="number"
                      min={0}
                      value={feeAmountMajor}
                      onChange={(e) => setFeeAmountMajor(e.target.value)}
                      placeholder="0"
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 font-mono bg-white dark:bg-slate-800"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">{isBn ? 'মাধ্যম' : 'Method'}</label>
                    <select
                      value={paymentMethod}
                      onChange={(e) => setPaymentMethod(e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white dark:bg-slate-800"
                    >
                      <option value="Cash">{isBn ? 'নগদ (Cash)' : 'Cash'}</option>
                      <option value="Bank">{isBn ? 'ব্যাংক (Bank)' : 'Bank'}</option>
                      <option value="bKash">{isBn ? 'বিকাশ (bKash)' : 'bKash'}</option>
                      <option value="Nagad">{isBn ? 'নগদ এমএফএস (Nagad)' : 'Nagad'}</option>
                    </select>
                  </div>
                  <div className="col-span-2">
                    <label className="block font-semibold text-slate-700 mb-1">
                      {Number(feeAmountMajor) > 0
                        ? isBn
                          ? 'রসিদ / ট্রানজেকশন নং (ঐচ্ছিক)'
                          : 'Receipt / Transaction No (Optional)'
                        : isBn
                          ? 'মওকুফের কারণ (যদি ফি মওকুফ হয়)'
                          : 'Waiver Reason (if waived)'}
                    </label>
                    <input
                      type="text"
                      value={Number(feeAmountMajor) > 0 ? transactionNo : waiverReason}
                      onChange={(e) =>
                        Number(feeAmountMajor) > 0
                          ? setTransactionNo(e.target.value)
                          : setWaiverReason(e.target.value)
                      }
                      placeholder={Number(feeAmountMajor) > 0 ? 'RCP-...' : isBn ? 'যেমন: মেধাবৃত্তি / এতিম' : 'e.g., Scholarship'}
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white dark:bg-slate-800"
                    />
                  </div>
                </div>
              </div>
            )}
          </div>

          <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-end gap-2">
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
                    ? 'ভর্তি হচ্ছে...'
                    : 'Confirming...'
                  : isBn
                    ? 'ভর্তি নিশ্চিত করুন'
                    : 'Confirm Admission'}
              </span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
