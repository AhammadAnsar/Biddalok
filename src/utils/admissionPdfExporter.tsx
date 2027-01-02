/**
 * Shared Bilingual PDF & Excel Document Exporter for Universal Admission Studio.
 *
 * Reuses `src/utils/institutionalPrintPdf.tsx` (`exportInstitutionalTablePdf`, `exportReactElementToPdf`,
 * `resolveHeadmasterSignatory`, `formatInstitutionAddressLine`) so Bengali conjuncts render crisply with
 * zero duplicate PDF engines or fake data.
 */

import React from 'react';
import * as XLSX from 'xlsx';
import {
  AdmissionApplicant,
  AdmissionApplication,
  AdmissionCampaign,
  AdmissionConversion,
  AdmissionOffer,
  AdmissionSeatPool,
  AdmissionSelectionRun,
  AdmissionTestEntry,
  AdmissionTestPlan,
  Institution,
  StaffMember,
} from '../types';
import {
  exportInstitutionalTablePdf,
  exportReactElementToPdf,
  formatInstitutionAddressLine,
  resolveHeadmasterSignatory,
} from './institutionalPrintPdf';
import { toBengaliNumber } from './bengaliUtils';
import { computeFreeSeats } from '../services/admission/admissionCoreService';
import {
  AdmissionDetachableSheetDocument,
  AdmissionFormDocument,
  AdmissionOfficialDocumentProps,
} from '../components/admission/AdmissionOfficialDocuments';
import { loadSavedAdmissionFormDesign } from '../components/admission/AdmissionDocumentStudioModal';

export async function exportApplicantRegisterPdf(params: {
  institution?: Institution | null;
  staff?: StaffMember[] | null;
  campaign: AdmissionCampaign;
  applications: AdmissionApplication[];
  applicantMap: Map<string, AdmissionApplicant>;
  isBn: boolean;
  filterLabel?: string;
}): Promise<boolean> {
  const { institution, staff, campaign, applications, applicantMap, isBn, filterLabel } = params;
  const rows = applications.map((app, idx) => {
    const ap = applicantMap.get(app.applicantId);
    return [
      isBn ? toBengaliNumber(idx + 1) : idx + 1,
      app.applicationNo,
      isBn ? ap?.nameBn || ap?.name || '-' : ap?.name || ap?.nameBn || '-',
      isBn ? ap?.fatherNameBn || ap?.fatherName || '-' : ap?.fatherName || ap?.fatherNameBn || '-',
      ap?.fatherMobile || ap?.guardianMobile || '-',
      app.quotaCode,
      app.assignedRoute,
      app.status.toUpperCase(),
    ];
  });

  return exportInstitutionalTablePdf({
    institution,
    staff,
    isBn,
    orientation: 'landscape',
    title: isBn
      ? `ভর্তি আবেদন রেজিস্টার — ${campaign.titleBn}`
      : `Admission Application Register — ${campaign.titleEn}`,
    subtitle: [
      isBn ? `শ্রেণি: ${campaign.classLabelBn || campaign.classLabel}` : `Class: ${campaign.classLabel}`,
      isBn ? `সেশন: ${toBengaliNumber(campaign.sessionLabel)}` : `Session: ${campaign.sessionLabel}`,
      filterLabel,
    ]
      .filter(Boolean)
      .join(' | '),
    columns: [
      { header: isBn ? 'ক্রম' : 'SL', align: 'center', width: '44px' },
      { header: isBn ? 'আবেদন নম্বর' : 'App No', width: '110px' },
      { header: isBn ? 'আবেদনকারীর নাম' : 'Applicant Name' },
      { header: isBn ? 'পিতার নাম' : "Father's Name" },
      { header: isBn ? 'মোবাইল' : 'Mobile', width: '105px' },
      { header: isBn ? 'কোটা' : 'Quota', align: 'center', width: '90px' },
      { header: isBn ? 'পদ্ধতি' : 'Route', align: 'center', width: '100px' },
      { header: isBn ? 'অবস্থা' : 'Status', align: 'center', width: '95px' },
    ],
    rows,
    filename: `admission_register_${campaign.code}.pdf`,
  });
}

export async function exportApplicationReceiptPdf(params: {
  institution?: Institution | null;
  staff?: StaffMember[] | null;
  campaign: AdmissionCampaign;
  application: AdmissionApplication;
  applicant: AdmissionApplicant;
  isBn: boolean;
}): Promise<boolean> {
  const { institution, staff, campaign, application, applicant, isBn } = params;
  const head = resolveHeadmasterSignatory(institution, staff, isBn);
  const instName = isBn
    ? institution?.nameBn || institution?.name || 'শিক্ষা প্রতিষ্ঠান'
    : institution?.name || institution?.nameBn || 'Educational Institution';
  const addr = formatInstitutionAddressLine(institution, isBn);

  const doc = (
    <div
      data-pdf-page="true"
      style={{
        width: '794px',
        height: '1123px',
        padding: '40px 48px',
        boxSizing: 'border-box',
        backgroundColor: '#ffffff',
        color: '#0f172a',
        fontFamily: "'Noto Serif Bengali', 'Hind Siliguri', system-ui, sans-serif",
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', borderBottom: '2px solid #0f172a', paddingBottom: '12px', marginBottom: '20px' }}>
        <div style={{ width: '68px' }}>
          {institution?.logoUrl && (
            <img src={institution.logoUrl} alt="Logo" style={{ width: '56px', height: '56px', objectFit: 'contain' }} />
          )}
        </div>
        <div style={{ flex: 1, textAlign: 'center' }}>
          <div style={{ fontSize: '21px', fontWeight: 800 }}>{instName}</div>
          {addr && <div style={{ fontSize: '12px', color: '#334155', marginTop: '2px' }}>{addr}</div>}
          <div style={{ fontSize: '14px', fontWeight: 700, marginTop: '6px', color: '#1e3a8a' }}>
            {isBn ? 'ভর্তি আবেদন প্রাপ্তি রসিদ (Application Receipt)' : 'Admission Application Receipt'}
          </div>
        </div>
        <div style={{ width: '68px', textAlign: 'right' }}>
          {(applicant.photo || applicant.photoUrl) && (
            <img
              src={applicant.photo || applicant.photoUrl}
              alt="Applicant"
              style={{ width: '56px', height: '70px', objectFit: 'cover', border: '1px solid #cbd5e1', borderRadius: '4px' }}
            />
          )}
        </div>
      </div>

      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px', marginBottom: '20px' }}>
        <tbody>
          {[
            [isBn ? 'আবেদন নম্বর (Application No)' : 'Application No', application.applicationNo],
            [isBn ? 'ভর্তি কার্যক্রম' : 'Admission Campaign', isBn ? campaign.titleBn : campaign.titleEn],
            [isBn ? 'আবেদনের তারিখ' : 'Application Date', isBn ? toBengaliNumber(application.applicationDate) : application.applicationDate],
            [isBn ? 'শ্রেণি ও শিক্ষাবর্ষ' : 'Class & Session', `${isBn ? campaign.classLabelBn || campaign.classLabel : campaign.classLabel} (${isBn ? toBengaliNumber(campaign.sessionLabel) : campaign.sessionLabel})`],
            [isBn ? 'শিক্ষার্থীর নাম (বাংলা)' : 'Applicant Name (Bangla)', applicant.nameBn || '-'],
            [isBn ? 'শিক্ষার্থীর নাম (ইংরেজি)' : 'Applicant Name (English)', applicant.name || '-'],
            [isBn ? 'পিতার নাম' : "Father's Name", (isBn ? applicant.fatherNameBn : applicant.fatherName) || applicant.fatherName || applicant.fatherNameBn || '-'],
            [isBn ? 'মাতার নাম' : "Mother's Name", (isBn ? applicant.motherNameBn : applicant.motherName) || applicant.motherName || applicant.motherNameBn || '-'],
            [isBn ? 'জন্ম তারিখ' : 'Date of Birth', applicant.dateOfBirth || '-'],
            [isBn ? 'কোটা / আসন পুল' : 'Quota / Pool', application.quotaCode],
            [isBn ? 'আবেদন ফি' : 'Application Fee', application.applicationFeePaid ? `${isBn ? 'পরিশোধিত' : 'Paid'} (${application.applicationFeeReceiptNo || '-'})` : (isBn ? 'প্রযোজ্য নয় / বাকি' : 'N/A / Pending')],
          ].map(([k, v], idx) => (
            <tr key={idx}>
              <td style={{ border: '1px solid #94a3b8', padding: '8px 10px', fontWeight: 700, backgroundColor: '#f8fafc', width: '38%' }}>{k}</td>
              <td style={{ border: '1px solid #94a3b8', padding: '8px 10px' }}>{v}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <div style={{ fontSize: '11.5px', color: '#475569', backgroundColor: '#f8fafc', border: '1px solid #cbd5e1', padding: '10px 12px', borderRadius: '6px' }}>
        {isBn
          ? 'বিঃদ্রঃ এই রসিদটি কেবল প্রাথমিক আবেদন জমার প্রমাণপত্র। এটি চূড়ান্ত ভর্তির নিশ্চয়তা প্রদান করে না; অফিস যাচাই, অনুমোদিত নির্বাচন ও চূড়ান্ত ভর্তি সম্পন্ন হওয়ার পর শিক্ষার্থী আইডি ও শ্রেণি রোল প্রদান করা হবে।'
          : 'Note: This receipt acknowledges application submission only. It does not confirm admission until verification, authorized selection, and final enrollment are completed.'}
      </div>

      <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: '72px', fontSize: '12px' }}>
        <div style={{ borderTop: '1px solid #334155', paddingTop: '6px', minWidth: '170px', textAlign: 'center' }}>
          {isBn ? 'আবেদনকারী / অভিভাবকের স্বাক্ষর' : 'Applicant / Guardian Signature'}
        </div>
        <div style={{ textAlign: 'center', minWidth: '180px' }}>
          {head.signature && (
            <img src={head.signature} alt="Signature" style={{ height: '32px', objectFit: 'contain', margin: '0 auto 4px auto', display: 'block' }} />
          )}
          <div style={{ borderTop: '1px solid #0f172a', paddingTop: '6px', fontWeight: 700 }}>
            {head.name || head.title}
          </div>
          {head.name && <div style={{ fontSize: '11px', color: '#475569' }}>{head.title}</div>}
        </div>
      </div>
    </div>
  );

  return exportReactElementToPdf(doc, `application_receipt_${application.applicationNo}.pdf`, 'portrait');
}

export async function exportAdmissionAdmitCardsPdf(params: {
  institution?: Institution | null;
  staff?: StaffMember[] | null;
  campaign: AdmissionCampaign;
  plan: AdmissionTestPlan;
  entries: AdmissionTestEntry[];
  applicantMap: Map<string, AdmissionApplicant>;
  applicationMap: Map<string, AdmissionApplication>;
  isBn: boolean;
}): Promise<boolean> {
  const { institution, staff, campaign, plan, entries, applicantMap, applicationMap, isBn } = params;
  const head = resolveHeadmasterSignatory(institution, staff, isBn);
  const instName = isBn
    ? institution?.nameBn || institution?.name || 'শিক্ষা প্রতিষ্ঠান'
    : institution?.name || institution?.nameBn || 'Educational Institution';

  // 2 Admit Cards per A4 portrait page
  const pairs: AdmissionTestEntry[][] = [];
  for (let i = 0; i < entries.length; i += 2) {
    pairs.push(entries.slice(i, i + 2));
  }

  const doc = (
    <div>
      {pairs.map((pair, pIdx) => (
        <div
          key={pIdx}
          data-pdf-page="true"
          style={{
            width: '794px',
            height: '1123px',
            padding: '28px 36px',
            boxSizing: 'border-box',
            backgroundColor: '#ffffff',
            color: '#0f172a',
            display: 'flex',
            flexDirection: 'column',
            gap: '24px',
            fontFamily: "'Noto Serif Bengali', 'Hind Siliguri', system-ui, sans-serif",
          }}
        >
          {pair.map((entry) => {
            const ap = applicantMap.get(entry.applicantId);
            const app = applicationMap.get(entry.applicationId);
            return (
              <div
                key={entry.id}
                style={{
                  flex: 1,
                  border: '2px solid #0f172a',
                  borderRadius: '8px',
                  padding: '20px 24px',
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                }}
              >
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', borderBottom: '1.5px solid #334155', paddingBottom: '10px', marginBottom: '14px' }}>
                    <div style={{ width: '56px' }}>
                      {institution?.logoUrl && (
                        <img src={institution.logoUrl} alt="Logo" style={{ width: '48px', height: '48px', objectFit: 'contain' }} />
                      )}
                    </div>
                    <div style={{ flex: 1, textAlign: 'center' }}>
                      <div style={{ fontSize: '18px', fontWeight: 800 }}>{instName}</div>
                      <div style={{ fontSize: '13px', fontWeight: 700, color: '#0f766e', marginTop: '2px' }}>
                        {isBn ? `ভর্তি পরীক্ষার প্রবেশপত্র — ${plan.titleBn}` : `Admission Test Admit Card — ${plan.titleEn}`}
                      </div>
                    </div>
                    <div style={{ width: '64px', textAlign: 'right' }}>
                      {(ap?.photo || ap?.photoUrl) && (
                        <img src={ap.photo || ap.photoUrl} alt="Photo" style={{ width: '54px', height: '66px', objectFit: 'cover', border: '1px solid #94a3b8' }} />
                      )}
                    </div>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px 18px', fontSize: '12.5px' }}>
                    <div><strong>{isBn ? 'ভর্তি পরীক্ষার রোল:' : 'Admission Exam Roll:'}</strong> <span style={{ fontFamily: 'monospace', fontSize: '14px', fontWeight: 800 }}>{entry.admissionExamRoll}</span></div>
                    <div><strong>{isBn ? 'আবেদন নম্বর:' : 'Application No:'}</strong> {app?.applicationNo || '-'}</div>
                    <div><strong>{isBn ? 'পরীক্ষার্থীর নাম:' : 'Candidate Name:'}</strong> {isBn ? ap?.nameBn || ap?.name : ap?.name || ap?.nameBn}</div>
                    <div><strong>{isBn ? 'পিতার নাম:' : "Father's Name:"}</strong> {isBn ? ap?.fatherNameBn || ap?.fatherName || '-' : ap?.fatherName || ap?.fatherNameBn || '-'}</div>
                    <div><strong>{isBn ? 'শ্রেণি ও সেশন:' : 'Class & Session:'}</strong> {isBn ? campaign.classLabelBn || campaign.classLabel : campaign.classLabel} ({campaign.sessionLabel})</div>
                    <div><strong>{isBn ? 'তারিখ ও সময়:' : 'Date & Time:'}</strong> {plan.examDate} | {plan.startTime}–{plan.endTime}</div>
                    <div><strong>{isBn ? 'পরীক্ষার কক্ষ ও আসন:' : 'Room & Seat:'}</strong> {entry.roomName || '-'} / {entry.seatNumber || '-'}</div>
                    <div><strong>{isBn ? 'কেন্দ্র:' : 'Venue:'}</strong> {plan.venue || instName}</div>
                  </div>
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', marginTop: '18px', fontSize: '11px' }}>
                  <div style={{ borderTop: '1px solid #475569', paddingTop: '4px', minWidth: '140px', textAlign: 'center' }}>
                    {isBn ? 'পরীক্ষার্থীর স্বাক্ষর' : 'Candidate Signature'}
                  </div>
                  <div style={{ textAlign: 'center', minWidth: '160px' }}>
                    {head.signature && (
                      <img src={head.signature} alt="Signature" style={{ height: '28px', objectFit: 'contain', margin: '0 auto 2px auto', display: 'block' }} />
                    )}
                    <div style={{ borderTop: '1px solid #0f172a', paddingTop: '4px', fontWeight: 700 }}>{head.title}</div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );

  return exportReactElementToPdf(doc, `admission_admit_cards_${campaign.code}.pdf`, 'portrait');
}

export async function exportSelectionResultPdf(params: {
  institution?: Institution | null;
  staff?: StaffMember[] | null;
  campaign: AdmissionCampaign;
  run: AdmissionSelectionRun;
  isBn: boolean;
  includeAuditProof?: boolean;
  studentMap?: Map<string, import('../types').Student>;
  applicantMap?: Map<string, AdmissionApplicant>;
  testEntries?: AdmissionTestEntry[];
  sectionOrGroupLabel?: string;
  memoNo?: string;
  listScope?: 'both' | 'selected' | 'waiting';
}): Promise<boolean> {
  const {
    institution,
    staff,
    campaign,
    run,
    isBn,
    includeAuditProof,
    studentMap,
    applicantMap,
    testEntries,
    sectionOrGroupLabel,
    memoNo,
    listScope = 'both',
  } = params;

  const head = resolveHeadmasterSignatory(institution, staff, isBn);
  const instName = isBn
    ? institution?.nameBn || institution?.name || 'শিক্ষা প্রতিষ্ঠান'
    : institution?.name || institution?.nameBn || 'Educational Institution';
  const addr = formatInstitutionAddressLine(institution, isBn) || institution?.address || '';
  const mobileVal = institution?.mobile || '';
  const emailVal = institution?.email || '';
  const websiteVal = institution?.website || '';
  const logoSrc = institution?.logoUrl || (institution as { logo?: string } | null | undefined)?.logo || '';

  const yearRaw = campaign.admissionYearLabel || campaign.sessionLabel || new Date().getFullYear().toString();
  const yearDisplay = isBn ? toBengaliNumber(yearRaw) : yearRaw;
  const classDisplay = isBn ? campaign.classLabelBn || campaign.classLabel : campaign.classLabel;
  const deptDisplay = sectionOrGroupLabel?.trim() || (isBn ? 'সাধারণ' : 'General');

  const formatIsoDate = (iso?: string) => {
    const raw = (iso || new Date().toISOString()).slice(0, 10);
    const [yyyy, mm, dd] = raw.split('-');
    const formatted = dd && mm && yyyy ? `${dd}/${mm}/${yyyy}` : raw;
    return isBn ? toBengaliNumber(formatted) : formatted;
  };

  const publishedDateDisplay = formatIsoDate(run.publishedAt || run.createdAt);
  const printDateDisplay = formatIsoDate(new Date().toISOString());
  const memoDisplay =
    memoNo?.trim() ||
    campaign.circularRef?.trim() ||
    (isBn ? `ভর্তি/${yearDisplay}/${toBengaliNumber(run.version)}` : `ADM/${yearDisplay}/${run.version}`);

  const testEntryByStudent = new Map<string, AdmissionTestEntry>();
  for (const te of testEntries || []) {
    if (te?.applicantId) testEntryByStudent.set(te.applicantId, te);
  }

  const selectedList = run.entries
    .filter((e) => e.outcome === 'selected')
    .sort((a, b) => a.rank - b.rank);
  const waitingList = run.entries
    .filter((e) => e.outcome === 'waitlisted')
    .sort((a, b) => (a.waitlistPosition || a.rank) - (b.waitlistPosition || b.rank));

  const ROWS_PER_PAGE = 16;
  const chunkRows = <T,>(arr: T[], size: number): T[][] => {
    if (arr.length === 0) return [[]];
    const pages: T[][] = [];
    for (let i = 0; i < arr.length; i += size) {
      pages.push(arr.slice(i, i + size));
    }
    return pages;
  };

  type SheetSection = {
    kind: 'selected' | 'waiting';
    sectionTitle: string;
    rollRangeText: string;
    entries: typeof run.entries;
  };

  const sections: SheetSection[] = [];
  if (listScope === 'both' || listScope === 'selected') {
    const maxSelRoll = String(Math.max(1, selectedList.length)).padStart(3, '0');
    sections.push({
      kind: 'selected',
      sectionTitle: isBn ? 'প্রাথমিক নির্বাচিত শিক্ষার্থী তালিকা' : 'Primary Selected Student List',
      rollRangeText:
        selectedList.length > 0
          ? isBn
            ? `০০১ – ${toBengaliNumber(maxSelRoll)}`
            : `001 – ${maxSelRoll}`
          : '—',
      entries: selectedList,
    });
  }
  if (
    listScope === 'waiting' ||
    (listScope === 'both' && waitingList.length > 0)
  ) {
    sections.push({
      kind: 'waiting',
      sectionTitle: isBn ? 'অপেক্ষমাণ শিক্ষার্থী তালিকা' : 'Waiting Student List',
      rollRangeText:
        waitingList.length > 0
          ? isBn
            ? `অপেক্ষমাণ ০১ – ${toBengaliNumber(String(waitingList.length).padStart(2, '0'))}`
            : `Waiting 01 – ${String(waitingList.length).padStart(2, '0')}`
          : '—',
      entries: waitingList,
    });
  }

  const mainHeadingText =
    run.runType === 'local_lottery'
      ? isBn
        ? `ভর্তি লটারী ${yearDisplay} ফলাফল`
        : `Admission Lottery ${yearDisplay} Result`
      : isBn
        ? `ভর্তি পরীক্ষা ${yearDisplay} ফলাফল`
        : `Admission Test ${yearDisplay} Result`;

  const renderedPages: React.ReactNode[] = [];

  sections.forEach((sec) => {
    const entryChunks = chunkRows(sec.entries, ROWS_PER_PAGE);
    entryChunks.forEach((chunk, chunkIdx) => {
      renderedPages.push(
        <div
          key={`${sec.kind}-${chunkIdx}`}
          data-pdf-page="true"
          style={{
            width: '794px',
            height: '1123px',
            padding: '34px 42px 32px 42px',
            boxSizing: 'border-box',
            backgroundColor: '#ffffff',
            color: '#0f172a',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
            fontFamily: "'Noto Serif Bengali', 'Hind Siliguri', system-ui, sans-serif",
          }}
        >
          {/* TOP + TABLE AREA */}
          <div>
            {/* Institutional Letterhead Pad */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '14px', paddingBottom: '10px' }}>
              <div style={{ width: '64px', flexShrink: 0 }}>
                {logoSrc ? (
                  <img
                    src={logoSrc}
                    alt="Logo"
                    style={{ width: '58px', height: '58px', objectFit: 'contain' }}
                  />
                ) : null}
              </div>
              <div style={{ flex: 1, textAlign: 'center' }}>
                <div style={{ fontSize: '21px', fontWeight: 800, color: '#0f172a', lineHeight: 1.25 }}>
                  {instName}
                </div>
                <div style={{ fontSize: '11.5px', color: '#334155', marginTop: '3px' }}>
                  {isBn ? 'ঠিকানা: ' : 'Address: '}
                  {addr || (isBn ? 'প্রযোজ্য নয়' : 'N/A')}
                </div>
                <div style={{ fontSize: '11px', color: '#334155', marginTop: '2px' }}>
                  {isBn ? 'মোবাইল: ' : 'Mobile: '}
                  {mobileVal ? (isBn ? toBengaliNumber(mobileVal) : mobileVal) : '—'}
                  {'   |   '}
                  {isBn ? 'ইমেইল: ' : 'Email: '}
                  {emailVal || '—'}
                  {'   |   '}
                  {isBn ? 'ওয়েবসাইট: ' : 'Website: '}
                  {websiteVal || '—'}
                </div>
              </div>
              <div style={{ width: '64px', flexShrink: 0 }} />
            </div>

            {/* Double Horizontal Pad Divider (========================) */}
            <div
              style={{
                borderTop: '2.4px solid #0f172a',
                borderBottom: '1px solid #0f172a',
                height: '3px',
                marginBottom: '8px',
              }}
            />

            {/* Memo / Ref No & Date Row */}
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                fontSize: '11.5px',
                fontWeight: 600,
                color: '#1e293b',
                marginBottom: '12px',
              }}
            >
              <span>
                {isBn ? 'সূত্র/স্মারক নং: ' : 'Ref/Memo No: '}
                {memoDisplay}
              </span>
              <span>
                {isBn ? 'তারিখ: ' : 'Date: '}
                {publishedDateDisplay}
              </span>
            </div>

            {/* Result Title & Class / Section / Roll Summary */}
            <div style={{ textAlign: 'center', marginBottom: '12px' }}>
              <div style={{ fontSize: '17px', fontWeight: 800, color: '#0f172a' }}>
                {mainHeadingText}
              </div>
              <div style={{ fontSize: '12px', fontWeight: 600, color: '#334155', marginTop: '4px' }}>
                {isBn ? 'শ্রেণি: ' : 'Class: '}
                <strong>{classDisplay}</strong>
                {', '}
                {isBn ? 'বিভাগ/শাখা: ' : 'Group/Section: '}
                <strong>{deptDisplay}</strong>
                {', '}
                {isBn ? 'রোল: ' : 'Roll: '}
                <strong>{sec.rollRangeText}</strong>
              </div>
              <div
                style={{
                  display: 'inline-block',
                  marginTop: '8px',
                  padding: '4px 18px',
                  border: '1.5px solid #0f172a',
                  borderRadius: '4px',
                  backgroundColor: '#f8fafc',
                  fontSize: '14px',
                  fontWeight: 800,
                  color: '#0f172a',
                }}
              >
                {sec.sectionTitle}
                {entryChunks.length > 1
                  ? isBn
                    ? ` (পৃষ্ঠা ${toBengaliNumber(chunkIdx + 1)}/${toBengaliNumber(entryChunks.length)})`
                    : ` (Page ${chunkIdx + 1}/${entryChunks.length})`
                  : ''}
              </div>
            </div>

            {/* Publication Date & Print Date Row */}
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                fontSize: '11.5px',
                fontWeight: 600,
                color: '#334155',
                marginBottom: '8px',
              }}
            >
              <span>
                {isBn ? 'ফলাফল প্রকাশের তারিখ: ' : 'Result Publication Date: '}
                {publishedDateDisplay}
              </span>
              <span>
                {isBn ? 'মুদ্রণের তারিখ: ' : 'Print Date: '}
                {printDateDisplay}
              </span>
            </div>

            {/* Official 6-Column Result Table */}
            <table
              style={{
                width: '100%',
                borderCollapse: 'collapse',
                fontSize: '11.5px',
                color: '#0f172a',
              }}
            >
              <thead>
                <tr style={{ backgroundColor: '#f1f5f9' }}>
                  <th style={{ border: '1px solid #1e293b', padding: '7px 6px', textAlign: 'center', width: '78px', fontWeight: 800 }}>
                    {isBn ? 'মেরিট পজিশন' : 'Merit Pos.'}
                  </th>
                  <th style={{ border: '1px solid #1e293b', padding: '7px 8px', textAlign: 'left', fontWeight: 800 }}>
                    {isBn ? 'শিক্ষার্থীর নাম' : 'Student Name'}
                  </th>
                  <th style={{ border: '1px solid #1e293b', padding: '7px 8px', textAlign: 'left', fontWeight: 800 }}>
                    {isBn ? 'পিতার নাম' : "Father's Name"}
                  </th>
                  <th style={{ border: '1px solid #1e293b', padding: '7px 6px', textAlign: 'center', width: '126px', fontWeight: 800 }}>
                    {isBn ? 'ফরম / পরীক্ষার রোল' : 'Form / Exam Roll'}
                  </th>
                  <th style={{ border: '1px solid #1e293b', padding: '7px 6px', textAlign: 'center', width: '104px', fontWeight: 800 }}>
                    {isBn ? 'স্কোর/প্রাপ্ত নম্বর' : 'Score / Marks'}
                  </th>
                  <th style={{ border: '1px solid #1e293b', padding: '7px 6px', textAlign: 'center', width: '108px', fontWeight: 800 }}>
                    {isBn ? 'মন্তব্য' : 'Remarks'}
                  </th>
                </tr>
              </thead>
              <tbody>
                {chunk.length === 0 ? (
                  <tr>
                    <td
                      colSpan={6}
                      style={{
                        border: '1px solid #334155',
                        padding: '18px',
                        textAlign: 'center',
                        color: '#64748b',
                      }}
                    >
                      {isBn ? 'এই তালিকায় কোনো শিক্ষার্থী নেই।' : 'No candidates in this list.'}
                    </td>
                  </tr>
                ) : (
                  chunk.map((entry, rIdx) => {
                    const stu = studentMap?.get(entry.applicantId);
                    const ap = applicantMap?.get(entry.applicantId);
                    const te = testEntryByStudent.get(entry.applicantId);

                    const studentName = isBn
                      ? stu?.nameBn || stu?.name || ap?.nameBn || ap?.name || entry.publicDisplayName || '—'
                      : stu?.name || stu?.nameBn || ap?.name || ap?.nameBn || entry.publicDisplayName || '—';

                    const fatherName = isBn
                      ? stu?.fatherNameBn || stu?.fatherName || ap?.fatherNameBn || ap?.fatherName || '—'
                      : stu?.fatherName || stu?.fatherNameBn || ap?.fatherName || ap?.fatherNameBn || '—';

                    const formOrExamRoll = te?.admissionExamRoll
                      ? stu?.formNo && stu.formNo !== te.admissionExamRoll
                        ? `${stu.formNo} / ${te.admissionExamRoll}`
                        : te.admissionExamRoll
                      : stu?.formNo || entry.applicationNo || stu?.studentId || '—';

                    const scoreDisplay =
                      entry.score !== undefined && entry.score !== null
                        ? isBn
                          ? toBengaliNumber(entry.score)
                          : String(entry.score)
                        : run.runType === 'local_lottery'
                          ? isBn
                            ? `লটারি #${toBengaliNumber(entry.drawOrder || entry.rank)}`
                            : `Draw #${entry.drawOrder || entry.rank}`
                          : '—';

                    const rawExt = (entry.externalStatus || '').trim();
                    let remarkText =
                      sec.kind === 'selected'
                        ? isBn
                          ? 'প্রাথমিক নির্বাচিত'
                          : 'Selected'
                        : isBn
                          ? `অপেক্ষমাণ-${toBengaliNumber(entry.waitlistPosition || chunkIdx * ROWS_PER_PAGE + rIdx + 1)}`
                          : `Waiting-${entry.waitlistPosition || chunkIdx * ROWS_PER_PAGE + rIdx + 1}`;

                    if (rawExt.startsWith('ADMITTED:')) {
                      const assignedRoll = rawExt.slice('ADMITTED:'.length).trim();
                      remarkText = isBn
                        ? `ভর্তি (রোল ${toBengaliNumber(assignedRoll)})`
                        : `Admitted (${assignedRoll})`;
                    } else if (rawExt === 'NOT_ADMITTED') {
                      remarkText = isBn ? 'ভর্তি হয়নি' : 'Not Admitted';
                    }

                    const posNumber =
                      sec.kind === 'selected'
                        ? entry.rank
                        : entry.waitlistPosition || chunkIdx * ROWS_PER_PAGE + rIdx + 1;
                    const meritDisplay = isBn
                      ? toBengaliNumber(String(posNumber).padStart(2, '0'))
                      : String(posNumber).padStart(2, '0');

                    return (
                      <tr key={entry.applicantId || `${sec.kind}-${rIdx}`}>
                        <td style={{ border: '1px solid #334155', padding: '6px', textAlign: 'center', fontWeight: 700 }}>
                          {meritDisplay}
                        </td>
                        <td style={{ border: '1px solid #334155', padding: '6px 8px', fontWeight: 700 }}>
                          {studentName}
                        </td>
                        <td style={{ border: '1px solid #334155', padding: '6px 8px' }}>
                          {fatherName}
                        </td>
                        <td style={{ border: '1px solid #334155', padding: '6px', textAlign: 'center', fontFamily: 'monospace', fontWeight: 700 }}>
                          {formOrExamRoll}
                        </td>
                        <td style={{ border: '1px solid #334155', padding: '6px', textAlign: 'center', fontWeight: 700 }}>
                          {scoreDisplay}
                        </td>
                        <td style={{ border: '1px solid #334155', padding: '6px', textAlign: 'center', fontSize: '11px' }}>
                          {remarkText}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>

            {includeAuditProof && (
              <div style={{ marginTop: '6px', fontSize: '9.5px', color: '#64748b', fontFamily: 'monospace' }}>
                Run: {run.runNo} | Algo: {run.algorithmVersion || run.runType} | SHA-256: {run.resultHash.slice(0, 24)}
              </div>
            )}
          </div>

          {/* BOTTOM: 3-Column Admission Committee Signatories */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '1fr 1fr 1fr',
              gap: '24px',
              alignItems: 'end',
              paddingTop: '28px',
              fontSize: '11.5px',
              color: '#0f172a',
            }}
          >
            <div style={{ textAlign: 'center' }}>
              <div style={{ height: '30px' }} />
              <div style={{ borderTop: '1px solid #1e293b', paddingTop: '5px', fontWeight: 700 }}>
                {isBn ? 'সদস্য/শ্রেণি শিক্ষক' : 'Member / Class Teacher'}
              </div>
              <div style={{ fontSize: '11px', color: '#334155' }}>
                {isBn ? 'ভর্তি কমিটি' : 'Admission Committee'}
              </div>
            </div>

            <div style={{ textAlign: 'center' }}>
              <div style={{ height: '30px' }} />
              <div style={{ borderTop: '1px solid #1e293b', paddingTop: '5px', fontWeight: 700 }}>
                {isBn ? 'আহ্বায়ক' : 'Convener'}
              </div>
              <div style={{ fontSize: '11px', color: '#334155' }}>
                {isBn ? 'ভর্তি কমিটি' : 'Admission Committee'}
              </div>
            </div>

            <div style={{ textAlign: 'center' }}>
              <div style={{ height: '30px', display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }}>
                {head.signature ? (
                  <img
                    src={head.signature}
                    alt="Head Signature"
                    style={{ maxHeight: '28px', objectFit: 'contain', marginBottom: '2px' }}
                  />
                ) : null}
              </div>
              <div style={{ borderTop: '1px solid #1e293b', paddingTop: '5px', fontWeight: 700 }}>
                {isBn ? 'সদস্য সচিব/প্রধান শিক্ষক' : 'Member Secretary / Head Teacher'}
              </div>
              <div style={{ fontSize: '11px', color: '#334155' }}>{instName}</div>
            </div>
          </div>
        </div>
      );
    });
  });

  return exportReactElementToPdf(
    <div>{renderedPages}</div>,
    `admission_result_${run.runNo}.pdf`,
    'portrait'
  );
}

export async function exportFinalAdmissionSummaryPdf(params: {
  institution?: Institution | null;
  staff?: StaffMember[] | null;
  campaign: AdmissionCampaign;
  seatPools: AdmissionSeatPool[];
  conversions: AdmissionConversion[];
  applicantMap: Map<string, AdmissionApplicant>;
  applicationMap: Map<string, AdmissionApplication>;
  isBn: boolean;
}): Promise<boolean> {
  const { institution, staff, campaign, seatPools, conversions, applicantMap, applicationMap, isBn } = params;
  const totalCap = seatPools.reduce((s, p) => s + p.totalCapacity, 0);
  const totalConf = seatPools.reduce((s, p) => s + p.confirmedCount, 0);
  const totalRes = seatPools.reduce((s, p) => s + p.reservedCount, 0);
  const totalFree = seatPools.reduce((s, p) => s + computeFreeSeats(p), 0);

  const rows = conversions.map((c, idx) => {
    const ap = applicantMap.get(c.applicantId);
    const app = applicationMap.get(c.applicationId);
    return [
      isBn ? toBengaliNumber(idx + 1) : idx + 1,
      app?.applicationNo || c.applicationId,
      c.publicStudentId,
      isBn ? toBengaliNumber(c.classRoll) : c.classRoll,
      isBn ? ap?.nameBn || ap?.name || '-' : ap?.name || ap?.nameBn || '-',
      c.selectionRoute,
      c.convertedAt.slice(0, 10),
    ];
  });

  return exportInstitutionalTablePdf({
    institution,
    staff,
    isBn,
    orientation: 'landscape',
    title: isBn
      ? `চূড়ান্ত ভর্তি নিবন্ধন ও আসন সারসংক্ষেপ — ${campaign.titleBn}`
      : `Final Admission Register & Vacancy Summary — ${campaign.titleEn}`,
    subtitle: isBn
      ? `মোট আসন: ${toBengaliNumber(totalCap)} | চূড়ান্ত ভর্তি: ${toBengaliNumber(totalConf)} | সংরক্ষিত: ${toBengaliNumber(totalRes)} | খালি: ${toBengaliNumber(totalFree)}`
      : `Capacity: ${totalCap} | Confirmed: ${totalConf} | Reserved: ${totalRes} | Free: ${totalFree}`,
    columns: [
      { header: isBn ? 'ক্রম' : 'SL', align: 'center', width: '44px' },
      { header: isBn ? 'আবেদন নম্বর' : 'App No', width: '115px' },
      { header: isBn ? 'শিক্ষার্থী আইডি' : 'Student ID', align: 'center', width: '100px' },
      { header: isBn ? 'শ্রেণি রোল' : 'Class Roll', align: 'center', width: '80px' },
      { header: isBn ? 'শিক্ষার্থীর নাম' : 'Student Name' },
      { header: isBn ? 'নির্বাচন পথ' : 'Selection Route', align: 'center', width: '110px' },
      { header: isBn ? 'ভর্তির তারিখ' : 'Admitted Date', align: 'center', width: '100px' },
    ],
    rows,
    filename: `final_admission_register_${campaign.code}.pdf`,
  });
}

/**
 * Admission Test Seating Plan & Invigilator Attendance Sheet PDF (A4 Landscape).
 */
export async function exportAdmissionExamAttendanceSheetPdf(params: {
  institution?: Institution | null;
  staff?: StaffMember[] | null;
  campaign: AdmissionCampaign;
  plan: AdmissionTestPlan;
  entries: AdmissionTestEntry[];
  applicantMap: Map<string, AdmissionApplicant>;
  applicationMap: Map<string, AdmissionApplication>;
  isBn: boolean;
}): Promise<boolean> {
  const { institution, staff, campaign, plan, entries, applicantMap, applicationMap, isBn } = params;
  const sorted = [...entries].sort((a, b) => a.admissionExamRoll.localeCompare(b.admissionExamRoll));

  const rows = sorted.map((e, idx) => {
    const ap = applicantMap.get(e.applicantId);
    const app = applicationMap.get(e.applicationId);
    return [
      isBn ? toBengaliNumber(idx + 1) : idx + 1,
      e.admissionExamRoll,
      app?.applicationNo || '-',
      isBn ? ap?.nameBn || ap?.name || '-' : ap?.name || ap?.nameBn || '-',
      isBn ? ap?.fatherNameBn || ap?.fatherName || '-' : ap?.fatherName || ap?.fatherNameBn || '-',
      e.roomName ? `${e.roomName}${e.seatNumber ? ` (${e.seatNumber})` : ''}` : '-',
      '',
    ];
  });

  return exportInstitutionalTablePdf({
    institution,
    staff,
    isBn,
    orientation: 'landscape',
    title: isBn
      ? `ভর্তি পরীক্ষার আসন বিন্যাস ও উপস্থিতি শিট — ${plan.titleBn}`
      : `Admission Test Seating Plan & Attendance Sheet — ${plan.titleEn}`,
    subtitle: [
      isBn ? `শ্রেণি: ${campaign.classLabelBn || campaign.classLabel}` : `Class: ${campaign.classLabel}`,
      isBn ? `তারিখ: ${toBengaliNumber(plan.examDate)}` : `Date: ${plan.examDate}`,
      `${plan.startTime}–${plan.endTime}`,
      plan.venue ? (isBn ? `কেন্দ্র: ${plan.venue}` : `Venue: ${plan.venue}`) : undefined,
    ]
      .filter(Boolean)
      .join(' | '),
    columns: [
      { header: isBn ? 'ক্রম' : 'SL', align: 'center', width: '40px' },
      { header: isBn ? 'পরীক্ষার রোল' : 'Exam Roll', align: 'center', width: '105px' },
      { header: isBn ? 'আবেদন নং' : 'App No', align: 'center', width: '100px' },
      { header: isBn ? 'পরীক্ষার্থীর নাম' : 'Candidate Name' },
      { header: isBn ? 'পিতার নাম' : "Father's Name" },
      { header: isBn ? 'কক্ষ ও আসন' : 'Room / Seat', align: 'center', width: '130px' },
      { header: isBn ? 'স্বাক্ষর / উপস্থিতি' : 'Candidate Signature', align: 'center', width: '130px' },
    ],
    rows,
    filename: `admission_exam_attendance_${campaign.code}.pdf`,
  });
}

/**
 * Individual Final Admission Confirmation & Authorized Fee Receipt PDF (A4 Portrait).
 * Reflects only actual committed Student ID, Class Roll, placement, and authorized payment/waiver.
 */
export async function exportAdmissionConfirmationPdf(params: {
  institution?: Institution | null;
  staff?: StaffMember[] | null;
  campaign: AdmissionCampaign;
  application: AdmissionApplication;
  applicant: AdmissionApplicant;
  conversion: AdmissionConversion;
  classLabel?: string;
  sectionLabel?: string;
  groupLabel?: string;
  sessionLabel?: string;
  isBn: boolean;
}): Promise<boolean> {
  const {
    institution,
    staff,
    campaign,
    application,
    applicant,
    conversion,
    classLabel,
    sectionLabel,
    groupLabel,
    sessionLabel,
    isBn,
  } = params;
  const head = resolveHeadmasterSignatory(institution, staff, isBn);
  const instName = isBn
    ? institution?.nameBn || institution?.name || 'শিক্ষা প্রতিষ্ঠান'
    : institution?.name || institution?.nameBn || 'Educational Institution';
  const addr = formatInstitutionAddressLine(institution, isBn);

  const feeMajor =
    typeof conversion.admissionFeeAmountMinor === 'number' && conversion.admissionFeeAmountMinor > 0
      ? Math.round(conversion.admissionFeeAmountMinor / 100)
      : 0;
  const feeDisplay =
    feeMajor > 0
      ? isBn
        ? `৳ ${toBengaliNumber(feeMajor)} (${conversion.paymentMethod || 'নগদ'}${conversion.transactionNo ? `, রসিদ/ট্রানজেকশন: ${conversion.transactionNo}` : ''})`
        : `BDT ${feeMajor} (${conversion.paymentMethod || 'Cash'}${conversion.transactionNo ? `, Ref: ${conversion.transactionNo}` : ''})`
      : conversion.waiverReason
        ? isBn
          ? `মওকুফকৃত (${conversion.waiverReason})`
          : `Waived (${conversion.waiverReason})`
        : isBn
          ? 'কোনো ভর্তি ফি রেকর্ড করা হয়নি'
          : 'No admission fee recorded';

  const doc = (
    <div
      data-pdf-page="true"
      style={{
        width: '794px',
        height: '1123px',
        padding: '40px 48px',
        boxSizing: 'border-box',
        backgroundColor: '#ffffff',
        color: '#0f172a',
        fontFamily: "'Noto Serif Bengali', 'Hind Siliguri', system-ui, sans-serif",
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', borderBottom: '2px solid #0f172a', paddingBottom: '12px', marginBottom: '22px' }}>
        <div style={{ width: '68px' }}>
          {institution?.logoUrl && (
            <img src={institution.logoUrl} alt="Logo" style={{ width: '56px', height: '56px', objectFit: 'contain' }} />
          )}
        </div>
        <div style={{ flex: 1, textAlign: 'center' }}>
          <div style={{ fontSize: '21px', fontWeight: 800 }}>{instName}</div>
          {addr && <div style={{ fontSize: '12px', color: '#334155', marginTop: '2px' }}>{addr}</div>}
          <div style={{ fontSize: '15px', fontWeight: 700, marginTop: '6px', color: '#065f46' }}>
            {isBn ? 'চূড়ান্ত ভর্তি নিশ্চিতকরণ সনদ ও রসিদ' : 'Final Admission Confirmation Certificate'}
          </div>
        </div>
        <div style={{ width: '68px', textAlign: 'right' }}>
          {(applicant.photo || applicant.photoUrl) && (
            <img
              src={applicant.photo || applicant.photoUrl}
              alt="Student"
              style={{ width: '56px', height: '70px', objectFit: 'cover', border: '1px solid #cbd5e1', borderRadius: '4px' }}
            />
          )}
        </div>
      </div>

      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px', marginBottom: '20px' }}>
        <tbody>
          {[
            [isBn ? 'শিক্ষার্থী আইডি (Student ID)' : 'Student ID', conversion.publicStudentId],
            [isBn ? 'শ্রেণি রোল (Class Roll)' : 'Class Roll', isBn ? toBengaliNumber(conversion.classRoll) : conversion.classRoll],
            [isBn ? 'আবেদন নম্বর' : 'Application No', application.applicationNo],
            [isBn ? 'শিক্ষার্থীর নাম (বাংলা)' : 'Student Name (Bangla)', applicant.nameBn || '-'],
            [isBn ? 'শিক্ষার্থীর নাম (ইংরেজি)' : 'Student Name (English)', applicant.name || '-'],
            [isBn ? 'পিতার নাম' : "Father's Name", (isBn ? applicant.fatherNameBn : applicant.fatherName) || applicant.fatherName || applicant.fatherNameBn || '-'],
            [isBn ? 'মাতার নাম' : "Mother's Name", (isBn ? applicant.motherNameBn : applicant.motherName) || applicant.motherName || applicant.motherNameBn || '-'],
            [
              isBn ? 'ভর্তিকৃত শ্রেণি ও শিক্ষাবর্ষ' : 'Admitted Class & Session',
              [
                classLabel || (isBn ? campaign.classLabelBn || campaign.classLabel : campaign.classLabel),
                groupLabel ? `(${groupLabel})` : '',
                sectionLabel ? `${isBn ? 'শাখা' : 'Sec'}: ${sectionLabel}` : '',
                `— ${isBn ? toBengaliNumber(sessionLabel || campaign.sessionLabel) : sessionLabel || campaign.sessionLabel}`,
              ]
                .filter(Boolean)
                .join(' '),
            ],
            [isBn ? 'ভর্তির তারিখ' : 'Admission Date', isBn ? toBengaliNumber(conversion.convertedAt.slice(0, 10)) : conversion.convertedAt.slice(0, 10)],
            [isBn ? 'ভর্তি ফি ও পেমেন্ট তথ্য' : 'Admission Fee & Payment', feeDisplay],
          ].map(([k, v], idx) => (
            <tr key={idx}>
              <td style={{ border: '1px solid #94a3b8', padding: '8px 10px', fontWeight: 700, backgroundColor: '#f8fafc', width: '38%' }}>{k}</td>
              <td style={{ border: '1px solid #94a3b8', padding: '8px 10px', fontWeight: idx < 2 ? 700 : 400 }}>{v}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: '72px', fontSize: '12px' }}>
        <div style={{ borderTop: '1px solid #334155', paddingTop: '6px', minWidth: '170px', textAlign: 'center' }}>
          {isBn ? 'ভর্তি শাখার কর্মকর্তা' : 'Admission Officer'}
        </div>
        <div style={{ textAlign: 'center', minWidth: '180px' }}>
          {head.signature && (
            <img src={head.signature} alt="Signature" style={{ height: '32px', objectFit: 'contain', margin: '0 auto 4px auto', display: 'block' }} />
          )}
          <div style={{ borderTop: '1px solid #0f172a', paddingTop: '6px', fontWeight: 700 }}>
            {head.name || head.title}
          </div>
          {head.name && <div style={{ fontSize: '11px', color: '#475569' }}>{head.title}</div>}
        </div>
      </div>
    </div>
  );

  return exportReactElementToPdf(doc, `admission_confirmation_${conversion.publicStudentId}.pdf`, 'portrait');
}

export function exportAdmissionApplicationsExcel(params: {
  campaign: AdmissionCampaign;
  applications: AdmissionApplication[];
  applicantMap: Map<string, AdmissionApplicant>;
  offers: AdmissionOffer[];
  conversions: AdmissionConversion[];
  isBn: boolean;
}): void {
  const { campaign, applications, applicantMap, offers, conversions, isBn } = params;
  const offerByApp = new Map(offers.map((o) => [o.applicationId, o]));
  const convByApp = new Map(conversions.map((c) => [c.applicationId, c]));

  const headers = isBn
    ? [
        'আবেদন নম্বর',
        'শিক্ষার্থীর নাম (বাংলা)',
        'শিক্ষার্থীর নাম (ইংরেজি)',
        'জন্ম নিবন্ধন নম্বর',
        'জন্ম তারিখ',
        'পিতার নাম',
        'অভিভাবকের মোবাইল',
        'কোটা',
        'নির্বাচন পথ',
        'অবস্থা',
        'অফার নম্বর',
        'শিক্ষার্থী আইডি',
        'শ্রেণি রোল',
      ]
    : [
        'Application No',
        'Student Name (Bangla)',
        'Student Name (English)',
        'Birth Registration No',
        'Date of Birth',
        "Father's Name",
        'Guardian Mobile',
        'Quota',
        'Selection Route',
        'Status',
        'Offer No',
        'Student ID',
        'Class Roll',
      ];

  const dataRows = applications.map((app) => {
    const ap = applicantMap.get(app.applicantId);
    const ofr = offerByApp.get(app.id);
    const conv = convByApp.get(app.id);
    return [
      app.applicationNo,
      ap?.nameBn || '',
      ap?.name || '',
      ap?.birthRegistrationNo || '',
      ap?.dateOfBirth || '',
      (isBn ? ap?.fatherNameBn : ap?.fatherName) || ap?.fatherName || ap?.fatherNameBn || '',
      ap?.fatherMobile || ap?.guardianMobile || '',
      app.quotaCode,
      app.assignedRoute,
      app.status,
      ofr?.offerNo || '',
      conv?.publicStudentId || '',
      conv?.classRoll || '',
    ];
  });

  const ws = XLSX.utils.aoa_to_sheet([headers, ...dataRows]);
  ws['!cols'] = headers.map((h, idx) => ({
    wch: Math.max(16, h.length + 4),
    ...([0, 3, 6, 10, 11, 12].includes(idx) ? { z: '@' } : {}),
  }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, isBn ? 'ভর্তি_আবেদন' : 'Admissions');
  XLSX.writeFile(wb, `biddalok_admissions_${campaign.code}.xlsx`);
}

/**
 * Downloads the code-native 2-page Official Admission Form PDF (immediately usable after save/import).
 * Automatically applies institution-scoped saved Form Design Settings.
 */
export async function exportOfficialAdmissionFormPdf(
  params: AdmissionOfficialDocumentProps
): Promise<boolean> {
  const design = params.design
    ? params.design
    : await loadSavedAdmissionFormDesign(params.institution?.id, 'admission_form');
  return exportReactElementToPdf(
    <AdmissionFormDocument {...params} design={design} />,
    `admission_form_${params.application.applicationNo}.pdf`,
    'portrait'
  );
}

/**
 * Downloads the code-native 1-page Detachable Admit Card + Admission Confirmation PDF.
 */
export async function exportDetachableAdmitConfirmationPdf(
  params: AdmissionOfficialDocumentProps
): Promise<boolean> {
  const design = params.design
    ? params.design
    : await loadSavedAdmissionFormDesign(params.institution?.id, 'detachable_sheet');
  return exportReactElementToPdf(
    <AdmissionDetachableSheetDocument {...params} design={design} />,
    `admit_confirmation_${params.application.applicationNo}.pdf`,
    'portrait'
  );
}

/**
 * Downloads the complete 3-page Admission Document Packet (2-page Form + 1-page Detachable Sheet).
 */
export async function exportCompleteAdmissionPacketPdf(
  params: AdmissionOfficialDocumentProps
): Promise<boolean> {
  const formDesign = params.design
    ? params.design
    : await loadSavedAdmissionFormDesign(params.institution?.id, 'admission_form');
  const detachableDesign = params.design
    ? params.design
    : await loadSavedAdmissionFormDesign(params.institution?.id, 'detachable_sheet');
  return exportReactElementToPdf(
    <div>
      <AdmissionFormDocument {...params} design={formDesign} />
      <AdmissionDetachableSheetDocument {...params} design={detachableDesign} />
    </div>,
    `complete_admission_packet_${params.application.applicationNo}.pdf`,
    'portrait'
  );
}

