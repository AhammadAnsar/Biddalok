import React from 'react';
import { Institution, Student } from '../../../types';
import {
  getHspFormDefinition,
  getMfsProviderLabelBn,
  getOptionLabelBn,
  getOtherGuardianRelationLabelBn,
  HspQuestionDefinition,
} from '../hsp/hspFormDefinition';
import { HspStipendApplication } from '../hsp/hspTypes';
import { toBengaliDigitsPreserveLeadingZeros } from '../hsp/hspValidation';
import { ScholarshipLogoRenderer } from './ScholarshipLogoRenderer';

export interface HspStipendFormDocumentProps {
  application: HspStipendApplication;
  student?: Student;
  institution?: Institution;
}

const TickBox: React.FC<{ checked: boolean; testId?: string }> = ({ checked, testId }) => (
  <span
    data-testid={testId}
    data-checked={checked ? 'true' : 'false'}
    className="inline-flex items-center justify-center w-4 h-4 border-[1.5px] border-black text-[12px] font-black leading-none align-middle mx-1 bg-white"
  >
    {checked ? '✓' : ''}
  </span>
);

const PageFooter: React.FC<{ pageBn: string; showSignatures?: boolean }> = ({
  pageBn,
  showSignatures = true,
}) => (
  <div className="mt-auto pt-4">
    {showSignatures && (
      <div className="flex items-end justify-between text-[11px] font-bold pt-6 mb-1">
        <div className="text-left">
          <div className="w-40 border-t border-black pt-1">অভিভাবকের স্বাক্ষর/টিপসই</div>
        </div>
        <div className="text-right">
          <div className="w-44 border-t border-black pt-1 text-center">আবেদনকারী শিক্ষার্থীর স্বাক্ষর</div>
        </div>
      </div>
    )}
    <div className="text-center text-[11px] font-bold pt-1">পৃষ্ঠা {pageBn} (৫)</div>
  </div>
);

const QuestionRow: React.FC<{
  question: HspQuestionDefinition;
  familyAnswers: Record<string, any>;
}> = ({ question, familyAnswers }) => {
  const rawVal = familyAnswers[question.key];
  const answerLabel = getOptionLabelBn(question, rawVal);

  // Q17 out-of-range actual member count display
  const actualMembers =
    question.number === 17 ? familyAnswers.q17_actualFamilyMembers : undefined;
  const isOutOfRangeQ17 =
    question.number === 17 &&
    typeof actualMembers === 'number' &&
    ![3, 4, 5, 6].includes(actualMembers);

  // Q19 ethnic minority name
  const ethnicName =
    question.number === 19 && rawVal === 'yes'
      ? String(familyAnswers.q19_ethnicGroupName || '').trim()
      : '';

  const optionsText = question.options.map((o) => o.labelBn).join('/ ');

  return (
    <div
      data-question-no={question.number}
      className="flex items-start gap-1.5 py-[2.5px] text-[10.5px] leading-[1.38] break-words"
    >
      <span className="font-bold shrink-0 w-6">{question.numberBn}।</span>
      <div className="flex-1 min-w-0">
        <span className="font-medium text-black">{question.questionBn} </span>
        <span className="text-slate-700">({optionsText})</span>
        {question.helperNoteBn && (
          <span className="text-[9.5px] text-slate-600"> {question.helperNoteBn}</span>
        )}
        {/* Rendered Answer clearly visible right beside the question without clipping */}
        {answerLabel ? (
          <span
            data-testid={`pdf-q${question.number}-answer`}
            className="inline-block ml-1.5 px-1.5 py-[0.5px] border border-black bg-slate-100 font-bold text-black text-[10px] rounded-[2px] break-words"
          >
            উত্তর: {answerLabel}
            {ethnicName ? ` (${ethnicName})` : ''}
          </span>
        ) : isOutOfRangeQ17 ? (
          <span
            data-testid={`pdf-q${question.number}-answer`}
            className="inline-block ml-1.5 px-1.5 py-[0.5px] border border-black bg-amber-50 font-bold text-black text-[10px] rounded-[2px]"
          >
            প্রকৃত সংখ্যা: {toBengaliDigitsPreserveLeadingZeros(actualMembers)} জন (বিকল্পের বাইরে)
          </span>
        ) : null}
      </div>
    </div>
  );
};

/**
 * Official 5-Page PMEAT HSP Stipend Application Form Renderer.
 * Matches HSP Pmeat.pdf (Pages 1–5) layout, Bengali headings, boxes, ticks,
 * inactive-channel blank tables, blank pre-decision committee boxes, and full Page 5 rules.
 * Fitted cleanly for A4 printing (794px x 1123px per page) with locally embedded Bengali fonts.
 */
export const HspStipendFormDocument: React.FC<HspStipendFormDocumentProps> = ({
  application,
  student,
}) => {
  // Immutable snapshot precedence for finalized historical records
  const snap = application.finalizedSnapshot;
  const templateVersion = snap?.templateVersion || application.templateVersion;
  const def = getHspFormDefinition(templateVersion);

  const sInfo = snap?.studentInfo || application.studentInfo;
  const father = snap?.father || application.father;
  const mother = snap?.mother || application.mother;
  const gSel = snap?.guardianSelection ?? application.guardianSelection;
  const otherRel = snap?.otherGuardianRelation ?? application.otherGuardianRelation;
  const guardian = snap?.selectedGuardian || application.selectedGuardian;
  const pay = snap?.payment || application.payment;
  const permAddr = snap?.permanentAddress || application.permanentAddress;
  const presAddr =
    (snap ? snap.presentAddressSameAsPermanent : application.presentAddressSameAsPermanent)
      ? permAddr
      : snap?.presentAddress || application.presentAddress;
  const instInfo = snap?.institutionInfo || application.institutionInfo;
  const answers = snap?.familyAnswers || application.familyAnswers;
  const committee = application.committeeReview;

  const photoSrc = sInfo.photoRef || student?.photo || student?.photoUrl;

  // Payment channel active flags (inactive boxes MUST stay completely blank!)
  const isOnlineBank =
    pay.serviceType === 'general_banking' || pay.serviceType === 'school_banking';
  const isAgentBank = pay.serviceType === 'agent_banking';
  const isMobileBank = pay.serviceType === 'mobile_banking';

  // Page 2 owner ticks: handle Student + Agent Banking policy cleanly so no wrong tick is ever placed
  const tickFatherOwner = pay.accountOwner === 'father';
  const tickMotherOwner = pay.accountOwner === 'mother';
  const tickStudentSchoolOwner =
    pay.accountOwner === 'student' &&
    (pay.serviceType === 'school_banking' ||
      (pay.serviceType === 'agent_banking' &&
        pay.studentAgentOwnerTickPolicy === 'tick_student_box'));

  const page3Questions = def.questions.filter((q) => q.page === 3);
  const page4Questions = def.questions.filter((q) => q.page === 4);

  const pageStyle: React.CSSProperties = {
    width: '794px',
    minHeight: '1123px',
    padding: '34px 40px 28px 40px',
    boxSizing: 'border-box',
    backgroundColor: '#ffffff',
    color: '#000000',
    fontFamily: "'Noto Serif Bengali', 'Kalpurush', 'SolaimanLipi', 'Noto Sans Bengali', sans-serif",
    pageBreakAfter: 'always',
    breakAfter: 'page',
  };

  return (
    <div
      id={`hsp-stipend-5page-doc-${application.id}`}
      data-template-version={templateVersion}
      className="flex flex-col gap-6 print:gap-0 bg-slate-200/70 print:bg-white items-center"
    >
      {/* ===================== PAGE 1 (5) ===================== */}
      <section
        data-hsp-page="1"
        className="hsp-form-page bg-white text-black shadow-md print:shadow-none flex flex-col"
        style={pageStyle}
      >
        {/* Top Header */}
        <div className="flex items-start justify-between gap-2 mb-2">
          <div className="w-20 flex justify-start pt-1">
            <ScholarshipLogoRenderer type="govt" height={54} />
          </div>
          <div className="flex-1 text-center leading-snug">
            <div className="text-[13px] font-bold">{def.header.govtTitleBn}</div>
            <div className="text-[13.5px] font-bold">{def.header.trustTitleBn}</div>
            <div className="text-[12px] font-semibold">{def.header.programTitleBn}</div>
            <div className="text-[11px]">{def.header.addressBn}</div>
          </div>
          <div className="w-20 flex justify-end pt-1">
            <ScholarshipLogoRenderer type="pm_trust" height={54} />
          </div>
        </div>

        {/* Form Title + Photo Box Row */}
        <div className="flex items-start justify-between mt-1 mb-2">
          <div className="flex-1 pt-2">
            <div className="text-center text-[15px] font-black underline underline-offset-4 mb-3">
              {def.header.formTitleBn}
            </div>
            <div className="text-[11.5px] font-semibold flex items-center gap-2">
              <span>ভর্তির শিক্ষাবর্ষ/সেশন:</span>
              <span className="border-b border-black min-w-[140px] px-2 font-bold">
                {toBengaliDigitsPreserveLeadingZeros(sInfo.admissionSession) || '\u00A0'}
              </span>
            </div>
            <div className="text-center text-[12.5px] font-bold underline underline-offset-2 mt-3">
              শিক্ষার্থীর ব্যক্তিগত তথ্য
            </div>
          </div>

          <div className="w-[106px] h-[126px] border border-black flex items-center justify-center text-center text-[10px] text-slate-500 p-1 shrink-0 overflow-hidden bg-white ml-3">
            {photoSrc ? (
              <img
                src={photoSrc}
                alt="আবেদনকারী শিক্ষার্থীর ছবি"
                className="w-full h-full object-cover"
              />
            ) : (
              <span>আবেদনকারী শিক্ষার্থীর ছবি</span>
            )}
          </div>
        </div>

        {/* Personal Info Grid */}
        <div className="space-y-1.5 text-[11px]">
          <div className="flex items-center gap-2">
            <span className="w-44 shrink-0 font-semibold">শিক্ষার্থীর বোর্ড রেজিস্ট্রেশন নম্বর:</span>
            <div className="flex-1 border border-black px-2 py-1 min-h-[26px] font-mono font-bold tracking-wider">
              {toBengaliDigitsPreserveLeadingZeros(sInfo.boardRegistrationNo)}
            </div>
          </div>

          <div className="flex items-center gap-2">
            <span className="w-44 shrink-0 font-semibold">শিক্ষার্থীর বর্তমান শ্রেণি:</span>
            <div className="w-48 border border-black px-2 py-1 min-h-[26px] font-bold">
              {sInfo.currentClassNameBn}
            </div>
          </div>

          <div className="grid grid-cols-12 gap-2 items-center">
            <div className="col-span-2 font-semibold leading-tight">শিক্ষার্থীর জন্ম সনদ নম্বর:</div>
            <div className="col-span-6 border border-black px-2 py-1 min-h-[28px] font-mono font-bold tracking-wider">
              {toBengaliDigitsPreserveLeadingZeros(sInfo.birthRegistrationNo)}
            </div>
            <div className="col-span-2 font-semibold leading-tight text-right pr-1">শিক্ষার্থীর জন্ম তারিখ:</div>
            <div className="col-span-2 border border-black px-2 py-1 min-h-[28px] text-center font-semibold">
              {toBengaliDigitsPreserveLeadingZeros(sInfo.dateOfBirth)}
            </div>
          </div>

          <div className="grid grid-cols-12 gap-2 items-center">
            <div className="col-span-2 font-semibold leading-tight">শিক্ষার্থীর নাম (বাংলা):</div>
            <div className="col-span-4 border border-black px-2 py-1 min-h-[28px] font-bold break-words">
              {sInfo.nameBn}
            </div>
            <div className="col-span-2 font-semibold leading-tight text-right pr-1">শিক্ষার্থীর নাম (ইংরেজি):</div>
            <div className="col-span-4 border border-black px-2 py-1 min-h-[28px] font-semibold uppercase break-words">
              {sInfo.nameEn}
            </div>
          </div>

          {/* Gender */}
          <div className="pt-1 pb-0.5">
            <div className="font-semibold mb-1">শিক্ষার্থীর জেন্ডার (টিক চিহ্ন দিন):</div>
            <div className="flex flex-wrap items-center gap-4 pl-2">
              <span className="font-bold">
                ছেলে <TickBox checked={sInfo.gender === 'Male'} testId="pdf-gender-male" />
              </span>
              <span className="font-bold">
                মেয়ে <TickBox checked={sInfo.gender === 'Female'} testId="pdf-gender-female" />
              </span>
              <span className="font-bold">
                তৃতীয় লিঙ্গ <TickBox checked={sInfo.gender === 'Other'} testId="pdf-gender-other" />
                <span className="font-normal text-[10px]"> (তৃতীয় লিঙ্গ হলে প্রমাণপত্র সংযুক্ত করতে হবে)</span>
              </span>
            </div>
          </div>

          <div className="grid grid-cols-12 gap-2 items-center">
            <div className="col-span-2 font-semibold">শিক্ষার্থীর জন্মস্থান:</div>
            <div className="col-span-4 border border-black px-2 py-1 min-h-[26px] break-words">
              {sInfo.birthPlace}
            </div>
            <div className="col-span-2 font-semibold text-right pr-1">শিক্ষার্থীর জাতীয়তা:</div>
            <div className="col-span-4 border border-black px-2 py-1 min-h-[26px] font-bold">
              {def.printedDefaults.nationalityBn}
            </div>
          </div>

          <div className="grid grid-cols-12 gap-2 items-center">
            <div className="col-span-2 font-semibold">শিক্ষার্থীর ধর্ম:</div>
            <div className="col-span-4 border border-black px-2 py-1 min-h-[26px]">
              {sInfo.religion}
            </div>
            <div className="col-span-2 font-semibold text-right pr-1">পেশা:</div>
            <div className="col-span-4 border border-black px-2 py-1 min-h-[26px] font-bold">
              {def.printedDefaults.occupationBn}
            </div>
          </div>

          {/* Father's Info */}
          <div className="pt-2">
            <div className="font-bold mb-1">পিতার তথ্য:</div>
            <div className="space-y-1.5">
              <div className="grid grid-cols-12 gap-2 items-center">
                <div className="col-span-2 font-semibold">পিতার এনআইডি:</div>
                <div className="col-span-6 border border-black px-2 py-1 min-h-[26px] font-mono font-bold tracking-wider">
                  {toBengaliDigitsPreserveLeadingZeros(father.nid)}
                </div>
                <div className="col-span-2 font-semibold text-right pr-1 leading-tight">পিতার জন্ম তারিখ:</div>
                <div className="col-span-2 border border-black px-2 py-1 min-h-[26px] text-center">
                  {toBengaliDigitsPreserveLeadingZeros(father.dob)}
                </div>
              </div>
              <div className="grid grid-cols-12 gap-2 items-center">
                <div className="col-span-2 font-semibold leading-tight">পিতার নাম (বাংলা):</div>
                <div className="col-span-4 border border-black px-2 py-1 min-h-[26px] font-semibold break-words">
                  {father.nameBn}
                </div>
                <div className="col-span-2 font-semibold text-right pr-1 leading-tight">পিতার নাম (ইংরেজি):</div>
                <div className="col-span-4 border border-black px-2 py-1 min-h-[26px] uppercase break-words">
                  {father.nameEn}
                </div>
              </div>
            </div>
          </div>

          {/* Mother's Info */}
          <div className="pt-2">
            <div className="font-bold mb-1">মাতার তথ্য:</div>
            <div className="space-y-1.5">
              <div className="grid grid-cols-12 gap-2 items-center">
                <div className="col-span-2 font-semibold">মাতার এনআইডি:</div>
                <div className="col-span-6 border border-black px-2 py-1 min-h-[26px] font-mono font-bold tracking-wider">
                  {toBengaliDigitsPreserveLeadingZeros(mother.nid)}
                </div>
                <div className="col-span-2 font-semibold text-right pr-1 leading-tight">মাতার জন্ম তারিখ:</div>
                <div className="col-span-2 border border-black px-2 py-1 min-h-[26px] text-center">
                  {toBengaliDigitsPreserveLeadingZeros(mother.dob)}
                </div>
              </div>
              <div className="grid grid-cols-12 gap-2 items-center">
                <div className="col-span-2 font-semibold leading-tight">মাতার নাম (বাংলা):</div>
                <div className="col-span-4 border border-black px-2 py-1 min-h-[26px] font-semibold break-words">
                  {mother.nameBn}
                </div>
                <div className="col-span-2 font-semibold text-right pr-1 leading-tight">মাতার নাম (ইংরেজি):</div>
                <div className="col-span-4 border border-black px-2 py-1 min-h-[26px] uppercase break-words">
                  {mother.nameEn}
                </div>
              </div>
            </div>
          </div>

          {/* Guardian Selection */}
          <div className="pt-2">
            <div className="font-bold underline underline-offset-2 mb-1">অভিভাবকের তথ্য:</div>
            <div className="font-semibold mb-1">শিক্ষার্থীর অভিভাবক কে (টিক চিহ্ন দিন):</div>
            <div className="flex flex-wrap items-center gap-6 pl-2 mb-1">
              <span className="font-bold">
                পিতা <TickBox checked={gSel === 'father'} testId="pdf-guardian-father" />
              </span>
              <span className="font-bold">
                মাতা <TickBox checked={gSel === 'mother'} testId="pdf-guardian-mother" />
              </span>
              <span className="font-bold">
                অন্যান্য অভিভাবক <TickBox checked={gSel === 'other'} testId="pdf-guardian-other" />
                {gSel === 'other' && otherRel ? (
                  <span className="ml-1 font-bold underline">
                    ({getOtherGuardianRelationLabelBn(otherRel)})
                  </span>
                ) : null}
              </span>
            </div>
            <p className="text-[10px] leading-snug text-slate-800">{def.otherGuardianRuleNoteBn}</p>
          </div>
        </div>

        <PageFooter pageBn="১" />
      </section>

      {/* ===================== PAGE 2 (5) ===================== */}
      <section
        data-hsp-page="2"
        className="hsp-form-page bg-white text-black shadow-md print:shadow-none flex flex-col"
        style={pageStyle}
      >
        <div className="text-[11.5px] font-semibold mb-2">
          উপবৃত্তির অর্থ প্রাপ্তির জন্য অভিভাবক হিসাবে যাকে নির্বাচিত করা হয়েছে তার তথ্য নিম্নে প্রদান করুন
        </div>

        {/* Selected Guardian Details Table */}
        <table className="w-full border-collapse border border-black text-[11px] mb-4">
          <tbody>
            <tr>
              <td className="border border-black px-2 py-1.5 font-semibold w-[28%]">
                অভিভাবকের এনআইডি: (১০ অথবা ১৭ ডিজিট)
              </td>
              <td className="border border-black px-2 py-1.5 font-mono font-bold tracking-wider w-[38%]">
                {toBengaliDigitsPreserveLeadingZeros(guardian.nid)}
              </td>
              <td className="border border-black px-2 py-1.5 font-semibold w-[12%]">জন্ম তারিখ:</td>
              <td className="border border-black px-2 py-1.5 text-center w-[22%]">
                {toBengaliDigitsPreserveLeadingZeros(guardian.dob)}
              </td>
            </tr>
            <tr>
              <td className="border border-black px-2 py-1.5 font-semibold">নাম (বাংলা)</td>
              <td className="border border-black px-2 py-1.5 font-bold break-words" colSpan={3}>
                {guardian.nameBn}
              </td>
            </tr>
            <tr>
              <td className="border border-black px-2 py-1.5 font-semibold">নাম (ইংরেজি)</td>
              <td className="border border-black px-2 py-1.5 uppercase font-semibold break-words" colSpan={3}>
                {guardian.nameEn}
              </td>
            </tr>
            <tr>
              <td className="border border-black px-2 py-1.5 font-semibold">মোবাইল নম্বর</td>
              <td className="border border-black px-2 py-1.5 font-mono font-bold tracking-wider">
                {toBengaliDigitsPreserveLeadingZeros(guardian.mobile)}
              </td>
              <td className="border border-black px-2 py-1.5 font-semibold">পেশা:</td>
              <td className="border border-black px-2 py-1.5 break-words">{guardian.occupation}</td>
            </tr>
          </tbody>
        </table>

        {/* Payment Information Section */}
        <div className="space-y-3 text-[11px]">
          <div className="font-bold underline underline-offset-2 text-[12px]">পেমেন্ট সংক্রান্ত তথ্য:</div>

          <div>
            <div className="font-semibold mb-1">
              শিক্ষার্থী নিম্নোক্ত কোন্ হিসাবধারীর নামে উপবৃত্তির অর্থ পেতে ইচ্ছুক (টিক চিহ্ন দিন):
            </div>
            <div className="flex flex-wrap items-center gap-5 pl-2">
              <span className="font-bold">
                পিতার নামীয় হিসাব <TickBox checked={tickFatherOwner} testId="pdf-owner-father" />
              </span>
              <span className="font-bold">
                মাতার নামীয় হিসাব <TickBox checked={tickMotherOwner} testId="pdf-owner-mother" />
              </span>
              <span className="font-bold">
                নিজ নামীয় স্কুল ব্যাংকিং হিসাব{' '}
                <TickBox checked={tickStudentSchoolOwner} testId="pdf-owner-student" />
              </span>
            </div>
          </div>

          <div>
            <div className="font-semibold mb-1">
              শিক্ষার্থী নিম্নোক্ত কোন্ আর্থিক সেবার মাধ্যমে উপবৃত্তির অর্থ পেতে ইচ্ছুক (টিক চিহ্ন দিন):
            </div>
            <div className="flex flex-wrap items-center gap-4 pl-2">
              <span className="font-bold">
                ব্যাংক একাউন্ট/স্কুল ব্যাংকিং একাউন্ট{' '}
                <TickBox checked={isOnlineBank} testId="pdf-service-online" />
              </span>
              <span className="font-bold">
                এজেন্ট ব্যাংকিং একাউন্ট{' '}
                <TickBox checked={isAgentBank} testId="pdf-service-agent" />
              </span>
              <span className="font-bold">
                মোবাইল ব্যাংকিং একাউন্ট{' '}
                <TickBox checked={isMobileBank} testId="pdf-service-mfs" />
              </span>
            </div>
          </div>

          {/* 1. Online Bank / School Banking Table (blank if inactive) */}
          <div data-testid="pdf-table-online-bank">
            <div className="font-bold underline underline-offset-2 mb-1">
              অনলাইন ব্যাংক একাউন্ট (জেনারেল ব্যাংকিং/স্কুল ব্যাংকিং):
            </div>
            <table className="w-full border-collapse border border-black">
              <tbody>
                <tr>
                  <td className="border border-black px-2 py-1.5 font-semibold w-[42%]">ব্যাংকের নাম:</td>
                  <td className="border border-black px-2 py-1.5 font-bold break-words">
                    {isOnlineBank ? pay.bankName : ''}
                  </td>
                </tr>
                <tr>
                  <td className="border border-black px-2 py-1.5 font-semibold">শাখার নাম:</td>
                  <td className="border border-black px-2 py-1.5 break-words">
                    {isOnlineBank ? pay.branchName : ''}
                  </td>
                </tr>
                <tr>
                  <td className="border border-black px-2 py-1.5 font-semibold">একাউন্টধারীর নাম:</td>
                  <td className="border border-black px-2 py-1.5 font-semibold uppercase break-words">
                    {isOnlineBank ? pay.accountHolderName : ''}
                  </td>
                </tr>
                <tr>
                  <td className="border border-black px-2 py-1.5 font-semibold">
                    ব্যাংক একাউন্ট নম্বর (১৩ থেকে ১৭ সংখ্যা):
                  </td>
                  <td className="border border-black px-2 py-1.5 font-mono font-bold tracking-wider">
                    {isOnlineBank ? toBengaliDigitsPreserveLeadingZeros(pay.accountNumber) : ''}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          {/* 2. Agent Banking Table (blank if inactive) */}
          <div data-testid="pdf-table-agent-bank">
            <div className="font-bold">অথবা</div>
            <div className="font-bold underline underline-offset-2 mb-1">এজেন্ট ব্যাংকিং একাউন্ট,</div>
            <table className="w-full border-collapse border border-black">
              <tbody>
                <tr>
                  <td className="border border-black px-2 py-1.5 font-semibold w-[42%]">ব্যাংকের নাম:</td>
                  <td className="border border-black px-2 py-1.5 font-bold break-words">
                    {isAgentBank ? pay.agentBankName : ''}
                  </td>
                </tr>
                <tr>
                  <td className="border border-black px-2 py-1.5 font-semibold">
                    শাখার নাম (স্ব স্ব ব্যাংকের এজেন্ট ব্যাংকিং):
                  </td>
                  <td className="border border-black px-2 py-1.5 break-words">
                    {isAgentBank ? pay.agentBranchName : ''}
                  </td>
                </tr>
                <tr>
                  <td className="border border-black px-2 py-1.5 font-semibold">একাউন্টধারীর নাম:</td>
                  <td className="border border-black px-2 py-1.5 font-semibold uppercase break-words">
                    {isAgentBank ? pay.agentAccountHolderName : ''}
                  </td>
                </tr>
                <tr>
                  <td className="border border-black px-2 py-1.5 font-semibold">
                    এজেন্ট ব্যাংকিং একাউন্ট নম্বর (১৩ থেকে ১৭ সংখ্যা):
                  </td>
                  <td className="border border-black px-2 py-1.5 font-mono font-bold tracking-wider">
                    {isAgentBank ? toBengaliDigitsPreserveLeadingZeros(pay.agentAccountNumber) : ''}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          {/* 3. Mobile Banking Table (blank if inactive) */}
          <div data-testid="pdf-table-mobile-bank">
            <div className="font-bold">অথবা</div>
            <div className="font-bold underline underline-offset-2 mb-1">মোবাইল ব্যাংকিং একাউন্ট,</div>
            <table className="w-full border-collapse border border-black">
              <tbody>
                <tr>
                  <td className="border border-black px-2 py-1.5 font-semibold w-[42%]">
                    মোবাইল ব্যাংকিং এর নাম:
                  </td>
                  <td className="border border-black px-2 py-1.5 font-bold">
                    {isMobileBank ? getMfsProviderLabelBn(pay.mfsProvider) : ''}
                  </td>
                </tr>
                <tr>
                  <td className="border border-black px-2 py-1.5 font-semibold leading-snug">
                    মোবাইল ব্যাংকিং একাউন্ট নম্বর (১১ সংখ্যা):
                    <div className="text-[9.5px] font-normal">(অভিভাবকের এনআইডি দিয়ে একাউন্ট খুলতে হবে)</div>
                  </td>
                  <td className="border border-black px-2 py-1.5 font-mono font-bold tracking-wider">
                    {isMobileBank ? toBengaliDigitsPreserveLeadingZeros(pay.mfsAccountNumber) : ''}
                  </td>
                </tr>
                <tr>
                  <td className="border border-black px-2 py-1.5 font-semibold">একাউন্টধারীর নাম:</td>
                  <td className="border border-black px-2 py-1.5 font-semibold uppercase break-words">
                    {isMobileBank ? pay.mfsAccountHolderName : ''}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        <PageFooter pageBn="২" />
      </section>

      {/* ===================== PAGE 3 (5) ===================== */}
      <section
        data-hsp-page="3"
        className="hsp-form-page bg-white text-black shadow-md print:shadow-none flex flex-col"
        style={pageStyle}
      >
        {/* Permanent Address */}
        <div className="mb-2.5 text-[10.5px]">
          <div className="font-bold mb-1">শিক্ষার্থীর স্থায়ী ঠিকানা:</div>
          <table className="w-full border-collapse border border-black table-fixed">
            <tbody>
              <tr>
                <td className="border border-black px-2 py-1 font-semibold w-[18%]">বিভাগ</td>
                <td className="border border-black px-2 py-1 w-[32%] break-words">{permAddr.divisionBn}</td>
                <td className="border border-black px-2 py-1 font-semibold w-[22%] leading-tight">
                  ইউনিয়ন/ পৌরসভা/ সিটি কর্পোরেশন
                </td>
                <td className="border border-black px-2 py-1 w-[28%] break-words">{permAddr.unionOrPourashavaBn}</td>
              </tr>
              <tr>
                <td className="border border-black px-2 py-1 font-semibold">জেলা</td>
                <td className="border border-black px-2 py-1 break-words">{permAddr.districtBn}</td>
                <td className="border border-black px-2 py-1 font-semibold">ওয়ার্ড নং</td>
                <td className="border border-black px-2 py-1 break-words">
                  {toBengaliDigitsPreserveLeadingZeros(permAddr.wardNo)}
                </td>
              </tr>
              <tr>
                <td className="border border-black px-2 py-1 font-semibold">উপজেলা/থানা</td>
                <td className="border border-black px-2 py-1 break-words">{permAddr.upazilaBn}</td>
                <td className="border border-black px-2 py-1 font-semibold">গ্রাম/বাসার নম্বর</td>
                <td className="border border-black px-2 py-1 break-words">{permAddr.villageOrHouseBn}</td>
              </tr>
            </tbody>
          </table>
        </div>

        {/* Present Address */}
        <div className="mb-2.5 text-[10.5px]">
          <div className="font-bold mb-1">শিক্ষার্থীর বর্তমান ঠিকানা:</div>
          <table className="w-full border-collapse border border-black table-fixed">
            <tbody>
              <tr>
                <td className="border border-black px-2 py-1 font-semibold w-[18%]">বিভাগ</td>
                <td className="border border-black px-2 py-1 w-[32%] break-words">{presAddr.divisionBn}</td>
                <td className="border border-black px-2 py-1 font-semibold w-[22%] leading-tight">
                  ইউনিয়ন/ পৌরসভা/ সিটি কর্পোরেশন
                </td>
                <td className="border border-black px-2 py-1 w-[28%] break-words">{presAddr.unionOrPourashavaBn}</td>
              </tr>
              <tr>
                <td className="border border-black px-2 py-1 font-semibold">জেলা</td>
                <td className="border border-black px-2 py-1 break-words">{presAddr.districtBn}</td>
                <td className="border border-black px-2 py-1 font-semibold">ওয়ার্ড নং</td>
                <td className="border border-black px-2 py-1 break-words">
                  {toBengaliDigitsPreserveLeadingZeros(presAddr.wardNo)}
                </td>
              </tr>
              <tr>
                <td className="border border-black px-2 py-1 font-semibold">উপজেলা/থানা</td>
                <td className="border border-black px-2 py-1 break-words">{presAddr.upazilaBn}</td>
                <td className="border border-black px-2 py-1 font-semibold">গ্রাম/বাসার নম্বর</td>
                <td className="border border-black px-2 py-1 break-words">{presAddr.villageOrHouseBn}</td>
              </tr>
            </tbody>
          </table>
        </div>

        {/* Current Academic Info */}
        <div className="mb-3 text-[10.5px]">
          <div className="font-bold mb-1">শিক্ষার্থীর বর্তমান শিক্ষাগত তথ্য:</div>
          <table className="w-full border-collapse border border-black table-fixed">
            <tbody>
              <tr>
                <td className="border border-black px-2 py-1 font-semibold w-[18%]">বিভাগ</td>
                <td className="border border-black px-2 py-1 w-[32%] break-words">{instInfo.divisionBn}</td>
                <td className="border border-black px-2 py-1 font-semibold w-[22%] leading-tight">
                  গ্রুপ/বিভাগ (১১শ শ্রেণির ক্ষেত্রে)
                </td>
                <td className="border border-black px-2 py-1 w-[28%] break-words">{sInfo.currentGroupNameBn}</td>
              </tr>
              <tr>
                <td className="border border-black px-2 py-1 font-semibold">জেলা</td>
                <td className="border border-black px-2 py-1 break-words">{instInfo.districtBn}</td>
                <td className="border border-black px-2 py-1 font-semibold">শাখা</td>
                <td className="border border-black px-2 py-1 break-words">{sInfo.currentSectionNameBn}</td>
              </tr>
              <tr>
                <td className="border border-black px-2 py-1 font-semibold">উপজেলা/থানা</td>
                <td className="border border-black px-2 py-1 break-words">{instInfo.upazilaBn}</td>
                <td className="border border-black px-2 py-1 font-semibold">শ্রেণি রোল</td>
                <td className="border border-black px-2 py-1 font-mono font-bold">
                  {toBengaliDigitsPreserveLeadingZeros(sInfo.currentRoll)}
                </td>
              </tr>
              <tr>
                <td className="border border-black px-2 py-1 font-semibold leading-tight">
                  বর্তমান শিক্ষা প্রতিষ্ঠানের নাম
                </td>
                <td className="border border-black px-2 py-1 font-bold break-words" colSpan={3}>
                  {instInfo.nameBn}
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        {/* Family Financial Condition Q01 - Q10 */}
        <div className="text-center font-bold underline underline-offset-2 text-[11.5px] mb-1.5">
          “আবেদনকারীর পরিবারের আর্থিক অবস্থা সংক্রান্ত তথ্য”
        </div>
        <div className="space-y-0.5">
          {page3Questions.map((q) => (
            <QuestionRow key={q.key} question={q} familyAnswers={answers} />
          ))}
        </div>

        <PageFooter pageBn="৩" />
      </section>

      {/* ===================== PAGE 4 (5) ===================== */}
      <section
        data-hsp-page="4"
        className="hsp-form-page bg-white text-black shadow-md print:shadow-none flex flex-col"
        style={pageStyle}
      >
        {/* Family Financial Condition Q11 - Q30 (or Q29 in V1) */}
        <div className="space-y-0.5 mb-2">
          {page4Questions.map((q) => (
            <QuestionRow key={q.key} question={q} familyAnswers={answers} />
          ))}
        </div>

        {/* Applicant & Guardian Signature Row before Institution Box (matching PDF Page 4) */}
        <div className="flex items-end justify-between text-[10.5px] font-bold pt-4 mb-2">
          <div className="w-40 border-t border-black pt-0.5">অভিভাবকের স্বাক্ষর/টিপসই</div>
          <div className="w-44 border-t border-black pt-0.5 text-center">আবেদনকারী শিক্ষার্থীর স্বাক্ষর</div>
        </div>

        {/* Institution Name & EIIN Box */}
        <table className="w-full border-collapse border border-black text-[11px] mb-2.5">
          <tbody>
            <tr>
              <td className="border border-black px-2 py-1 font-bold w-[26%]">শিক্ষা প্রতিষ্ঠানের নাম:</td>
              <td className="border border-black px-2 py-1 font-bold break-words">{instInfo.nameBn}</td>
            </tr>
            <tr>
              <td className="border border-black px-2 py-1 font-bold">EIIN নম্বর:</td>
              <td className="border border-black px-2 py-1 font-mono font-bold tracking-wider">
                {toBengaliDigitsPreserveLeadingZeros(instInfo.eiin)}
              </td>
            </tr>
          </tbody>
        </table>

        {/* Committee Verification Recommendation (BOTH boxes blank when decision === 'pending'!) */}
        <div className="text-[11px] mb-3">
          <div className="font-bold mb-1">
            শিক্ষা প্রতিষ্ঠান পর্যায়ে আবেদনপত্র যাচাই বাছাই কমিটির সুপারিশ ও স্বাক্ষর:
          </div>
          <div className="space-y-1 pl-2">
            <div className="flex items-center gap-4">
              <span className="w-64">ক) HSP-MIS এ এন্ট্রির জন্য সুপারিশ যোগ্য</span>
              <TickBox
                checked={committee.decision === 'recommended'}
                testId="pdf-committee-recommended"
              />
              <span>টিক চিহ্ন দিন</span>
            </div>
            <div className="flex items-center gap-4">
              <span className="w-64">খ) HSP-MIS এ এন্ট্রির জন্য সুপারিশের অযোগ্য</span>
              <TickBox
                checked={committee.decision === 'not_recommended'}
                testId="pdf-committee-not-recommended"
              />
              <span>টিক চিহ্ন দিন</span>
            </div>
          </div>
        </div>

        {/* 3 Committee Signature Blocks — Clean physical signature lines, NO fake digital signatures */}
        <div className="grid grid-cols-3 gap-4 text-center text-[10.5px] mt-auto pt-8">
          <div>
            <div className="border-t border-black pt-1 font-bold">সভাপতি (শিক্ষা প্রতিষ্ঠান প্রধান)</div>
            <div>আবেদনপত্র যাচাই বাছাই কমিটি</div>
            {committee.presidentNameBn && (
              <div className="text-[9.5px] text-slate-700 mt-0.5">{committee.presidentNameBn}</div>
            )}
          </div>
          <div>
            <div className="border-t border-black pt-1 font-bold">সদস্য (অভিভাবক/শিক্ষক প্রতিনিধি)</div>
            <div>আবেদনপত্র যাচাই বাছাই কমিটি</div>
            {committee.memberNameBn && (
              <div className="text-[9.5px] text-slate-700 mt-0.5">{committee.memberNameBn}</div>
            )}
          </div>
          <div>
            <div className="border-t border-black pt-1 font-bold">সদস্য সচিব (শ্রেণি শিক্ষক)</div>
            <div>আবেদনপত্র যাচাই বাছাই কমিটি</div>
            {committee.memberSecretaryNameBn && (
              <div className="text-[9.5px] text-slate-700 mt-0.5">{committee.memberSecretaryNameBn}</div>
            )}
          </div>
        </div>

        <PageFooter pageBn="৪" showSignatures={false} />
      </section>

      {/* ===================== PAGE 5 (5) ===================== */}
      <section
        data-hsp-page="5"
        className="hsp-form-page bg-white text-black shadow-md print:shadow-none flex flex-col"
        style={{ ...pageStyle, pageBreakAfter: 'auto', breakAfter: 'auto' }}
      >
        <div className="pt-8 px-4 space-y-5 text-[12.5px] leading-[1.75]">
          <h2 className="text-center text-[13.5px] font-black underline underline-offset-4">
            {def.page5.titleBn}
          </h2>

          <div className="space-y-4">
            {def.page5.instructions.map((rule) => (
              <div key={rule.numberBn} className="flex items-start gap-2.5 text-justify">
                <span className="font-bold shrink-0">{rule.numberBn}</span>
                <span>{rule.textBn}</span>
              </div>
            ))}
          </div>

          <div
            data-testid="pdf-page5-declaration"
            className="mt-8 border-[1.5px] border-black px-4 py-3 text-center font-bold text-[12.5px] bg-slate-50/60"
          >
            {def.page5.declarationBoxBn}
          </div>
        </div>

        <PageFooter pageBn="৫" showSignatures={false} />
      </section>
    </div>
  );
};
