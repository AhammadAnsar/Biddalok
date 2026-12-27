import React, { useState } from 'react';
import { X, Plus, Trash2, ShieldAlert } from 'lucide-react';
import {
  AcademicClass,
  AcademicGroup,
  AcademicSection,
  AcademicSession,
  AdmissionDocumentType,
  AdmissionInstitutionLevel,
  AdmissionSelectionMode,
  AdmissionYearItem,
} from '../../types';
import {
  createAdmissionCampaign,
  DOCUMENT_TYPE_LABELS,
} from '../../services/admission/admissionCoreService';
import { toast } from '../../utils/toast';

interface CampaignPolicyModalProps {
  isOpen: boolean;
  onClose: () => void;
  onCreated: (campaignId: string) => void;
  isBn: boolean;
  admissionYears: AdmissionYearItem[];
  academicSessions: AcademicSession[];
  academicClasses: AcademicClass[];
  academicGroups: AcademicGroup[];
  academicSections: AcademicSection[];
}

const INSTITUTION_LEVELS: Array<{ value: AdmissionInstitutionLevel; bn: string; en: string }> = [
  { value: 'primary_kg', bn: 'প্রাথমিক / কিন্ডারগার্টেন', en: 'Primary / Kindergarten' },
  { value: 'school_secondary', bn: 'মাধ্যমিক স্কুল / স্কুল অ্যান্ড কলেজ', en: 'Secondary School / School & College' },
  { value: 'madrasa_ibtedayi_dakhil', bn: 'এবতেদায়ী / দাখিল মাদরাসা', en: 'Ibtedayi / Dakhil Madrasa' },
  { value: 'college_hsc_alim', bn: 'একাদশ / আলিম কলেজ', en: 'Higher Secondary (XI / Alim)' },
  { value: 'technical_higher', bn: 'কারিগরি / উচ্চশিক্ষা (BTEB / NU)', en: 'Technical / Higher Education' },
];

const SELECTION_MODES: Array<{ value: AdmissionSelectionMode; bn: string; en: string }> = [
  { value: 'direct', bn: 'সরাসরি ভর্তি (Direct Admission)', en: 'Direct Admission' },
  { value: 'tc_transfer', bn: 'টিসি-সহ বদলি ভর্তি (Transfer-in with TC)', en: 'Transfer-in with TC' },
  { value: 'admission_test', bn: 'ভর্তি পরীক্ষা ও মেধাতালিকা (Admission Test)', en: 'Admission Test & Merit' },
  { value: 'local_lottery', bn: 'স্থানীয় অডিটযোগ্য লটারি (Local Lottery)', en: 'Auditable Local Lottery' },
  { value: 'official_import', bn: 'সরকারি / কেন্দ্রীয় ফল আমদানি (Official Import)', en: 'Official / Central Result Import' },
];

const ALL_DOC_TYPES: AdmissionDocumentType[] = [
  'birth_certificate',
  'photo',
  'previous_marksheet',
  'tc',
  'father_nid',
  'mother_nid',
  'quota_certificate',
];

export const CampaignPolicyModal: React.FC<CampaignPolicyModalProps> = ({
  isOpen,
  onClose,
  onCreated,
  isBn,
  admissionYears,
  academicSessions,
  academicClasses,
  academicGroups,
  academicSections,
}) => {
  const defaultYear = admissionYears.find((y) => y.isDefault) || admissionYears[0];
  const defaultSession = academicSessions.find((s) => s.isDefault) || academicSessions[0];
  const defaultClass = academicClasses.find((c) => c.isDefault) || academicClasses[0];

  const [titleBn, setTitleBn] = useState('');
  const [titleEn, setTitleEn] = useState('');
  const [institutionLevel, setInstitutionLevel] = useState<AdmissionInstitutionLevel>('school_secondary');
  const [admissionYearId, setAdmissionYearId] = useState(defaultYear?.id || '');
  const [sessionId, setSessionId] = useState(defaultSession?.id || '');
  const [classId, setClassId] = useState(defaultClass?.id || '');
  const [groupId, setGroupId] = useState('');
  const [sectionId, setSectionId] = useState('');
  const [selectionMode, setSelectionMode] = useState<AdmissionSelectionMode>('admission_test');
  const [isMandatoryCentral, setIsMandatoryCentral] = useState(false);
  const [allowDirectException, setAllowDirectException] = useState(false);
  const [allowTcException, setAllowTcException] = useState(true);
  const [authorityName, setAuthorityName] = useState('');
  const [circularRef, setCircularRef] = useState('');
  const [applicationStartDate, setApplicationStartDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [applicationEndDate, setApplicationEndDate] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() + 30);
    return d.toISOString().slice(0, 10);
  });
  const [offerValidityDays, setOfferValidityDays] = useState(7);
  const [waitlistEnabled, setWaitlistEnabled] = useState(true);
  const [requiredDocs, setRequiredDocs] = useState<AdmissionDocumentType[]>(['birth_certificate', 'photo']);
  const [seatPools, setSeatPools] = useState<
    Array<{ quotaCode: string; quotaLabelBn: string; quotaLabelEn: string; totalCapacity: number; allowFallbackToGeneral: boolean }>
  >([
    { quotaCode: 'GENERAL', quotaLabelBn: 'সাধারণ আসন', quotaLabelEn: 'General Seats', totalCapacity: 60, allowFallbackToGeneral: false },
  ]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!isOpen) return null;

  const toggleDoc = (doc: AdmissionDocumentType) => {
    setRequiredDocs((prev) => (prev.includes(doc) ? prev.filter((d) => d !== doc) : [...prev, doc]));
  };

  const handleMandatoryCentralChange = (checked: boolean) => {
    setIsMandatoryCentral(checked);
    if (checked && selectionMode === 'local_lottery') {
      setSelectionMode('official_import');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const yrObj = admissionYears.find((y) => y.id === admissionYearId);
    const sesObj = academicSessions.find((s) => s.id === sessionId);
    const clsObj = academicClasses.find((c) => c.id === classId);
    const grpObj = academicGroups.find((g) => g.id === groupId);
    const secObj = academicSections.find((s) => s.id === sectionId);

    if (!clsObj || !sesObj || !yrObj) {
      setError(isBn ? 'ভর্তি সাল, শিক্ষাবর্ষ এবং শ্রেণি নির্বাচন করুন।' : 'Please select admission year, session, and class.');
      return;
    }

    const fallbackTitleBn = `${clsObj.nameBn || clsObj.name} ভর্তি কার্যক্রম ${yrObj.yearBn || yrObj.year}`;
    const fallbackTitleEn = `${clsObj.name} Admission Cycle ${yrObj.year}`;

    setSaving(true);
    try {
      const res = await createAdmissionCampaign({
        titleBn: titleBn.trim() || fallbackTitleBn,
        titleEn: titleEn.trim() || fallbackTitleEn,
        institutionLevel,
        admissionYearId: yrObj.id,
        admissionYearLabel: yrObj.year,
        sessionId: sesObj.id,
        sessionLabel: sesObj.name,
        classId: clsObj.id,
        classLabel: clsObj.name,
        classLabelBn: clsObj.nameBn,
        groupId: grpObj?.id || '',
        groupLabel: grpObj?.name || '',
        sectionId: secObj?.id || '',
        sectionLabel: secObj?.name || '',
        selectionMode,
        isMandatoryCentralSelection: isMandatoryCentral,
        allowDirectException: isMandatoryCentral ? false : allowDirectException,
        allowTcException,
        authorityName: authorityName.trim() || undefined,
        circularRef: circularRef.trim() || undefined,
        applicationStartDate,
        applicationEndDate,
        requiredDocuments: requiredDocs,
        offerValidityDays,
        waitlistEnabled,
        seatPools,
        autoApprovePolicy: true,
      });
      toast.success(
        isBn
          ? `ভর্তি কার্যক্রম "${res.data.campaign.code}" সফলভাবে তৈরি হয়েছে।`
          : `Admission cycle "${res.data.campaign.code}" created successfully.`
      );
      onCreated(res.data.campaign.id);
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Failed to create admission campaign.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xl w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <div>
            <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">
              {isBn ? 'নতুন ভর্তি কার্যক্রম ও নীতিমালা' : 'New Admission Cycle & Policy'}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {isBn
                ? 'প্রতিষ্ঠানের স্তর, শ্রেণি, অনুমোদিত নির্বাচন পদ্ধতি ও আসন পুল নির্ধারণ করুন।'
                : 'Configure institution level, academic target, authorized selection mode, and seat pools.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 overflow-y-auto space-y-5 text-sm">
          {error && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-medium">
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                {isBn ? 'কার্যক্রমের নাম (বাংলা)' : 'Cycle Title (Bangla)'}
              </label>
              <input
                type="text"
                value={titleBn}
                onChange={(e) => setTitleBn(e.target.value)}
                placeholder={isBn ? 'যেমন: ষষ্ঠ শ্রেণি ভর্তি ২০২৭' : 'e.g., ষষ্ঠ শ্রেণি ভর্তি ২০২৭'}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                {isBn ? 'কার্যক্রমের নাম (ইংরেজি)' : 'Cycle Title (English)'}
              </label>
              <input
                type="text"
                value={titleEn}
                onChange={(e) => setTitleEn(e.target.value)}
                placeholder="e.g., Class 6 Admission 2027"
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                {isBn ? 'ভর্তি সাল' : 'Admission Year'}
              </label>
              <select
                value={admissionYearId}
                onChange={(e) => setAdmissionYearId(e.target.value)}
                required
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
              >
                {admissionYears.map((y) => (
                  <option key={y.id} value={y.id}>
                    {isBn ? y.yearBn || y.year : y.year}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                {isBn ? 'শিক্ষাবর্ষ / সেশন' : 'Academic Session'}
              </label>
              <select
                value={sessionId}
                onChange={(e) => setSessionId(e.target.value)}
                required
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
              >
                {academicSessions.map((s) => (
                  <option key={s.id} value={s.id}>
                    {isBn ? s.nameBn || s.name : s.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                {isBn ? 'শ্রেণি' : 'Class'}
              </label>
              <select
                value={classId}
                onChange={(e) => setClassId(e.target.value)}
                required
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
              >
                {academicClasses.map((c) => (
                  <option key={c.id} value={c.id}>
                    {isBn ? c.nameBn || c.name : c.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                {isBn ? 'প্রতিষ্ঠানের স্তর' : 'Institution Level'}
              </label>
              <select
                value={institutionLevel}
                onChange={(e) => setInstitutionLevel(e.target.value as AdmissionInstitutionLevel)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
              >
                {INSTITUTION_LEVELS.map((l) => (
                  <option key={l.value} value={l.value}>
                    {isBn ? l.bn : l.en}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                {isBn ? 'অনুমোদিত নির্বাচন পদ্ধতি' : 'Authorized Selection Mode'}
              </label>
              <select
                value={selectionMode}
                onChange={(e) => setSelectionMode(e.target.value as AdmissionSelectionMode)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
              >
                {SELECTION_MODES.map((m) => (
                  <option
                    key={m.value}
                    value={m.value}
                    disabled={isMandatoryCentral && m.value === 'local_lottery'}
                  >
                    {isBn ? m.bn : m.en}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Optional Group & Section Scope */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                {isBn ? 'বিভাগ (ঐচ্ছিক)' : 'Group (Optional)'}
              </label>
              <select
                value={groupId}
                onChange={(e) => setGroupId(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
              >
                <option value="">{isBn ? 'সকল / প্রযোজ্য নয়' : 'All / Not Applicable'}</option>
                {academicGroups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {isBn ? g.nameBn || g.name : g.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                {isBn ? 'শাখা (ঐচ্ছিক)' : 'Section (Optional)'}
              </label>
              <select
                value={sectionId}
                onChange={(e) => setSectionId(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
              >
                <option value="">{isBn ? 'সকল / প্রযোজ্য নয়' : 'All / Not Applicable'}</option>
                {academicSections.map((s) => (
                  <option key={s.id} value={s.id}>
                    {isBn ? s.nameBn || s.name : s.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Policy Switches */}
          <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-2.5">
            <label className="flex items-start gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={isMandatoryCentral}
                onChange={(e) => handleMandatoryCentralChange(e.target.checked)}
                className="mt-0.5 rounded text-indigo-600"
              />
              <div>
                <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                  {isBn
                    ? 'সরকারি / কেন্দ্রীয় নির্বাচন বাধ্যতামূলক (GSA / XI Central Selection)'
                    : 'Mandatory Government / Central Selection (Locks out local lottery)'}
                </div>
                {isMandatoryCentral && (
                  <div className="text-[11px] text-amber-700 dark:text-amber-300 flex items-center gap-1 mt-0.5">
                    <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                    <span>
                      {isBn
                        ? 'এই নীতিমালায় স্থানীয় লটারি ড্র স্বয়ংক্রিয়ভাবে বন্ধ থাকবে এবং কেবল অনুমোদিত সরকারি ফলাফল আমদানি করা যাবে।'
                        : 'Local lottery draw is locked out; only verified official selection results may be imported.'}
                    </span>
                  </div>
                )}
              </div>
            </label>

            <div className="flex flex-wrap gap-4 pt-1">
              <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={allowTcException}
                  onChange={(e) => setAllowTcException(e.target.checked)}
                  className="rounded text-indigo-600"
                />
                <span>{isBn ? 'টিসি (TC) ব্যতিক্রম অনুমোদিত' : 'Allow TC Transfer Exception'}</span>
              </label>
              {!isMandatoryCentral && (
                <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={allowDirectException}
                    onChange={(e) => setAllowDirectException(e.target.checked)}
                    className="rounded text-indigo-600"
                  />
                  <span>{isBn ? 'সরাসরি ভর্তি ব্যতিক্রম' : 'Allow Direct Exception'}</span>
                </label>
              )}
              <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={waitlistEnabled}
                  onChange={(e) => setWaitlistEnabled(e.target.checked)}
                  className="rounded text-indigo-600"
                />
                <span>{isBn ? 'অপেক্ষমাণ তালিকা (Waitlist)' : 'Enable Waiting List'}</span>
              </label>
            </div>
          </div>

          {/* Dates, Circular Ref & Offer Validity */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                {isBn ? 'আবেদন শুরু' : 'Start Date'}
              </label>
              <input
                type="date"
                value={applicationStartDate}
                onChange={(e) => setApplicationStartDate(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                {isBn ? 'আবেদন শেষ' : 'End Date'}
              </label>
              <input
                type="date"
                value={applicationEndDate}
                onChange={(e) => setApplicationEndDate(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                {isBn ? 'অফারের মেয়াদ (দিন)' : 'Offer Validity (Days)'}
              </label>
              <input
                type="number"
                min={1}
                max={90}
                value={offerValidityDays}
                onChange={(e) => setOfferValidityDays(Math.max(1, Number(e.target.value || 7)))}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                {isBn ? 'অনুমোদনকারী কর্তৃপক্ষ (ঐচ্ছিক)' : 'Governing Authority (Optional)'}
              </label>
              <input
                type="text"
                value={authorityName}
                onChange={(e) => setAuthorityName(e.target.value)}
                placeholder={isBn ? 'যেমন: মাউশি / বোর্ড / ভর্তি কমিটি' : 'e.g., DSHE / Board / Admission Committee'}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                {isBn ? 'পরিপত্র / নীতিমালা স্মারক (ঐচ্ছিক)' : 'Circular Reference (Optional)'}
              </label>
              <input
                type="text"
                value={circularRef}
                onChange={(e) => setCircularRef(e.target.value)}
                placeholder="e.g., 37.02.0000.104..."
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
              />
            </div>
          </div>

          {/* Seat Pools */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <label className="text-xs font-bold text-slate-800 dark:text-slate-200">
                {isBn ? 'আসন পুল ও কোটা বিন্যাস (Seat Pools)' : 'Seat Pools & Quotas'}
              </label>
              <button
                type="button"
                onClick={() =>
                  setSeatPools((prev) => [
                    ...prev,
                    {
                      quotaCode: `QUOTA_${prev.length + 1}`,
                      quotaLabelBn: 'সংরক্ষিত কোটা',
                      quotaLabelEn: 'Reserved Quota',
                      totalCapacity: 5,
                      allowFallbackToGeneral: true,
                    },
                  ])
                }
                className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 hover:text-indigo-700 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{isBn ? 'কোটা যোগ করুন' : 'Add Quota Pool'}</span>
              </button>
            </div>
            <div className="space-y-2">
              {seatPools.map((pool, idx) => (
                <div key={idx} className="grid grid-cols-12 gap-2 items-center">
                  <input
                    type="text"
                    value={pool.quotaCode}
                    onChange={(e) => {
                      const v = e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '');
                      setSeatPools((prev) => prev.map((p, i) => (i === idx ? { ...p, quotaCode: v } : p)));
                    }}
                    placeholder="CODE"
                    className="col-span-3 px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs font-mono"
                  />
                  <input
                    type="text"
                    value={pool.quotaLabelBn}
                    onChange={(e) =>
                      setSeatPools((prev) => prev.map((p, i) => (i === idx ? { ...p, quotaLabelBn: e.target.value, quotaLabelEn: e.target.value } : p)))
                    }
                    placeholder={isBn ? 'কোটার নাম' : 'Quota Label'}
                    className="col-span-5 px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs"
                  />
                  <input
                    type="number"
                    min={0}
                    value={pool.totalCapacity}
                    onChange={(e) =>
                      setSeatPools((prev) =>
                        prev.map((p, i) => (i === idx ? { ...p, totalCapacity: Math.max(0, Number(e.target.value || 0)) } : p))
                      )
                    }
                    className="col-span-3 px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold text-center"
                  />
                  <div className="col-span-1 text-right">
                    {seatPools.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setSeatPools((prev) => prev.filter((_, i) => i !== idx))}
                        className="p-1 text-slate-400 hover:text-rose-600 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Required Documents */}
          <div>
            <label className="block text-xs font-bold text-slate-800 dark:text-slate-200 mb-2">
              {isBn ? 'প্রয়োজনীয় নথিপত্র (যাচাই তালিকা)' : 'Required Verification Documents'}
            </label>
            <div className="flex flex-wrap gap-2">
              {ALL_DOC_TYPES.map((dt) => {
                const active = requiredDocs.includes(dt);
                return (
                  <button
                    key={dt}
                    type="button"
                    onClick={() => toggleDoc(dt)}
                    className={`px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                      active
                        ? 'bg-indigo-50 border-indigo-300 text-indigo-800'
                        : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    {isBn ? DOCUMENT_TYPE_LABELS[dt].bn : DOCUMENT_TYPE_LABELS[dt].en}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-lg border border-slate-300 text-slate-700 text-xs font-semibold hover:bg-slate-50 cursor-pointer"
            >
              {isBn ? 'বাতিল' : 'Cancel'}
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold disabled:opacity-50 cursor-pointer"
            >
              {saving
                ? isBn
                  ? 'সংরক্ষণ হচ্ছে...'
                  : 'Saving...'
                : isBn
                  ? 'কার্যক্রম ও নীতিমালা সংরক্ষণ করুন'
                  : 'Save Cycle & Policy'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
