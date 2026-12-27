import React, { useState } from 'react';
import { X, CheckCircle2, AlertTriangle } from 'lucide-react';
import { AdmissionCampaign, BulkAdmissionResult } from '../../types';
import { confirmBulkAdmissions } from '../../services/admission/admissionOrchestrationService';
import { toBengaliNumber } from '../../utils/bengaliUtils';
import { toast } from '../../utils/toast';

interface BulkConfirmAdmissionModalProps {
  isOpen: boolean;
  onClose: () => void;
  onCompleted: () => Promise<void>;
  campaign: AdmissionCampaign;
  applicationIds: string[];
  freeSeats: number;
  isBn: boolean;
}

export const BulkConfirmAdmissionModal: React.FC<BulkConfirmAdmissionModalProps> = ({
  isOpen,
  onClose,
  onCompleted,
  campaign,
  applicationIds,
  freeSeats,
  isBn,
}) => {
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<BulkAdmissionResult | null>(null);

  if (!isOpen) return null;

  const exceedsSeats = applicationIds.length > freeSeats;

  const handleConfirm = async () => {
    setSubmitting(true);
    try {
      const res = await confirmBulkAdmissions({
        applicationIds,
        reason: 'Bulk authorized admission confirmation',
      });
      setResult(res);
      if (res.succeeded.length > 0 && res.failed.length === 0) {
        toast.success(
          isBn
            ? `${toBengaliNumber(res.succeeded.length)} জন শিক্ষার্থীর ভর্তি সফলভাবে সম্পন্ন হয়েছে।`
            : `${res.succeeded.length} student(s) admitted successfully.`
        );
      } else if (res.succeeded.length > 0 && res.failed.length > 0) {
        toast.error(
          isBn
            ? `${toBengaliNumber(res.succeeded.length)} জন ভর্তিকৃত, ${toBengaliNumber(res.failed.length)} জনের ভর্তি সম্পন্ন হয়নি। বিস্তারিত দেখুন।`
            : `${res.succeeded.length} admitted, ${res.failed.length} could not be admitted. Review details below.`
        );
      } else if (res.failed.length > 0) {
        toast.error(
          isBn
            ? `${toBengaliNumber(res.failed.length)} জনের ভর্তি সম্পন্ন করা যায়নি।`
            : `${res.failed.length} application(s) could not be admitted.`
        );
      }
      await onCompleted();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Bulk admission confirmation failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
      <div
        role="dialog"
        aria-modal="true"
        className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xl w-full max-w-lg max-h-[85vh] flex flex-col overflow-hidden"
      >
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
            {result
              ? isBn
                ? 'ভর্তি নিশ্চিতকরণের ফলাফল'
                : 'Admission Confirmation Summary'
              : isBn
                ? 'একসাথে ভর্তি নিশ্চিত করুন'
                : 'Confirm Selected Admissions'}
          </h2>
          <button
            type="button"
            onClick={() => {
              setResult(null);
              onClose();
            }}
            className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-4 text-xs">
          {!result ? (
            <>
              <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 p-4 space-y-2">
                <div className="flex justify-between">
                  <span className="text-slate-500">{isBn ? 'নির্বাচিত আবেদন সংখ্যা' : 'Selected Applications'}</span>
                  <strong className="text-slate-900 dark:text-slate-100 tabular-nums">
                    {isBn ? toBengaliNumber(applicationIds.length) : applicationIds.length}
                  </strong>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">{isBn ? 'বর্তমান খালি আসন' : 'Available Seats'}</span>
                  <strong className="text-emerald-700 tabular-nums">
                    {isBn ? toBengaliNumber(freeSeats) : freeSeats}
                  </strong>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">{isBn ? 'শ্রেণি ও সেশন' : 'Class & Session'}</span>
                  <strong className="text-slate-900 dark:text-slate-100">
                    {isBn ? campaign.classLabelBn || campaign.classLabel : campaign.classLabel} &middot;{' '}
                    {isBn ? toBengaliNumber(campaign.sessionLabel) : campaign.sessionLabel}
                  </strong>
                </div>
              </div>

              {exceedsSeats && (
                <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>
                    {isBn
                      ? `নির্বাচিত আবেদন (${toBengaliNumber(applicationIds.length)}) খালি আসনের (${toBengaliNumber(freeSeats)}) চেয়ে বেশি। সিস্টেম সর্বোচ্চ খালি আসন পর্যন্ত ভর্তি করবে এবং বাকিগুলো নিরাপদে বাদ রাখবে।`
                      : `Selected count (${applicationIds.length}) exceeds available seats (${freeSeats}). Only available seats will be filled; remaining candidates will be reported safely without overbooking.`}
                  </span>
                </div>
              )}

              <p className="text-slate-500 leading-relaxed">
                {isBn
                  ? 'প্রতিটি যোগ্য আবেদনকারীর জন্য স্বয়ংক্রিয়ভাবে শিক্ষার্থী আইডি ও শ্রেণি রোল বরাদ্দ হবে। ডুপ্লিকেট বা অসম্পূর্ণ টিসি থাকা আবেদন স্বয়ংক্রিয়ভাবে আলাদা তালিকায় দেখানো হবে।'
                  : 'Each eligible candidate will receive a canonical Student ID and sequential Class Roll automatically. Any unresolved duplicate or pending TC exceptions will be flagged without partial writes.'}
              </p>
            </>
          ) : (
            <div className="space-y-3">
              <div className="grid grid-cols-3 gap-2 text-center">
                <div className="p-2.5 rounded-lg bg-emerald-50 border border-emerald-200">
                  <div className="text-lg font-bold text-emerald-800 tabular-nums">
                    {isBn ? toBengaliNumber(result.succeeded.length) : result.succeeded.length}
                  </div>
                  <div className="text-[11px] font-semibold text-emerald-700">
                    {isBn ? 'ভর্তি সম্পন্ন' : 'Admitted'}
                  </div>
                </div>
                <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200">
                  <div className="text-lg font-bold text-slate-700 tabular-nums">
                    {isBn ? toBengaliNumber(result.skipped.length) : result.skipped.length}
                  </div>
                  <div className="text-[11px] font-semibold text-slate-600">
                    {isBn ? 'ইতিমধ্যে ভর্তিকৃত' : 'Skipped'}
                  </div>
                </div>
                <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200">
                  <div className="text-lg font-bold text-rose-700 tabular-nums">
                    {isBn ? toBengaliNumber(result.failed.length) : result.failed.length}
                  </div>
                  <div className="text-[11px] font-semibold text-rose-700">
                    {isBn ? 'সমস্যা / বাকি' : 'Not Admitted'}
                  </div>
                </div>
              </div>

              {result.succeeded.length > 0 && (
                <div className="space-y-1">
                  <div className="font-bold text-emerald-800">{isBn ? 'ভর্তি সম্পন্ন তালিকা:' : 'Admitted Students:'}</div>
                  <div className="max-h-36 overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-lg">
                    {result.succeeded.map((item) => (
                      <div key={item.applicationId} className="px-3 py-1.5 flex items-center justify-between gap-2">
                        <span className="font-medium text-slate-800 truncate">
                          {item.applicationNo} &middot; {item.applicantName}
                        </span>
                        <span className="font-mono font-bold text-emerald-700 shrink-0">
                          ID: {item.studentId} · {isBn ? `রোল ${toBengaliNumber(item.classRoll || '')}` : `Roll ${item.classRoll}`}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {result.failed.length > 0 && (
                <div className="space-y-1">
                  <div className="font-bold text-rose-800">{isBn ? 'যেগুলোর ভর্তি সম্পন্ন হয়নি:' : 'Not Admitted (Requires Attention):'}</div>
                  <div className="max-h-40 overflow-y-auto divide-y divide-rose-100 border border-rose-200 rounded-lg bg-rose-50/40">
                    {result.failed.map((item) => (
                      <div key={item.applicationId} className="px-3 py-2 space-y-0.5">
                        <div className="font-semibold text-slate-900">
                          {item.applicationNo} &middot; {item.applicantName}
                        </div>
                        <div className="text-[11px] text-rose-700">{item.reason}</div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="px-5 py-3.5 border-t border-slate-200 dark:border-slate-800 flex items-center justify-end gap-2">
          {!result ? (
            <>
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-lg border border-slate-300 text-slate-700 text-xs font-semibold hover:bg-slate-50 cursor-pointer"
              >
                {isBn ? 'বাতিল' : 'Cancel'}
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={handleConfirm}
                className="inline-flex items-center gap-1.5 px-5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold disabled:opacity-50 cursor-pointer"
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>
                  {submitting
                    ? isBn
                      ? 'ভর্তি চলছে...'
                      : 'Confirming...'
                    : isBn
                      ? 'ভর্তি নিশ্চিত করুন'
                      : 'Confirm Admission'}
                </span>
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => {
                setResult(null);
                onClose();
              }}
              className="px-5 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer"
            >
              {isBn ? 'ঠিক আছে' : 'Done'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
