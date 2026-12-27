import React, { useState } from 'react';
import { X, CheckCircle2, ShieldAlert, Shuffle, FileSpreadsheet, ClipboardCheck, UserCheck } from 'lucide-react';
import { AdmissionCampaign, AdmissionVisibleMethod } from '../../types';
import { assignCampaignSelectionMethod } from '../../services/admission/admissionCoreService';
import { toBengaliNumber } from '../../utils/bengaliUtils';
import { toast } from '../../utils/toast';

interface AdmissionMethodPickerModalProps {
  isOpen: boolean;
  onClose: () => void;
  campaign: AdmissionCampaign;
  onAssigned: (method: AdmissionVisibleMethod) => Promise<void>;
  isBn: boolean;
}

const FOUR_METHODS: Array<{
  id: AdmissionVisibleMethod;
  bn: string;
  en: string;
  descBn: string;
  descEn: string;
  icon: React.FC<{ className?: string }>;
}> = [
  {
    id: 'direct',
    bn: 'সরাসরি ভর্তি',
    en: 'Direct Admission',
    descBn: 'পরীক্ষা বা লটারি ছাড়াই যোগ্য আবেদনকারীদের সরাসরি ভর্তি নিশ্চিত করুন (টিসি-সহ বদলি ভর্তিও এর আওতায়)।',
    descEn: 'Confirm eligible applicants directly without test or lottery (includes authorized TC transfer-in cases).',
    icon: UserCheck,
  },
  {
    id: 'local_lottery',
    bn: 'লটারি',
    en: 'Lottery',
    descBn: 'অফিস মোড অথবা প্রজেক্টরের জন্য অডিটযোগ্য লাইভ লটারি ড্র চালিয়ে নির্বাচিত ও অপেক্ষমাণ তালিকা তৈরি করুন।',
    descEn: 'Run an auditable local draw in Office Mode or fullscreen Live Draw Studio with locked waiting list.',
    icon: Shuffle,
  },
  {
    id: 'admission_test',
    bn: 'ভর্তি পরীক্ষা',
    en: 'Admission Test',
    descBn: 'বিষয়, নম্বর, প্রবেশপত্র, উপস্থিতি ও নম্বর এন্ট্রির মাধ্যমে মেধা ও অপেক্ষমাণ তালিকা তৈরি করুন।',
    descEn: 'Configure subjects, admit cards, attendance, marks entry, and merit/waiting list ranking.',
    icon: ClipboardCheck,
  },
  {
    id: 'official_import',
    bn: 'সেন্ট্রাল ফলাফল',
    en: 'Central Result',
    descBn: 'সরকারি বা বোর্ড পোর্টালের প্রকাশিত Excel/CSV ফলাফল নির্ভুল আইডি মিলিয়ে আমদানি ও ভর্তি করুন।',
    descEn: 'Import official government/board selection and waiting lists matched strictly by verified IDs.',
    icon: FileSpreadsheet,
  },
];

export const AdmissionMethodPickerModal: React.FC<AdmissionMethodPickerModalProps> = ({
  isOpen,
  onClose,
  campaign,
  onAssigned,
  isBn,
}) => {
  const isChangingExisting = campaign.selectionMode !== 'pending';
  const defaultSelected: AdmissionVisibleMethod = campaign.isMandatoryCentralSelection
    ? 'official_import'
    : campaign.selectionMode === 'pending' || campaign.selectionMode === 'tc_transfer'
      ? 'direct'
      : campaign.selectionMode;

  const [selected, setSelected] = useState<AdmissionVisibleMethod>(defaultSelected);
  const [correctionReason, setCorrectionReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!isOpen) return null;

  const handleSave = async () => {
    setError(null);
    if (isChangingExisting && selected !== campaign.selectionMode && !correctionReason.trim()) {
      setError(
        isBn
          ? 'ভর্তির পদ্ধতি পরিবর্তনের কারণ উল্লেখ করুন।'
          : 'Please provide an authorized reason for changing the admission method.'
      );
      return;
    }

    setSaving(true);
    try {
      const res = await assignCampaignSelectionMethod(campaign.id, selected, {
        expectedRevision: campaign.revision,
        authorizedCorrectionReason: correctionReason.trim() || undefined,
      });
      const label = FOUR_METHODS.find((m) => m.id === selected);
      toast.success(
        isBn
          ? `ভর্তির পদ্ধতি "${label?.bn}" নির্ধারিত হয়েছে (${toBengaliNumber(res.data.updatedApplicationCount)}টি আবেদন হালনাগাদ)।`
          : `Admission method set to "${label?.en}" (${res.data.updatedApplicationCount} application(s) updated).`
      );
      await onAssigned(selected);
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to assign admission method.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="choose-method-title"
        className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xl w-full max-w-xl overflow-hidden"
      >
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <div>
            <h2 id="choose-method-title" className="text-lg font-bold text-slate-900 dark:text-slate-100">
              {isBn ? 'ভর্তির পদ্ধতি নির্ধারণ করুন' : 'Choose Admission Method'}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {isBn ? campaign.titleBn : campaign.titleEn} &middot;{' '}
              {isBn ? campaign.classLabelBn || campaign.classLabel : campaign.classLabel}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={isBn ? 'বন্ধ করুন' : 'Close'}
            className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-4 text-xs">
          {error && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 font-medium">
              {error}
            </div>
          )}

          {campaign.isMandatoryCentralSelection && (
            <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 flex items-start gap-2">
              <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                {isBn
                  ? 'এই কার্যক্রমে সরকারি/কেন্দ্রীয় নির্বাচন বাধ্যতামূলক। কেবল "সেন্ট্রাল ফলাফল" পদ্ধতি ব্যবহার করা যাবে।'
                  : 'Mandatory government/central selection applies to this campaign. Only Central Result import is permitted.'}
              </span>
            </div>
          )}

          {/* Exactly Four Clear Method Choices */}
          <div className="space-y-2.5">
            {FOUR_METHODS.map((method) => {
              const Icon = method.icon;
              const disabled = campaign.isMandatoryCentralSelection && method.id !== 'official_import';
              const active = selected === method.id;
              return (
                <button
                  key={method.id}
                  type="button"
                  disabled={disabled}
                  onClick={() => setSelected(method.id)}
                  className={`w-full text-left p-3.5 rounded-xl border transition-colors flex items-start gap-3 ${
                    disabled
                      ? 'opacity-45 cursor-not-allowed bg-slate-50 border-slate-200'
                      : active
                        ? 'bg-indigo-50/70 dark:bg-indigo-950/40 border-indigo-600 cursor-pointer'
                        : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer'
                  }`}
                >
                  <div
                    className={`p-2 rounded-lg shrink-0 ${
                      active ? 'bg-indigo-600 text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    <Icon className="w-4 h-4" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-bold text-slate-900 dark:text-slate-100">
                        {isBn ? method.bn : method.en}
                      </span>
                      {active && <CheckCircle2 className="w-4 h-4 text-indigo-600 shrink-0" />}
                    </div>
                    <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5 leading-relaxed">
                      {isBn ? method.descBn : method.descEn}
                    </p>
                  </div>
                </button>
              );
            })}
          </div>

          {isChangingExisting && selected !== campaign.selectionMode && (
            <div>
              <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                {isBn ? 'পদ্ধতি পরিবর্তনের অনুমোদিত কারণ' : 'Authorized Reason for Changing Method'}
              </label>
              <input
                type="text"
                value={correctionReason}
                onChange={(e) => setCorrectionReason(e.target.value)}
                placeholder={isBn ? 'যেমন: ভর্তি কমিটির সিদ্ধান্ত অনুযায়ী সংশোধন' : 'e.g., Updated per admission committee resolution'}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
              />
            </div>
          )}

          <p className="text-[11px] text-slate-500">
            {isBn
              ? 'দ্রষ্টব্য: পদ্ধতি নির্ধারণ করলে কোনো শিক্ষার্থী স্বয়ংক্রিয়ভাবে ভর্তি হবে না বা লটারি ড্র শুরু হবে না। পরবর্তী ধাপে অনুমোদনের মাধ্যমে ভর্তি নিশ্চিত করবেন।'
              : 'Note: Choosing a method sets the campaign policy only — it will not automatically admit anyone or trigger an irreversible draw.'}
          </p>

          <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-lg border border-slate-300 text-slate-700 font-semibold hover:bg-slate-50 cursor-pointer"
            >
              {isBn ? 'বাতিল' : 'Cancel'}
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={handleSave}
              className="px-5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-semibold disabled:opacity-50 cursor-pointer"
            >
              {saving
                ? isBn
                  ? 'সংরক্ষণ হচ্ছে...'
                  : 'Saving...'
                : isBn
                  ? 'পদ্ধতি নিশ্চিত করুন'
                  : 'Confirm Method'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
