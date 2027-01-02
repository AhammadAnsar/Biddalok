import React, { useMemo, useState } from 'react';
import { X, Plus, Trash2, ShieldAlert, ChevronDown, ChevronUp } from 'lucide-react';
import {
  AcademicClass,
  AcademicGroup,
  AcademicSection,
  AcademicSession,
  AdmissionDocumentType,
  AdmissionInstitutionLevel,
  AdmissionSelectionMode,
  AdmissionYearItem,
  Institution,
} from '../../types';
import {
  createAdmissionCampaign,
  DOCUMENT_TYPE_LABELS,
} from '../../services/admission/admissionCoreService';
import { toast } from '../../utils/toast';
import {
  sortAcademicClasses,
  sortAcademicSessionsDesc,
  sortAdmissionYearsDesc,
} from '../../utils/academicOrdering';

interface CampaignPolicyModalProps {
  isOpen: boolean;
  onClose: () => void;
  onCreated: (campaignId: string) => void;
  isBn: boolean;
  institution?: Institution | null;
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

const METHOD_CHOICES: Array<{ value: AdmissionSelectionMode; bn: string; en: string }> = [
  { value: 'pending', bn: 'পরে নির্ধারণ করব (আগে আবেদন সংগ্রহ)', en: 'Decide Later (Collect Applications First)' },
  { value: 'direct', bn: 'সরাসরি ভর্তি', en: 'Direct Admission' },
  { value: 'local_lottery', bn: 'লটারি', en: 'Lottery' },
  { value: 'admission_test', bn: 'ভর্তি পরীক্ষা', en: 'Admission Test' },
  { value: 'official_import', bn: 'সেন্ট্রাল ফলাফল', en: 'Central Result' },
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

function inferInstitutionLevel(institution?: Institution | null): AdmissionInstitutionLevel {
  const raw = `${institution?.institutionType || ''} ${institution?.institutionSubtype || ''} ${institution?.name || ''}`.toLowerCase();
  if (raw.includes('madrasa') || raw.includes('dakhil') || raw.includes('alim') || raw.includes('মাদরাসা')) {
    return raw.includes('alim') || raw.includes('fazil') ? 'college_hsc_alim' : 'madrasa_ibtedayi_dakhil';
  }
  if (raw.includes('technical') || raw.includes('polytechnic') || raw.includes('কারিগরি')) {
    return 'technical_higher';
  }
  if (raw.includes('college') && !raw.includes('school')) {
    return 'college_hsc_alim';
  }
  if (raw.includes('primary') || raw.includes('kg') || raw.includes('kindergarten') || raw.includes('প্রাথমিক')) {
    return 'primary_kg';
  }
  return 'school_secondary';
}

export const CampaignPolicyModal: React.FC<CampaignPolicyModalProps> = ({
  isOpen,
  onClose,
  onCreated,
  isBn,
  institution,
  admissionYears,
  academicSessions,
  academicClasses,
  academicGroups,
  academicSections,
}) => {
  const sortedYears = useMemo(() => sortAdmissionYearsDesc(admissionYears), [admissionYears]);
  const sortedSessions = useMemo(() => sortAcademicSessionsDesc(academicSessions), [academicSessions]);
  const sortedClasses = useMemo(() => sortAcademicClasses(academicClasses), [academicClasses]);

  const defaultYear = sortedYears.find((y) => y.isDefault) || sortedYears[0];
  const defaultSession = sortedSessions.find((s) => s.isDefault) || sortedSessions[0];
  const defaultClass = sortedClasses.find((c) => c.isDefault) || sortedClasses[0];

  const [titleInput, setTitleInput] = useState('');
  const [admissionYearId, setAdmissionYearId] = useState(defaultYear?.id || '');
  const [sessionId, setSessionId] = useState(defaultSession?.id || '');
  const [classId, setClassId] = useState(defaultClass?.id || '');
  const [groupId, setGroupId] = useState('');
  const [sectionId, setSectionId] = useState('');
  const [totalSeats, setTotalSeats] = useState<number>(60);
  const [selectionMode, setSelectionMode] = useState<AdmissionSelectionMode>('pending');

  // Collapsed Advanced Settings
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [institutionLevel, setInstitutionLevel] = useState<AdmissionInstitutionLevel>(() =>
    inferInstitutionLevel(institution)
  );
  const [isMandatoryCentral, setIsMandatoryCentral] = useState(false);
  const [allowTcException, setAllowTcException] = useState(true);
  const [authorityName, setAuthorityName] = useState('');
  const [circularRef, setCircularRef] = useState('');
  const [applicationStartDate, setApplicationStartDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [applicationEndDate, setApplicationEndDate] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() + 30);
    return d.toISOString().slice(0, 10);
  });
  const [admissionFeeMajor, setAdmissionFeeMajor] = useState('');
  const [offerValidityDays, setOfferValidityDays] = useState(7);
  const [waitlistEnabled, setWaitlistEnabled] = useState(true);
  const [requiredDocs, setRequiredDocs] = useState<AdmissionDocumentType[]>(['birth_certificate', 'photo']);
  const [extraQuotas, setExtraQuotas] = useState<
    Array<{ quotaCode: string; quotaLabelBn: string; quotaLabelEn: string; totalCapacity: number; allowFallbackToGeneral: boolean }>
  >([]);

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedClass = useMemo(() => sortedClasses.find((c) => c.id === classId), [sortedClasses, classId]);
  const selectedYear = useMemo(() => sortedYears.find((y) => y.id === admissionYearId), [sortedYears, admissionYearId]);
  const selectedSession = useMemo(() => sortedSessions.find((s) => s.id === sessionId), [sortedSessions, sessionId]);

  const suggestedTitleBn = selectedClass
    ? `${selectedClass.nameBn || selectedClass.name} ভর্তি ${selectedYear?.yearBn || selectedSession?.nameBn || selectedYear?.year || ''}`.trim()
    : isBn
      ? 'নতুন ভর্তি কার্যক্রম'
      : 'New Admission';

  if (!isOpen) return null;

  const toggleDoc = (doc: AdmissionDocumentType) => {
    setRequiredDocs((prev) => (prev.includes(doc) ? prev.filter((d) => d !== doc) : [...prev, doc]));
  };

  const handleMandatoryCentralChange = (checked: boolean) => {
    setIsMandatoryCentral(checked);
    if (checked) {
      setSelectionMode('official_import');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const yrObj = selectedYear || admissionYears[0];
    const sesObj = selectedSession || academicSessions[0];
    const clsObj = selectedClass;
    const grpObj = academicGroups.find((g) => g.id === groupId);
    const secObj = academicSections.find((s) => s.id === sectionId);

    if (!clsObj || !sesObj || !yrObj) {
      setError(isBn ? 'অনুগ্রহ করে শ্রেণি ও শিক্ষাবর্ষ নির্বাচন করুন।' : 'Please select class and academic session.');
      return;
    }

    const reservedQuotaSum = extraQuotas.reduce((sum, q) => sum + Math.max(0, q.totalCapacity), 0);
    if (totalSeats < 1) {
      setError(isBn ? 'মোট আসন সংখ্যা অন্তত ১ হতে হবে।' : 'Available seats must be at least 1.');
      return;
    }
    if (reservedQuotaSum > totalSeats) {
      setError(
        isBn
          ? 'সংরক্ষিত কোটার যোগফল মোট আসন সংখ্যার চেয়ে বেশি হতে পারবে না।'
          : 'Reserved quota seats cannot exceed total available seats.'
      );
      return;
    }

    const generalSeats = totalSeats - reservedQuotaSum;
    const seatPools = [
      {
        quotaCode: 'GENERAL',
        quotaLabelBn: 'সাধারণ আসন',
        quotaLabelEn: 'General Seats',
        totalCapacity: generalSeats,
        allowFallbackToGeneral: false,
      },
      ...extraQuotas.filter((q) => q.totalCapacity > 0),
    ];

    const fallbackTitleBn = `${clsObj.nameBn || clsObj.name} ভর্তি ${yrObj.yearBn || yrObj.year}`;
    const fallbackTitleEn = `${clsObj.name} Admission ${yrObj.year}`;
    const cleanTitle = titleInput.trim();
    const feeNum = parseFloat(admissionFeeMajor || '0');
    const admissionFeeMinor = Number.isFinite(feeNum) && feeNum > 0 ? Math.round(feeNum * 100) : 0;

    setSaving(true);
    try {
      const res = await createAdmissionCampaign({
        titleBn: cleanTitle || fallbackTitleBn,
        titleEn: cleanTitle || fallbackTitleEn,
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
        selectionMode: isMandatoryCentral ? 'official_import' : selectionMode,
        isMandatoryCentralSelection: isMandatoryCentral,
        allowDirectException: false,
        allowTcException: isMandatoryCentral ? false : allowTcException,
        authorityName: authorityName.trim() || undefined,
        circularRef: circularRef.trim() || undefined,
        applicationStartDate,
        applicationEndDate,
        requiredDocuments: requiredDocs,
        admissionFeeMinor,
        offerValidityDays,
        waitlistEnabled,
        seatPools,
        autoApprovePolicy: true,
      });
      toast.success(
        isBn
          ? `ভর্তি কার্যক্রম "${res.data.campaign.titleBn}" শুরু হয়েছে। এখন আবেদন গ্রহণ করুন।`
          : `Admission campaign "${res.data.campaign.titleEn}" started.`
      );
      onCreated(res.data.campaign.id);
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to start admission campaign.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4 overflow-y-auto">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="start-admission-title"
        className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xl w-full max-w-xl max-h-[90vh] flex flex-col overflow-hidden"
      >
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <div>
            <h2 id="start-admission-title" className="text-lg font-bold text-slate-900 dark:text-slate-100">
              {isBn ? 'ভর্তি কার্যক্রম শুরু করুন' : 'Start Admission Campaign'}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {isBn
                ? 'শ্রেণি ও আসন সংখ্যা দিয়ে এখনই আবেদন গ্রহণ শুরু করুন; ভর্তির পদ্ধতি পরে নির্ধারণ করা যাবে।'
                : 'Select class and available seats to start receiving applications. You can choose the admission method later.'}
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

        <form onSubmit={handleSubmit} className="p-6 overflow-y-auto space-y-4 text-sm">
          {error && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-medium">
              {error}
            </div>
          )}

          {/* Essential 1: Campaign Name */}
          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              {isBn ? 'ভর্তি কার্যক্রমের নাম' : 'Admission Campaign Name'}
            </label>
            <input
              type="text"
              value={titleInput}
              onChange={(e) => setTitleInput(e.target.value)}
              placeholder={suggestedTitleBn}
              className="w-full px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 text-sm"
            />
          </div>

          {/* Essential 2: Session, Class, Available Seats */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                {isBn ? 'শিক্ষাবর্ষ / সেশন' : 'Session'}
              </label>
              <select
                value={sessionId}
                onChange={(e) => setSessionId(e.target.value)}
                required
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-medium"
              >
                {sortedSessions.map((s) => (
                  <option key={s.id} value={s.id}>
                    {isBn ? s.nameBn || s.name : s.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                {isBn ? 'শ্রেণি' : 'Target Class'}
              </label>
              <select
                value={classId}
                onChange={(e) => setClassId(e.target.value)}
                required
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-medium"
              >
                {sortedClasses.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.code ? `${c.code} — ` : ''}{isBn ? c.nameBn || c.name : c.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                {isBn ? 'মোট আসন সংখ্যা' : 'Available Seats'}
              </label>
              <input
                type="number"
                min={1}
                max={2000}
                value={totalSeats}
                onChange={(e) => setTotalSeats(Math.max(1, Number(e.target.value || 1)))}
                required
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold tabular-nums"
              />
            </div>
          </div>

          {/* Optional Group & Section (only shown if Academic Master has them) */}
          {(academicGroups.length > 0 || academicSections.length > 0) && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {academicGroups.length > 0 && (
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    {isBn ? 'বিভাগ (ঐচ্ছিক)' : 'Group (Optional)'}
                  </label>
                  <select
                    value={groupId}
                    onChange={(e) => setGroupId(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs"
                  >
                    <option value="">{isBn ? 'সকল / প্রযোজ্য নয়' : 'All / Not Applicable'}</option>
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
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    {isBn ? 'শাখা (ঐচ্ছিক)' : 'Section (Optional)'}
                  </label>
                  <select
                    value={sectionId}
                    onChange={(e) => setSectionId(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs"
                  >
                    <option value="">{isBn ? 'সকল / প্রযোজ্য নয়' : 'All / Not Applicable'}</option>
                    {academicSections.map((s) => (
                      <option key={s.id} value={s.id}>
                        {isBn ? s.nameBn || s.name : s.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>
          )}

          {/* Optional Method Picker — defaults to Decide Later */}
          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              {isBn ? 'ভর্তির পদ্ধতি (এখন বা পরে নির্ধারণ করুন)' : 'Admission Method (Choose now or later)'}
            </label>
            <select
              value={isMandatoryCentral ? 'official_import' : selectionMode}
              onChange={(e) => setSelectionMode(e.target.value as AdmissionSelectionMode)}
              disabled={isMandatoryCentral}
              className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-medium disabled:bg-slate-100"
            >
              {METHOD_CHOICES.map((m) => (
                <option key={m.value} value={m.value}>
                  {isBn ? m.bn : m.en}
                </option>
              ))}
            </select>
          </div>

          {/* Collapsed Advanced Settings */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-700 overflow-hidden">
            <button
              type="button"
              onClick={() => setShowAdvanced((prev) => !prev)}
              className="w-full px-4 py-2.5 bg-slate-50 dark:bg-slate-800/70 flex items-center justify-between text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              <span>{isBn ? 'উন্নত সেটিংস (তারিখ, কোটা, কাগজপত্র, ফি ও সরকারি নীতি)' : 'Advanced Settings (Dates, Quotas, Documents, Fees & Policy)'}</span>
              {showAdvanced ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </button>

            {showAdvanced && (
              <div className="p-4 space-y-4 border-t border-slate-200 dark:border-slate-700 text-xs">
                {/* Mandatory Central Policy */}
                <label className="flex items-start gap-2.5 p-3 rounded-lg bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={isMandatoryCentral}
                    onChange={(e) => handleMandatoryCentralChange(e.target.checked)}
                    className="mt-0.5 rounded text-indigo-600"
                  />
                  <div>
                    <div className="font-semibold text-slate-800 dark:text-slate-200">
                      {isBn
                        ? 'সরকারি / কেন্দ্রীয় নির্বাচন বাধ্যতামূলক (GSA / XI কেন্দ্রীয় ভর্তি)'
                        : 'Mandatory Government / Central Selection'}
                    </div>
                    {isMandatoryCentral && (
                      <div className="text-[11px] text-amber-700 dark:text-amber-300 flex items-center gap-1 mt-0.5">
                        <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                        <span>
                          {isBn
                            ? 'স্থানীয় লটারি, পরীক্ষা ও সরাসরি ভর্তি বন্ধ থাকবে — কেবল সরকারি ফলাফল আমদানি করা যাবে।'
                            : 'Local selection methods are locked; only official central results can be imported.'}
                        </span>
                      </div>
                    )}
                  </div>
                </label>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      {isBn ? 'ভর্তি সাল' : 'Admission Year'}
                    </label>
                    <select
                      value={admissionYearId}
                      onChange={(e) => setAdmissionYearId(e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                    >
                      {admissionYears.map((y) => (
                        <option key={y.id} value={y.id}>
                          {isBn ? y.yearBn || y.year : y.year}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      {isBn ? 'আবেদন শুরু' : 'Start Date'}
                    </label>
                    <input
                      type="date"
                      value={applicationStartDate}
                      onChange={(e) => setApplicationStartDate(e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      {isBn ? 'আবেদন শেষ' : 'End Date'}
                    </label>
                    <input
                      type="date"
                      value={applicationEndDate}
                      onChange={(e) => setApplicationEndDate(e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      {isBn ? 'প্রতিষ্ঠানের স্তর' : 'Institution Level'}
                    </label>
                    <select
                      value={institutionLevel}
                      onChange={(e) => setInstitutionLevel(e.target.value as AdmissionInstitutionLevel)}
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                    >
                      {INSTITUTION_LEVELS.map((l) => (
                        <option key={l.value} value={l.value}>
                          {isBn ? l.bn : l.en}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      {isBn ? 'নির্ধারিত ভর্তি ফি (৳, ঐচ্ছিক)' : 'Default Admission Fee (BDT)'}
                    </label>
                    <input
                      type="number"
                      min={0}
                      value={admissionFeeMajor}
                      onChange={(e) => setAdmissionFeeMajor(e.target.value)}
                      placeholder="0"
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      {isBn ? 'অফারের মেয়াদ (দিন)' : 'Offer Validity (Days)'}
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={90}
                      value={offerValidityDays}
                      onChange={(e) => setOfferValidityDays(Math.max(1, Number(e.target.value || 7)))}
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap gap-4">
                  <label className="flex items-center gap-2 text-slate-700 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={waitlistEnabled}
                      onChange={(e) => setWaitlistEnabled(e.target.checked)}
                      className="rounded text-indigo-600"
                    />
                    <span>{isBn ? 'অপেক্ষমাণ তালিকা চালু রাখুন' : 'Enable Waiting List'}</span>
                  </label>
                  {!isMandatoryCentral && (
                    <label className="flex items-center gap-2 text-slate-700 dark:text-slate-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={allowTcException}
                        onChange={(e) => setAllowTcException(e.target.checked)}
                        className="rounded text-indigo-600"
                      />
                      <span>{isBn ? 'টিসি (TC) ভর্তি অনুমোদিত' : 'Allow TC Transfer Admission'}</span>
                    </label>
                  )}
                </div>

                {/* Circular / Authority */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      {isBn ? 'অনুমোদনকারী কর্তৃপক্ষ (ঐচ্ছিক)' : 'Governing Authority (Optional)'}
                    </label>
                    <input
                      type="text"
                      value={authorityName}
                      onChange={(e) => setAuthorityName(e.target.value)}
                      placeholder={isBn ? 'যেমন: মাউশি / বোর্ড / ভর্তি কমিটি' : 'e.g., DSHE / Board'}
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      {isBn ? 'পরিপত্র / স্মারক নং (ঐচ্ছিক)' : 'Circular Ref (Optional)'}
                    </label>
                    <input
                      type="text"
                      value={circularRef}
                      onChange={(e) => setCircularRef(e.target.value)}
                      placeholder="37.02.0000..."
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                    />
                  </div>
                </div>

                {/* Optional Reserved Quotas */}
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="font-semibold text-slate-700 dark:text-slate-300">
                      {isBn ? 'সংরক্ষিত কোটা আসন (ঐচ্ছিক)' : 'Reserved Quota Seats (Optional)'}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setExtraQuotas((prev) => [
                          ...prev,
                          {
                            quotaCode: `QUOTA_${prev.length + 1}`,
                            quotaLabelBn: 'কোটা আসন',
                            quotaLabelEn: 'Quota Seats',
                            totalCapacity: 5,
                            allowFallbackToGeneral: true,
                          },
                        ])
                      }
                      className="inline-flex items-center gap-1 font-semibold text-indigo-600 hover:text-indigo-700 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>{isBn ? 'কোটা যোগ করুন' : 'Add Quota'}</span>
                    </button>
                  </div>
                  {extraQuotas.length > 0 && (
                    <div className="space-y-2">
                      {extraQuotas.map((q, idx) => (
                        <div key={idx} className="grid grid-cols-12 gap-2 items-center">
                          <input
                            type="text"
                            value={q.quotaCode}
                            onChange={(e) =>
                              setExtraQuotas((prev) =>
                                prev.map((item, i) => (i === idx ? { ...item, quotaCode: e.target.value.toUpperCase() } : item))
                              )
                            }
                            placeholder="CODE"
                            className="col-span-3 px-2 py-1 rounded border border-slate-300 font-mono"
                          />
                          <input
                            type="text"
                            value={q.quotaLabelBn}
                            onChange={(e) =>
                              setExtraQuotas((prev) =>
                                prev.map((item, i) =>
                                  i === idx ? { ...item, quotaLabelBn: e.target.value, quotaLabelEn: e.target.value } : item
                                )
                              )
                            }
                            className="col-span-5 px-2 py-1 rounded border border-slate-300"
                          />
                          <input
                            type="number"
                            min={1}
                            value={q.totalCapacity}
                            onChange={(e) =>
                              setExtraQuotas((prev) =>
                                prev.map((item, i) =>
                                  i === idx ? { ...item, totalCapacity: Math.max(0, Number(e.target.value || 0)) } : item
                                )
                              )
                            }
                            className="col-span-3 px-2 py-1 rounded border border-slate-300 text-center font-semibold"
                          />
                          <div className="col-span-1 text-right">
                            <button
                              type="button"
                              onClick={() => setExtraQuotas((prev) => prev.filter((_, i) => i !== idx))}
                              className="p-1 text-slate-400 hover:text-rose-600 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Required Documents */}
                <div>
                  <span className="block font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                    {isBn ? 'প্রয়োজনীয় কাগজপত্র' : 'Required Documents'}
                  </span>
                  <div className="flex flex-wrap gap-2">
                    {ALL_DOC_TYPES.map((doc) => {
                      const active = requiredDocs.includes(doc);
                      const lbl = DOCUMENT_TYPE_LABELS[doc];
                      return (
                        <button
                          key={doc}
                          type="button"
                          onClick={() => toggleDoc(doc)}
                          className={`px-2.5 py-1 rounded-lg border font-medium cursor-pointer transition-colors ${
                            active
                              ? 'bg-indigo-50 border-indigo-300 text-indigo-800'
                              : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                          }`}
                        >
                          {isBn ? lbl.bn : lbl.en}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}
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
                  : 'Starting...'
                : isBn
                  ? 'কার্যক্রম শুরু করুন'
                  : 'Start Campaign'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
