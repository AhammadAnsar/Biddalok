import React, { useRef, useState } from 'react';
import { Upload, CheckCircle2, AlertTriangle, FileSpreadsheet } from 'lucide-react';
import * as XLSX from 'xlsx';
import { AdmissionCampaign } from '../../types';
import {
  commitOfficialSelectionImport,
  OfficialImportPreviewResult,
  OfficialImportRawRow,
  previewOfficialSelectionImport,
} from '../../services/admission/admissionSelectionService';
import { toBengaliNumber } from '../../utils/bengaliUtils';
import { toast } from '../../utils/toast';

interface OfficialSelectionImportPanelProps {
  campaign: AdmissionCampaign;
  canImport: boolean;
  isBn: boolean;
  onImported: () => Promise<void>;
}

export const OfficialSelectionImportPanel: React.FC<OfficialSelectionImportPanelProps> = ({
  campaign,
  canImport,
  isBn,
  onImported,
}) => {
  const fileRef = useRef<HTMLInputElement>(null);
  const [sourceAuthority, setSourceAuthority] = useState(
    campaign.authorityName || (isBn ? 'সরকারি ভর্তি পোর্টাল (GSA / XI)' : 'Official Central Selection Portal')
  );
  const [sourceRound, setSourceRound] = useState('Round 1');
  const [sourceFileName, setSourceFileName] = useState('');
  const [parsedRows, setParsedRows] = useState<OfficialImportRawRow[]>([]);
  const [preview, setPreview] = useState<OfficialImportPreviewResult | null>(null);
  const [busy, setBusy] = useState(false);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBusy(true);
    try {
      const buf = await file.arrayBuffer();
      const wb = XLSX.read(buf, { type: 'array' });
      const ws = wb.Sheets[wb.SheetNames[0]];
      const rawJson = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws);

      const getVal = (row: Record<string, unknown>, keys: string[]): string => {
        const rowKeys = Object.keys(row);
        for (const k of keys) {
          const norm = k.toLowerCase().replace(/\s+/g, '');
          const match = rowKeys.find((rk) => rk.toLowerCase().replace(/\s+/g, '') === norm);
          if (match && row[match] !== undefined && row[match] !== null) {
            return String(row[match]).trim();
          }
        }
        return '';
      };

      const rows: OfficialImportRawRow[] = rawJson.map((r, idx) => ({
        externalApplicantId: getVal(r, ['UserID', 'User ID', 'ExternalID', 'ApplicantID', 'GSA_ID']),
        applicationNo: getVal(r, ['ApplicationNo', 'Application No', 'FormNo', 'আবেদন নম্বর']),
        birthRegistrationNo: getVal(r, ['BRN', 'BirthRegistrationNo', 'Birth Registration No', 'জন্ম নিবন্ধন নম্বর']),
        candidateName: getVal(r, ['Name', 'CandidateName', 'StudentName', 'নাম']),
        status: getVal(r, ['Status', 'Result', 'Outcome', 'অবস্থা', 'ফলাফল']) || 'selected',
        rank: Number(getVal(r, ['Rank', 'Merit', 'SL', 'ক্রম'])) || idx + 1,
        quotaCode: getVal(r, ['Quota', 'QuotaCode', 'কোটা']) || undefined,
        rawRow: r,
      }));

      setSourceFileName(file.name);
      setParsedRows(rows);

      const prev = await previewOfficialSelectionImport(campaign.id, rows, {
        sourceAuthority,
        sourceRound,
        sourceFileName: file.name,
      });
      setPreview(prev);
    } catch (err: any) {
      toast.error(err?.message || 'Failed to parse official selection file.');
    } finally {
      setBusy(false);
      if (e.target) e.target.value = '';
    }
  };

  const handleCommitImport = async () => {
    if (parsedRows.length === 0) return;
    setBusy(true);
    try {
      const res = await commitOfficialSelectionImport(campaign.id, parsedRows, {
        sourceAuthority,
        sourceRound,
        sourceFileName,
      });
      toast.success(
        res.replayed
          ? isBn
            ? `এই ফাইলটি ইতিমধ্যে আমদানি করা আছে (${res.data.runNo}) — ডুপ্লিকেট তৈরি হয়নি।`
            : `Already imported (${res.data.runNo}) — idempotent replay returned.`
          : isBn
            ? `সরকারি ফলাফল (${res.data.runNo}) সফলভাবে আমদানি হয়েছে।`
            : `Official selection (${res.data.runNo}) imported successfully.`
      );
      setParsedRows([]);
      setPreview(null);
      await onImported();
    } catch (err: any) {
      toast.error(err?.message || 'Official import failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-5 space-y-4">
      <div>
        <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
          {isBn ? 'সরকারি / কেন্দ্রীয় নির্বাচন ফলাফল আমদানি' : 'Official / Central Selection Result Import'}
        </h3>
        <p className="text-xs text-slate-500 mt-0.5">
          {isBn
            ? 'সরকারি বা বোর্ডের প্রকাশিত Excel/CSV ফলাফল নির্ভুল আইডি/জন্ম নিবন্ধন মিলিয়ে আমদানি করুন। অস্পষ্ট সারিগুলো স্বয়ংক্রিয়ভাবে কোয়ারেন্টাইনে থাকবে; কোনো পুনঃর‍্যাংকিং করা হবে না।'
            : 'Import official Excel/CSV selection lists matched strictly by verified IDs or BRN. Ambiguous rows are quarantined; official order is never reranked.'}
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
        <div>
          <label className="block font-semibold text-slate-700 mb-1">
            {isBn ? 'কর্তৃপক্ষ / পোর্টাল' : 'Issuing Authority / Portal'}
          </label>
          <input
            type="text"
            value={sourceAuthority}
            onChange={(e) => setSourceAuthority(e.target.value)}
            className="w-full px-3 py-2 rounded-lg border border-slate-300"
          />
        </div>
        <div>
          <label className="block font-semibold text-slate-700 mb-1">
            {isBn ? 'রাউন্ড / মেধাতালিকা পর্যায়' : 'Selection Round'}
          </label>
          <input
            type="text"
            value={sourceRound}
            onChange={(e) => setSourceRound(e.target.value)}
            className="w-full px-3 py-2 rounded-lg border border-slate-300"
          />
        </div>
        <div className="flex items-end">
          <input
            ref={fileRef}
            type="file"
            accept=".xlsx,.xls,.csv"
            onChange={handleFileChange}
            className="hidden"
          />
          <button
            type="button"
            disabled={!canImport || busy}
            onClick={() => fileRef.current?.click()}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white font-semibold cursor-pointer disabled:opacity-50"
          >
            <Upload className="w-4 h-4" />
            <span>{isBn ? 'সরকারি ফলাফল ফাইল নির্বাচন করুন' : 'Select Official Excel / CSV'}</span>
          </button>
        </div>
      </div>

      {preview && (
        <div className="space-y-3 pt-2 border-t border-slate-200 dark:border-slate-800">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3 text-xs">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-800 border border-emerald-200 font-semibold">
                <CheckCircle2 className="w-3.5 h-3.5" />
                {isBn
                  ? `নির্ভুল মিল: ${toBengaliNumber(preview.matchedEntries.length)}টি`
                  : `Exact Matches: ${preview.matchedEntries.length}`}
              </span>
              {preview.quarantinedRows.length > 0 && (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-amber-50 text-amber-800 border border-amber-200 font-semibold">
                  <AlertTriangle className="w-3.5 h-3.5" />
                  {isBn
                    ? `কোয়ারেন্টাইন / পর্যালোচনা: ${toBengaliNumber(preview.quarantinedRows.length)}টি`
                    : `Quarantined for Review: ${preview.quarantinedRows.length}`}
                </span>
              )}
              <span className="font-mono text-slate-500">
                SHA-256: {preview.sourceChecksum.slice(0, 14)}
              </span>
            </div>

            <button
              type="button"
              disabled={busy || preview.matchedEntries.length === 0}
              onClick={handleCommitImport}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              <span>{isBn ? 'যাচাইকৃত ফলাফল সংরক্ষণ করুন' : 'Commit Verified Import'}</span>
            </button>
          </div>

          {preview.quarantinedRows.length > 0 && (
            <div className="rounded-lg border border-amber-200 bg-amber-50/60 p-3 text-xs space-y-1">
              <div className="font-bold text-amber-900">
                {isBn ? 'অস্পষ্ট / অমিল সারি (কোয়ারেন্টাইন):' : 'Quarantined Unmatched / Ambiguous Rows:'}
              </div>
              {preview.quarantinedRows.slice(0, 8).map((q) => (
                <div key={q.rowNumber} className="text-amber-800">
                  Row #{q.rowNumber} ({q.externalApplicantId || q.applicationNo || q.candidateName || '-'}): {q.reason}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
