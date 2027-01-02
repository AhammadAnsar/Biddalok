import React, { useMemo, useRef, useState } from 'react';
import {
  X,
  Upload,
  Download,
  FileSpreadsheet,
  CheckCircle2,
  AlertTriangle,
  XCircle,
} from 'lucide-react';
import * as XLSX from 'xlsx';
import {
  AdmissionApplicant,
  AdmissionCampaign,
  ApplicantImportBatchResult,
  ApplicantImportRowInput,
} from '../../types';
import {
  importAdmissionApplicantsBatch,
  validateBilingualApplicantFields,
} from '../../services/admission/admissionCoreService';
import {
  normalizeBnDigitsToAscii,
  STUDENT_FIELD_REGISTRY,
} from '../../utils/studentFieldRegistry';
import { toBengaliNumber } from '../../utils/bengaliUtils';
import { toast } from '../../utils/toast';

interface ApplicantImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  campaign: AdmissionCampaign;
  isBn: boolean;
  onImported: () => Promise<void>;
}

/**
 * Applicant-only field keys derived from STUDENT_FIELD_REGISTRY.
 * Strictly EXCLUDES studentId, class roll, campaign academic targets, and payment fields.
 */
const EXCLUDED_STUDENT_ONLY_KEYS = new Set([
  'studentId',
  'roll',
  'formNo',
  'applicationDate',
  'year',
  'session',
  'class',
  'group',
  'section',
  'admissionPayment',
  'paymentMethod',
  'transactionNo',
  'specialFacilities',
  'stipendType',
  'mobile',
]);

interface ApplicantFieldDef {
  key: string;
  labelBn: string;
  labelEn: string;
  required: boolean;
  scriptPolicy: string;
  excelTextFormat?: boolean;
  aliases: string[];
}

const APPLICANT_IMPORT_FIELDS: ApplicantFieldDef[] = [
  ...STUDENT_FIELD_REGISTRY.filter((f) => f.writable && !EXCLUDED_STUDENT_ONLY_KEYS.has(f.key)).map((f) => ({
    key: f.key === 'board' ? 'prevBoard' : f.key === 'passingYear' ? 'prevPassingYear' : f.key === 'gpa' ? 'prevGpa' : f.key === 'registrationNo' ? 'prevRegistrationNo' : f.key,
    labelBn: f.labelBn,
    labelEn: f.labelEn,
    required: f.key === 'nameBn' || f.key === 'name',
    scriptPolicy: f.scriptPolicy,
    excelTextFormat: f.excelTextFormat,
    aliases: Array.from(new Set([f.labelBn, f.labelEn, f.key, ...(f.aliases || [])])),
  })),
  {
    key: 'customApplicationNo',
    labelBn: 'ফরম / আবেদন নং (ঐচ্ছিক)',
    labelEn: 'Form / Application No (Optional)',
    required: false,
    scriptPolicy: 'free_text',
    excelTextFormat: true,
    aliases: ['ফরম নং', 'আবেদন নং', 'Form No', 'Application No', 'formNo', 'customApplicationNo'],
  },
  {
    key: 'quotaCode',
    labelBn: 'কোটা (ঐচ্ছিক, যেমন: GENERAL)',
    labelEn: 'Quota Code (Optional)',
    required: false,
    scriptPolicy: 'free_text',
    aliases: ['Quota', 'Quota Code', 'কোটা', 'quotaCode'],
  },
  {
    key: 'externalApplicantId',
    labelBn: 'বাহ্যিক আবেদন আইডি (ঐচ্ছিক)',
    labelEn: 'External Applicant ID (Optional)',
    required: false,
    scriptPolicy: 'free_text',
    excelTextFormat: true,
    aliases: ['External ID', 'User ID', 'GSA ID', 'externalApplicantId', 'বাহ্যিক আবেদন আইডি'],
  },
];

const ACADEMIC_HINT_ALIASES = {
  year: ['year', 'admissionyear', 'ভর্তিসাল', 'ভর্তিরবছর'],
  session: ['session', 'academicsession', 'সেশন', 'শিক্ষাবর্ষ', 'একাডেমিকসেশন'],
  className: ['class', 'classname', 'শ্রেণি'],
  group: ['group', 'বিভাগ', 'গ্রুপ'],
  section: ['section', 'শাখা'],
};

const normToken = (s: string) =>
  String(s || '')
    .toLowerCase()
    .trim()
    .replace(/[\s_\-()/:.,'"*]/g, '');

const saysBangla = (s: string) => /বাংলা|bangla|bengali|\(bn\)/i.test(s);
const saysEnglish = (s: string) => /ইংরেজি|english|\(en\)/i.test(s);

function autoMapApplicantHeaders(headers: string[]): Record<string, string> {
  const map: Record<string, string> = {};
  const used = new Set<string>();
  const normalized = headers.map((h) => ({ raw: h, clean: normToken(h) }));

  // Pass 1: exact normalized match
  for (const field of APPLICANT_IMPORT_FIELDS) {
    for (const alias of field.aliases) {
      const target = normToken(alias);
      if (!target) continue;
      const found = normalized.find((nh) => nh.clean === target && !used.has(nh.raw));
      if (found) {
        map[field.key] = found.raw;
        used.add(found.raw);
        break;
      }
    }
  }

  // Pass 2: script-guarded substring fallback
  for (const field of APPLICANT_IMPORT_FIELDS) {
    if (map[field.key]) continue;
    for (const alias of field.aliases) {
      const target = normToken(alias);
      if (target.length < 3) continue;
      const found = normalized.find((nh) => {
        if (used.has(nh.raw)) return false;
        if (field.scriptPolicy === 'en' && saysBangla(nh.raw)) return false;
        if (field.scriptPolicy === 'bn' && saysEnglish(nh.raw)) return false;
        return nh.clean.includes(target) || (target.includes(nh.clean) && nh.clean.length >= 4);
      });
      if (found) {
        map[field.key] = found.raw;
        used.add(found.raw);
        break;
      }
    }
  }
  return map;
}

function detectAcademicHintHeader(headers: string[], aliases: string[]): string | undefined {
  for (const h of headers) {
    const clean = normToken(h);
    if (aliases.some((a) => clean === a)) return h;
  }
  return undefined;
}

function normalizeCellString(val: unknown): string {
  if (val === null || val === undefined) return '';
  return String(val).trim();
}

export const ApplicantImportModal: React.FC<ApplicantImportModalProps> = ({
  isOpen,
  onClose,
  campaign,
  isBn,
  onImported,
}) => {
  const fileRef = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState('');
  const [headers, setHeaders] = useState<string[]>([]);
  const [rawRows, setRawRows] = useState<Record<string, unknown>[]>([]);
  const [columnMap, setColumnMap] = useState<Record<string, string>>({});
  const [rowOverrides, setRowOverrides] = useState<Record<number, Partial<AdmissionApplicant>>>({});
  const [importing, setImporting] = useState(false);
  const [batchResult, setBatchResult] = useState<ApplicantImportBatchResult | null>(null);

  const essentialFields = useMemo(
    () =>
      APPLICANT_IMPORT_FIELDS.filter((f) =>
        [
          'customApplicationNo',
          'nameBn',
          'name',
          'birthRegistrationNo',
          'dateOfBirth',
          'gender',
          'religion',
          'fatherNameBn',
          'fatherName',
          'fatherMobile',
          'motherNameBn',
          'motherName',
          'guardianMobile',
          'prevSchoolName',
          'prevTcNo',
          'quotaCode',
          'externalApplicantId',
        ].includes(f.key)
      ),
    []
  );

  const previewRows = useMemo<
    Array<{
      input: ApplicantImportRowInput;
      applicantName: string;
      errors: string[];
      academicConflict: boolean;
    }>
  >(() => {
    if (rawRows.length === 0) return [];
    const hintHeaders = {
      year: detectAcademicHintHeader(headers, ACADEMIC_HINT_ALIASES.year),
      session: detectAcademicHintHeader(headers, ACADEMIC_HINT_ALIASES.session),
      className: detectAcademicHintHeader(headers, ACADEMIC_HINT_ALIASES.className),
      group: detectAcademicHintHeader(headers, ACADEMIC_HINT_ALIASES.group),
      section: detectAcademicHintHeader(headers, ACADEMIC_HINT_ALIASES.section),
    };

    return rawRows.map((raw, idx) => {
      const rowNumber = idx + 2;
      const applicantData: Record<string, unknown> = {};
      for (const [fieldKey, headerName] of Object.entries(columnMap)) {
        if (!headerName) continue;
        if (fieldKey === 'quotaCode' || fieldKey === 'externalApplicantId' || fieldKey === 'customApplicationNo') continue;
        const val = normalizeCellString(raw[headerName]);
        if (!val) continue;
        if (fieldKey === 'birthRegistrationNo') {
          applicantData[fieldKey] = normalizeBnDigitsToAscii(val).replace(/\D/g, '');
        } else {
          applicantData[fieldKey] = val;
        }
      }

      // Apply any inline manual corrections made on invalid rows inside the modal
      const override = rowOverrides[rowNumber];
      if (override) {
        Object.assign(applicantData, override);
      }

      const customApplicationNo = columnMap.customApplicationNo
        ? normalizeCellString(raw[columnMap.customApplicationNo]) || undefined
        : undefined;
      const quotaCode = columnMap.quotaCode ? normalizeCellString(raw[columnMap.quotaCode]) || undefined : undefined;
      const externalApplicantId = columnMap.externalApplicantId
        ? normalizeCellString(raw[columnMap.externalApplicantId]) || undefined
        : undefined;

      const hints = {
        year: hintHeaders.year ? normalizeCellString(raw[hintHeaders.year]) || undefined : undefined,
        session: hintHeaders.session ? normalizeCellString(raw[hintHeaders.session]) || undefined : undefined,
        className: hintHeaders.className ? normalizeCellString(raw[hintHeaders.className]) || undefined : undefined,
        group: hintHeaders.group ? normalizeCellString(raw[hintHeaders.group]) || undefined : undefined,
        section: hintHeaders.section ? normalizeCellString(raw[hintHeaders.section]) || undefined : undefined,
      };

      const typedApplicant = applicantData as Partial<AdmissionApplicant>;
      const errors = validateBilingualApplicantFields(typedApplicant);
      const academicConflict = Boolean(
        (hints.className &&
          normToken(hints.className) !== normToken(campaign.classLabel) &&
          normToken(hints.className) !== normToken(campaign.classLabelBn || '')) ||
          (hints.year && normToken(hints.year) !== normToken(campaign.admissionYearLabel)) ||
          (hints.session && normToken(hints.session) !== normToken(campaign.sessionLabel))
      );

      return {
        input: {
          rowNumber,
          applicantData: typedApplicant,
          customApplicationNo,
          quotaCode,
          externalApplicantId,
          requestedRoute: typedApplicant.prevTcNo && campaign.allowTcException ? 'tc_transfer' : undefined,
          spreadsheetAcademicHints: hints,
        },
        applicantName: typedApplicant.nameBn || typedApplicant.name || `Row #${rowNumber}`,
        errors,
        academicConflict,
      };
    });
  }, [rawRows, headers, columnMap, rowOverrides, campaign]);

  const previewSummary = useMemo(() => {
    const valid = previewRows.filter((r) => r.errors.length === 0).length;
    const invalid = previewRows.length - valid;
    const conflicts = previewRows.filter((r) => r.academicConflict).length;
    return { valid, invalid, conflicts };
  }, [previewRows]);

  if (!isOpen) return null;

  const handleDownloadTemplate = () => {
    const templateFields = essentialFields;
    const headerRow = templateFields.map((f) => (isBn ? f.labelBn : f.labelEn));
    const ws = XLSX.utils.aoa_to_sheet([headerRow]);
    ws['!cols'] = templateFields.map((f, idx) => ({
      wch: Math.max(18, (isBn ? f.labelBn : f.labelEn).length + 4),
      ...(f.excelTextFormat || idx === 2 ? { z: '@' } : {}),
    }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, isBn ? 'আবেদনকারী_তালিকা' : 'Applicants');
    XLSX.writeFile(wb, `biddalok_applicant_template_${campaign.code}.xlsx`);
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const buf = await file.arrayBuffer();
      const wb = XLSX.read(buf, { type: 'array', raw: true });
      const ws = wb.Sheets[wb.SheetNames[0]];
      const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws, { defval: '', raw: false });
      if (rows.length === 0) {
        toast.error(isBn ? 'ফাইলে কোনো আবেদনকারীর তথ্য পাওয়া যায়নি।' : 'No applicant rows found in file.');
        return;
      }
      const detectedHeaders = Object.keys(rows[0]);
      setFileName(file.name);
      setHeaders(detectedHeaders);
      setRawRows(rows);
      setColumnMap(autoMapApplicantHeaders(detectedHeaders));
      setRowOverrides({});
      setBatchResult(null);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Failed to parse spreadsheet.');
    } finally {
      if (e.target) e.target.value = '';
    }
  };

  const patchRowField = (rowNumber: number, field: keyof AdmissionApplicant, value: string) => {
    setRowOverrides((prev) => ({
      ...prev,
      [rowNumber]: {
        ...(prev[rowNumber] || {}),
        [field]: field === 'birthRegistrationNo' ? normalizeBnDigitsToAscii(value).replace(/\D/g, '') : value,
      },
    }));
  };

  const handleImport = async () => {
    if (previewRows.length === 0) return;
    setImporting(true);
    try {
      const res = await importAdmissionApplicantsBatch({
        campaignId: campaign.id,
        rows: previewRows.map((p) => p.input),
        sourceFileName: fileName,
      });
      setBatchResult(res);
      if (res.importedCount > 0) {
        await onImported();
      }
      if (res.importedCount > 0 && res.failedCount === 0 && res.duplicateCount === 0) {
        toast.success(
          isBn
            ? `${toBengaliNumber(res.importedCount)} জন আবেদনকারী সফলভাবে সংরক্ষিত হয়েছে (কোনো শিক্ষার্থী আইডি বা চূড়ান্ত ভর্তি তৈরি হয়নি)।`
            : `${res.importedCount} applicant(s) imported cleanly (no Student ID or enrollment created).`
        );
      } else if (res.importedCount > 0) {
        toast.success(
          isBn
            ? `${toBengaliNumber(res.importedCount)} জন সংরক্ষিত, ${toBengaliNumber(res.duplicateCount)}টি ডুপ্লিকেট এবং ${toBengaliNumber(res.failedCount)}টি ত্রুটিপূর্ণ সারি বাদ পড়েছে।`
            : `${res.importedCount} imported, ${res.duplicateCount} duplicate(s), ${res.failedCount} invalid.`
        );
      } else {
        toast.error(
          isBn
            ? `কোনো নতুন আবেদনকারী যুক্ত হয়নি (${toBengaliNumber(res.duplicateCount)}টি ডুপ্লিকেট, ${toBengaliNumber(res.failedCount)}টি ত্রুটিপূর্ণ)।`
            : `No new applicants imported (${res.duplicateCount} duplicate, ${res.failedCount} invalid).`
        );
      }
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Applicant import failed.');
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4 overflow-y-auto">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="applicant-import-title"
        className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xl w-full max-w-3xl max-h-[90vh] flex flex-col overflow-hidden"
      >
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <div>
            <h2 id="applicant-import-title" className="text-base font-bold text-slate-900 dark:text-slate-100">
              {isBn ? 'আবেদনকারী ইমপোর্ট (Excel / CSV)' : 'Import Applicants (Excel / CSV)'}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {isBn ? campaign.titleBn : campaign.titleEn} &middot;{' '}
              {isBn ? campaign.classLabelBn || campaign.classLabel : campaign.classLabel} (
              {isBn ? toBengaliNumber(campaign.sessionLabel) : campaign.sessionLabel})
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

        <div className="p-6 overflow-y-auto space-y-4 text-xs">
          {/* Isolation Guarantee Banner */}
          <div className="p-3 rounded-xl bg-sky-50 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-900 text-sky-900 dark:text-sky-200">
            {isBn
              ? 'এটি কেবল ভর্তি আবেদনকারী হিসেবে সংরক্ষিত হবে — কোনো শিক্ষার্থী আইডি, শ্রেণি রোল, ভর্তি ফি বা চূড়ান্ত শিক্ষার্থী রেকর্ড তৈরি হবে না। শ্রেণি ও সেশন স্বয়ংক্রিয়ভাবে এই কার্যক্রম থেকে যুক্ত হবে।'
              : 'Records are saved strictly as Admission Applicants — no Student ID, class roll, fee, or final student record is created. Class and session bind automatically to this campaign.'}
          </div>

          {/* Step 1: Download Template & Upload File */}
          <div className="flex flex-wrap items-center justify-between gap-3 p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
            <button
              type="button"
              onClick={handleDownloadTemplate}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 bg-white dark:bg-slate-900 hover:bg-slate-50 text-slate-800 dark:text-slate-100 font-semibold cursor-pointer"
            >
              <Download className="w-4 h-4 text-indigo-600" />
              <span>{isBn ? 'আবেদনকারী এক্সেল টেমপ্লেট ডাউনলোড' : 'Download Applicant Template'}</span>
            </button>

            <div className="flex items-center gap-2">
              <input
                ref={fileRef}
                type="file"
                accept=".xlsx,.xls,.csv"
                onChange={handleFileChange}
                className="hidden"
              />
              <button
                type="button"
                disabled={importing}
                onClick={() => fileRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white font-semibold cursor-pointer disabled:opacity-50"
              >
                <Upload className="w-4 h-4" />
                <span>
                  {fileName
                    ? isBn
                      ? `অন্য ফাইল নির্বাচন (${fileName})`
                      : `Change File (${fileName})`
                    : isBn
                      ? 'এক্সেল / CSV ফাইল আপলোড করুন'
                      : 'Upload Excel / CSV'}
                </span>
              </button>
            </div>
          </div>

          {/* Step 2: Column Mapping & Preview (Before Commit) */}
          {rawRows.length > 0 && !batchResult && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-800 border border-emerald-200 font-semibold">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  {isBn
                    ? `বৈধ সারি: ${toBengaliNumber(previewSummary.valid)}`
                    : `Valid rows: ${previewSummary.valid}`}
                </span>
                {previewSummary.invalid > 0 && (
                  <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-50 text-rose-800 border border-rose-200 font-semibold">
                    <XCircle className="w-3.5 h-3.5" />
                    {isBn
                      ? `ত্রুটিপূর্ণ সারি: ${toBengaliNumber(previewSummary.invalid)} (নিচে সরাসরি সংশোধন করা যাবে)`
                      : `Invalid rows: ${previewSummary.invalid} (editable below)`}
                  </span>
                )}
                {previewSummary.conflicts > 0 && (
                  <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-50 text-amber-900 border border-amber-200 font-semibold">
                    <AlertTriangle className="w-3.5 h-3.5" />
                    {isBn
                      ? `${toBengaliNumber(previewSummary.conflicts)}টি সারিতে শ্রেণি/সেশন অমিল (কার্যক্রমের শ্রেণি/সেশন ব্যবহৃত হবে)`
                      : `${previewSummary.conflicts} row(s) have conflicting class/session (campaign values will apply)`}
                  </span>
                )}
              </div>

              {/* Compact Column Mapper for Essential Fields */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-700 p-3.5 space-y-2.5">
                <div className="font-bold text-slate-800 dark:text-slate-200">
                  {isBn ? 'কলাম ম্যাপিং যাচাই করুন (শিক্ষার্থী আইডি বা রোল প্রয়োজন নেই)' : 'Verify Column Mapping (Student ID & Roll Not Required)'}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                  {essentialFields.slice(0, 10).map((f) => (
                    <div key={f.key} className="space-y-1">
                      <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 truncate">
                        {isBn ? f.labelBn : f.labelEn}
                      </label>
                      <select
                        value={columnMap[f.key] || ''}
                        onChange={(e) => setColumnMap((prev) => ({ ...prev, [f.key]: e.target.value }))}
                        className="w-full px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs"
                      >
                        <option value="">{isBn ? '— বাদ দিন —' : '— Skip —'}</option>
                        {headers.map((h) => (
                          <option key={h} value={h}>
                            {h}
                          </option>
                        ))}
                      </select>
                    </div>
                  ))}
                </div>
              </div>

              {/* Preview Table (shows all invalid rows first + valid rows up to 12) */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-700 overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 text-slate-700 font-semibold">
                    <tr>
                      <th className="px-3 py-2">#</th>
                      <th className="px-3 py-2">{isBn ? 'আবেদনকারীর নাম' : 'Applicant Name'}</th>
                      <th className="px-3 py-2">{isBn ? 'জন্ম নিবন্ধন (BRN)' : 'BRN'}</th>
                      <th className="px-3 py-2">{isBn ? 'মোবাইল' : 'Mobile'}</th>
                      <th className="px-3 py-2">{isBn ? 'যাচাই অবস্থা' : 'Validation'}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {[
                      ...previewRows.filter((r) => r.errors.length > 0),
                      ...previewRows.filter((r) => r.errors.length === 0).slice(0, 10),
                    ].map((row) => {
                      const hasErr = row.errors.length > 0;
                      return (
                        <tr key={row.input.rowNumber} className={hasErr ? 'bg-rose-50/40 dark:bg-rose-950/10' : ''}>
                          <td className="px-3 py-2 font-mono text-slate-500 align-top">{row.input.rowNumber}</td>
                          <td className="px-3 py-2 align-top">
                            {hasErr ? (
                              <div className="space-y-1">
                                <input
                                  type="text"
                                  value={row.input.applicantData.nameBn || ''}
                                  onChange={(e) => patchRowField(row.input.rowNumber, 'nameBn', e.target.value)}
                                  placeholder={isBn ? 'বাংলা নাম' : 'Bangla Name'}
                                  className="w-full px-2 py-1 rounded border border-rose-300 bg-white text-xs"
                                />
                                <input
                                  type="text"
                                  value={row.input.applicantData.name || ''}
                                  onChange={(e) => patchRowField(row.input.rowNumber, 'name', e.target.value)}
                                  placeholder={isBn ? 'English Name' : 'English Name'}
                                  className="w-full px-2 py-1 rounded border border-slate-300 bg-white text-xs"
                                />
                              </div>
                            ) : (
                              <span className="font-semibold text-slate-800 dark:text-slate-100">
                                {row.applicantName}
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2 font-mono text-slate-600 align-top">
                            {hasErr ? (
                              <input
                                type="text"
                                value={row.input.applicantData.birthRegistrationNo || ''}
                                onChange={(e) =>
                                  patchRowField(row.input.rowNumber, 'birthRegistrationNo', e.target.value)
                                }
                                placeholder="17-digit BRN"
                                className="w-36 px-2 py-1 rounded border border-slate-300 bg-white font-mono text-xs"
                              />
                            ) : (
                              row.input.applicantData.birthRegistrationNo || '-'
                            )}
                          </td>
                          <td className="px-3 py-2 font-mono text-slate-600 align-top">
                            {hasErr ? (
                              <input
                                type="text"
                                value={
                                  row.input.applicantData.fatherMobile ||
                                  row.input.applicantData.guardianMobile ||
                                  ''
                                }
                                onChange={(e) => patchRowField(row.input.rowNumber, 'fatherMobile', e.target.value)}
                                placeholder="01XXXXXXXXX"
                                className="w-28 px-2 py-1 rounded border border-slate-300 bg-white font-mono text-xs"
                              />
                            ) : (
                              row.input.applicantData.fatherMobile || row.input.applicantData.guardianMobile || '-'
                            )}
                          </td>
                          <td className="px-3 py-2 align-top">
                            {hasErr ? (
                              <div className="text-rose-700 font-medium space-y-0.5">
                                {row.errors.map((e, i) => (
                                  <div key={i}>{e}</div>
                                ))}
                              </div>
                            ) : row.academicConflict ? (
                              <span className="text-amber-700 font-medium">
                                {isBn ? 'সতর্কতা: কার্যক্রমের শ্রেণি/সেশন বসবে' : 'Warn: bound to campaign class/session'}
                              </span>
                            ) : (
                              <span className="text-emerald-700 font-semibold">{isBn ? 'প্রস্তুত' : 'Ready'}</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                {previewRows.filter((r) => r.errors.length === 0).length > 10 && (
                  <div className="px-3 py-2 bg-slate-50 text-[11px] text-slate-500 border-t border-slate-100">
                    {isBn
                      ? `আরও ${toBengaliNumber(previewRows.filter((r) => r.errors.length === 0).length - 10)}টি বৈধ সারি রয়েছে (মোট ${toBengaliNumber(previewRows.length)}টি)।`
                      : `Plus ${previewRows.filter((r) => r.errors.length === 0).length - 10} more valid row(s) (${previewRows.length} total).`}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Step 3: Post-Import Result Summary */}
          {batchResult && (
            <div className="space-y-3">
              <div className="grid grid-cols-3 gap-2.5 text-center">
                <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200">
                  <div className="text-xl font-bold text-emerald-800 tabular-nums">
                    {isBn ? toBengaliNumber(batchResult.importedCount) : batchResult.importedCount}
                  </div>
                  <div className="text-[11px] font-semibold text-emerald-700">
                    {isBn ? 'সফলভাবে সংরক্ষিত' : 'Imported Applicants'}
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-amber-50 border border-amber-200">
                  <div className="text-xl font-bold text-amber-800 tabular-nums">
                    {isBn ? toBengaliNumber(batchResult.duplicateCount) : batchResult.duplicateCount}
                  </div>
                  <div className="text-[11px] font-semibold text-amber-700">
                    {isBn ? 'ডুপ্লিকেট (বাদ পড়েছে)' : 'Duplicates Skipped'}
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-rose-50 border border-rose-200">
                  <div className="text-xl font-bold text-rose-800 tabular-nums">
                    {isBn ? toBengaliNumber(batchResult.failedCount) : batchResult.failedCount}
                  </div>
                  <div className="text-[11px] font-semibold text-rose-700">
                    {isBn ? 'ত্রুটিপূর্ণ সারি' : 'Invalid / Failed'}
                  </div>
                </div>
              </div>

              {batchResult.results.some((r) => r.status !== 'imported') && (
                <div className="max-h-48 overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-xl">
                  {batchResult.results
                    .filter((r) => r.status !== 'imported')
                    .slice(0, 30)
                    .map((r) => (
                      <div key={r.rowNumber} className="px-3 py-2 flex items-start justify-between gap-3">
                        <div>
                          <span className="font-mono font-bold text-slate-700">Row #{r.rowNumber}</span>{' '}
                          <span className="font-semibold text-slate-900">{r.applicantName}</span>
                          <div className="text-[11px] text-rose-700 mt-0.5">{r.reason}</div>
                        </div>
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-semibold shrink-0 ${
                            r.status === 'duplicate'
                              ? 'bg-amber-50 text-amber-800 border border-amber-200'
                              : 'bg-rose-50 text-rose-800 border border-rose-200'
                          }`}
                        >
                          {r.status === 'duplicate' ? (isBn ? 'ডুপ্লিকেট' : 'Duplicate') : isBn ? 'ত্রুটি' : 'Invalid'}
                        </span>
                      </div>
                    ))}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="px-6 py-3.5 border-t border-slate-200 dark:border-slate-800 flex items-center justify-end gap-2">
          {!batchResult ? (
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
                disabled={importing || previewSummary.valid === 0}
                onClick={handleImport}
                className="inline-flex items-center gap-1.5 px-5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold disabled:opacity-50 cursor-pointer"
              >
                <FileSpreadsheet className="w-4 h-4" />
                <span>
                  {importing
                    ? isBn
                      ? 'আবেদনকারী সংরক্ষণ হচ্ছে...'
                      : 'Importing Applicants...'
                    : isBn
                      ? `আবেদনকারী ইমপোর্ট করুন (${toBengaliNumber(previewSummary.valid)})`
                      : `Import Applicants (${previewSummary.valid})`}
                </span>
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={onClose}
              className="px-5 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer"
            >
              {isBn ? 'আবেদন তালিকায় ফিরুন' : 'Return to Applicant List'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
