import React from 'react';
import { Institution } from '../../../types';
import { getMfsProviderLabelBn } from '../hsp/hspFormDefinition';
import { HspStipendApplication } from '../hsp/hspTypes';
import {
  maskSensitiveIdentifier,
  toBengaliDigitsPreserveLeadingZeros,
} from '../hsp/hspValidation';
import { ScholarshipLogoRenderer } from './ScholarshipLogoRenderer';

interface HspStipendRegisterDocumentProps {
  applications: HspStipendApplication[];
  institution: Institution;
  sessionFilter?: string;
  showUnmaskedNumbers?: boolean;
}

export const HspStipendRegisterDocument: React.FC<HspStipendRegisterDocumentProps> = ({
  applications,
  institution,
  sessionFilter,
  showUnmaskedNumbers = false,
}) => {
  const displaySession = sessionFilter || applications[0]?.admissionSession || '';

  const formatNum = (val?: string) => {
    if (!val) return '—';
    return showUnmaskedNumbers
      ? toBengaliDigitsPreserveLeadingZeros(val)
      : toBengaliDigitsPreserveLeadingZeros(maskSensitiveIdentifier(val));
  };

  return (
    <div
      id="hsp-stipend-master-register-document"
      className="bg-white text-black box-border select-none p-6 mx-auto"
      style={{
        width: '1123px',
        minHeight: '794px',
        backgroundColor: '#ffffff',
        color: '#000000',
        fontFamily: "'Noto Serif Bengali', 'Kalpurush', 'SolaimanLipi', 'Noto Sans Bengali', sans-serif",
      }}
    >
      {/* Header with Centralized Authority Logos */}
      <div className="flex items-center justify-between gap-4 border-b-2 border-black pb-2 mb-3">
        <div className="w-16 flex justify-start shrink-0">
          <ScholarshipLogoRenderer type="govt" height={52} />
        </div>
        <div className="flex-1 text-center">
          <div className="text-sm font-bold">গণপ্রজাতন্ত্রী বাংলাদেশ সরকার</div>
          <div className="text-sm font-bold">প্রধানমন্ত্রীর শিক্ষা সহায়তা ট্রাস্ট — সমন্বিত উপবৃত্তি কর্মসূচি (HSP)</div>
          <div className="text-xs font-semibold">
            উপবৃত্তির আবেদনকারীদের প্রাতিষ্ঠানিক তালিকা
            {displaySession ? ` (ভর্তির সেশন: ${toBengaliDigitsPreserveLeadingZeros(displaySession)})` : ''}
          </div>
          <div className="text-[11px] font-bold mt-1">
            প্রতিষ্ঠান: {institution.nameBn || institution.name} | EIIN:{' '}
            {toBengaliDigitsPreserveLeadingZeros(institution.eiin || '—')} | মোট আবেদন:{' '}
            {toBengaliDigitsPreserveLeadingZeros(applications.length)} জন
          </div>
        </div>
        <div className="w-16 flex justify-end shrink-0">
          <ScholarshipLogoRenderer type="pm_trust" height={52} />
        </div>
      </div>

      {/* Register Table */}
      <table className="w-full text-[10.5px] border-collapse border border-black text-center">
        <thead>
          <tr className="bg-slate-100 font-bold">
            <th className="border border-black p-1.5 w-8">ক্রঃ</th>
            <th className="border border-black p-1.5 text-left">শিক্ষার্থীর নাম</th>
            <th className="border border-black p-1.5 w-24">শ্রেণি ও রোল</th>
            <th className="border border-black p-1.5 w-36">জন্মসনদ (১৭ অঙ্ক)</th>
            <th className="border border-black p-1.5 text-left">নির্বাচিত অভিভাবক ও NID</th>
            <th className="border border-black p-1.5 w-28">সেবার ধরন</th>
            <th className="border border-black p-1.5 w-36">হিসাব নম্বর</th>
            <th className="border border-black p-1.5 w-24">আবেদন অবস্থা</th>
            <th className="border border-black p-1.5 w-28">কমিটির সিদ্ধান্ত</th>
          </tr>
        </thead>
        <tbody>
          {applications.map((app, idx) => {
            const sInfo = app.finalizedSnapshot?.studentInfo || app.studentInfo;
            const gSel = app.finalizedSnapshot?.guardianSelection || app.guardianSelection;
            const guardian = app.finalizedSnapshot?.selectedGuardian || app.selectedGuardian;
            const pay = app.finalizedSnapshot?.payment || app.payment;

            const serviceLabel =
              pay.serviceType === 'mobile_banking'
                ? `মোবাইল ব্যাংকিং (${getMfsProviderLabelBn(pay.mfsProvider)})`
                : pay.serviceType === 'agent_banking'
                ? 'এজেন্ট ব্যাংকিং'
                : pay.serviceType === 'school_banking'
                ? 'স্কুল ব্যাংকিং'
                : pay.serviceType === 'general_banking'
                ? 'জেনারেল ব্যাংকিং'
                : 'নির্ধারিত নয়';

            const activeAccount =
              pay.serviceType === 'mobile_banking'
                ? pay.mfsAccountNumber
                : pay.serviceType === 'agent_banking'
                ? pay.agentAccountNumber
                : pay.accountNumber;

            const decisionLabel =
              app.committeeReview.decision === 'recommended'
                ? 'সুপারিশযোগ্য'
                : app.committeeReview.decision === 'not_recommended'
                ? 'সুপারিশের অযোগ্য'
                : 'অমীমাংসিত';

            return (
              <tr key={app.id}>
                <td className="border border-black p-1">{toBengaliDigitsPreserveLeadingZeros(idx + 1)}</td>
                <td className="border border-black p-1 text-left">
                  <div className="font-bold">{sInfo.nameBn || '—'}</div>
                  <div className="text-[9.5px] uppercase">{sInfo.nameEn || ''}</div>
                </td>
                <td className="border border-black p-1">
                  <div>{sInfo.currentClassNameBn || '—'}</div>
                  <div className="text-[9.5px]">রোল: {toBengaliDigitsPreserveLeadingZeros(sInfo.currentRoll || '—')}</div>
                </td>
                <td className="border border-black p-1 font-mono">{formatNum(sInfo.birthRegistrationNo)}</td>
                <td className="border border-black p-1 text-left">
                  <div className="font-semibold">
                    {guardian.nameBn || '—'}{' '}
                    {gSel ? `(${gSel === 'father' ? 'পিতা' : gSel === 'mother' ? 'মাতা' : 'অন্যান্য'})` : ''}
                  </div>
                  <div className="text-[9.5px] font-mono">NID: {formatNum(guardian.nid)}</div>
                </td>
                <td className="border border-black p-1">{serviceLabel}</td>
                <td className="border border-black p-1 font-mono font-bold">{formatNum(activeAccount)}</td>
                <td className="border border-black p-1">
                  {app.workflowStatus === 'finalized' ? 'চূড়ান্ত' : 'খসড়া'}
                </td>
                <td className="border border-black p-1 font-bold">{decisionLabel}</td>
              </tr>
            );
          })}
          {applications.length === 0 && (
            <tr>
              <td colSpan={9} className="border border-black p-6 text-slate-500">
                কোনো উপবৃত্তির আবেদন পাওয়া যায়নি।
              </td>
            </tr>
          )}
        </tbody>
      </table>

      {/* Committee Signature Footer */}
      <div className="grid grid-cols-3 gap-6 text-center text-xs mt-14 pt-2">
        <div>
          <div className="w-44 border-t border-black mx-auto pt-1 font-bold">সভাপতি (শিক্ষা প্রতিষ্ঠান প্রধান)</div>
          <div className="text-[10px]">আবেদনপত্র যাচাই বাছাই কমিটি</div>
        </div>
        <div>
          <div className="w-44 border-t border-black mx-auto pt-1 font-bold">সদস্য (অভিভাবক/শিক্ষক প্রতিনিধি)</div>
          <div className="text-[10px]">আবেদনপত্র যাচাই বাছাই কমিটি</div>
        </div>
        <div>
          <div className="w-44 border-t border-black mx-auto pt-1 font-bold">সদস্য সচিব (শ্রেণি শিক্ষক)</div>
          <div className="text-[10px]">আবেদনপত্র যাচাই বাছাই কমিটি</div>
        </div>
      </div>
    </div>
  );
};
