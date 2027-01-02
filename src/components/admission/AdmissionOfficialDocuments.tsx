/**
 * Code-Native, Pixel-Faithful Official Admission Documents for Biddalok Universal Admission Studio.
 *
 * Reconstructs from scratch (zero embedded/rasterized reference PDFs or hard-coded school data):
 *  1. `AdmissionFormDocument` — 2-page A4 Admission Application Form matching reference geometry,
 *     section hierarchy, 17-digit BRN/NID/Account grids, DD-MM-YYYY DOB boxes, 11-digit mobile boxes,
 *     Permanent/Present Address tables, Previous Education & Siblings, HSP-MIS Stipend, Fees,
 *     Undertaking, Attachment Checklist, 3-item Document Verification Report, and Office-Use section.
 *     Automatically appends a labeled continuation page if siblings exceed standard 2-row capacity.
 *  2. `AdmissionDetachableSheetDocument` — 1-page A4 Detachable Admit Card (top half) +
 *     cutting line + Admission Confirmation (bottom half), enforcing strict lifecycle guards:
 *       - Never fabricates an exam admit card for non-exam routes (lottery / central / direct).
 *       - Never fabricates a confirmed roll / Student ID / payment / signature before authoritative conversion.
 *
 * Both preview and PDF export render the exact same React components and `AdmissionFormDesignSettings`.
 */

import React from 'react';
import {
  AdmissionApplicant,
  AdmissionApplication,
  AdmissionCampaign,
  AdmissionConversion,
  AdmissionDocumentCheck,
  AdmissionFormDesignSettings,
  AdmissionFormFontFamily,
  AdmissionSelectionEntry,
  AdmissionTestEntry,
  AdmissionTestPlan,
  DEFAULT_ADMISSION_FORM_DESIGN_SETTINGS,
  Institution,
  StaffMember,
  sanitizeAdmissionFormDesignSettings,
} from '../../types';
import { toBengaliNumber } from '../../utils/bengaliUtils';
import { formatInstitutionAddressLine, resolveHeadmasterSignatory } from '../../utils/institutionalPrintPdf';

const FONT_STACK_MAP: Record<AdmissionFormFontFamily, string> = {
  noto_serif_bengali: "'Noto Serif Bengali', 'Hind Siliguri', system-ui, sans-serif",
  hind_siliguri: "'Hind Siliguri', 'Noto Serif Bengali', system-ui, sans-serif",
  system: "system-ui, -apple-system, 'Segoe UI', 'Noto Serif Bengali', sans-serif",
};

export interface AdmissionOfficialDocumentProps {
  institution?: Institution | null;
  staff?: StaffMember[] | null;
  campaign: AdmissionCampaign;
  application: AdmissionApplication;
  applicant: AdmissionApplicant;
  documentChecks?: AdmissionDocumentCheck[];
  testPlan?: AdmissionTestPlan | null;
  testEntry?: AdmissionTestEntry | null;
  selectionEntry?: AdmissionSelectionEntry | null;
  conversion?: AdmissionConversion | null;
  /** Optional confirmed Student eSIF/section/roll metadata if conversion exists */
  confirmedStudentMeta?: {
    className?: string;
    sectionName?: string;
    classRoll?: string;
    publicStudentId?: string;
    esifNo?: string;
    paidAmountMajor?: string;
    receiptNo?: string;
    paymentMethod?: string;
  } | null;
  design?: Partial<AdmissionFormDesignSettings> | null;
  isBn?: boolean;
}

function normDigits(v?: string | number | null): string {
  if (v === undefined || v === null) return '';
  return String(v)
    .replace(/[০-৯]/g, (d) => String('০১২৩৪৫৬৭৮৯'.indexOf(d)))
    .replace(/\D/g, '');
}

function formatDateDmyDigits(raw?: string): string[] {
  if (!raw) return ['', '', '', '', '', '', '', ''];
  const clean = raw.trim();
  let dd = '';
  let mm = '';
  let yyyy = '';
  const iso = clean.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  const dmy = clean.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
  if (iso) {
    yyyy = iso[1];
    mm = iso[2].padStart(2, '0');
    dd = iso[3].padStart(2, '0');
  } else if (dmy) {
    dd = dmy[1].padStart(2, '0');
    mm = dmy[2].padStart(2, '0');
    yyyy = dmy[3];
  }
  const combined = `${dd}${mm}${yyyy}`;
  return Array.from({ length: 8 }, (_, i) => combined[i] || '');
}

function formatDateBn(raw?: string): string {
  if (!raw) return '';
  const d = formatDateDmyDigits(raw);
  if (!d[0]) return raw;
  return `${toBengaliNumber(d.slice(0, 2).join(''))}/${toBengaliNumber(d.slice(2, 4).join(''))}/${toBengaliNumber(d.slice(4, 8).join(''))}`;
}

function CheckMark({
  checked,
  label,
  design,
}: {
  checked: boolean;
  label: string;
  design: AdmissionFormDesignSettings;
}) {
  const radius = design.checkboxStyle === 'rounded' ? '3px' : '0px';
  const filledBg = checked && design.checkboxStyle === 'filled' ? design.headerAccentColor : '#ffffff';
  const tickColor = checked && design.checkboxStyle === 'filled' ? design.headerTextColor : '#0f172a';
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '3px', marginRight: '8px', whiteSpace: 'nowrap' }}>
      <span
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: '10px',
          height: '10px',
          border: `1px solid ${design.borderColor}`,
          borderRadius: radius,
          backgroundColor: filledBg,
          color: tickColor,
          fontSize: '8.5px',
          fontWeight: 700,
          lineHeight: 1,
          flexShrink: 0,
        }}
      >
        {checked ? '✓' : ''}
      </span>
      <span>{label}</span>
    </span>
  );
}

function DigitBoxStrip({
  digits,
  count,
  presetPrefix,
  design,
  boxWidth = 17,
  boxHeight = 19,
}: {
  digits: string;
  count: number;
  presetPrefix?: string;
  design: AdmissionFormDesignSettings;
  boxWidth?: number;
  boxHeight?: number;
}) {
  const clean = normDigits(digits);
  const chars = Array.from({ length: count }, (_, i) => {
    if (clean[i]) return clean[i];
    if (presetPrefix && i < presetPrefix.length && !clean) return presetPrefix[i];
    return '';
  });
  const digitBorderColor = design.tableBorderColor || design.borderColor;
  return (
    <div style={{ display: 'inline-flex', flexWrap: 'nowrap', alignItems: 'center', maxWidth: '100%' }}>
      {chars.map((ch, idx) => (
        <span
          key={idx}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: `${boxWidth}px`,
            height: `${boxHeight}px`,
            borderTop: `1px solid ${digitBorderColor}`,
            borderBottom: `1px solid ${digitBorderColor}`,
            borderLeft: `1px solid ${digitBorderColor}`,
            borderRight: idx === count - 1 ? `1px solid ${digitBorderColor}` : 'none',
            fontFamily: FONT_STACK_MAP[design.valueFontFamily],
            fontSize: `${Math.min(11.5, design.valueFontSizePx)}px`,
            fontWeight: design.valueFontWeight,
            color: clean[idx] ? design.valueColor : '#64748b',
            lineHeight: 1,
            boxSizing: 'border-box',
          }}
        >
          {ch}
        </span>
      ))}
    </div>
  );
}

function SectionBar({ title, design }: { title: string; design: AdmissionFormDesignSettings }) {
  return (
    <div
      style={{
        backgroundColor: design.headerAccentColor,
        color: design.headerTextColor,
        padding: '3.5px 9px',
        fontSize: `${design.labelFontSizePx + 1.5}px`,
        fontWeight: 700,
        letterSpacing: '0.01em',
        borderRadius: `${design.cornerRadiusPx}px`,
        border: design.showSectionBorder ? `1px solid ${design.borderColor}` : 'none',
        marginTop: `${design.sectionSpacingPx}px`,
        marginBottom: '4px',
        textAlign: design.labelAlign,
      }}
    >
      {title}
    </div>
  );
}

function buildInstitutionHeaderLines(institution?: Institution | null) {
  const nameBn = institution?.nameBn || institution?.name || '';
  const addrParts = [
    institution?.postOfficeBn || institution?.postOffice
      ? `ডাকঘর: ${institution?.postOfficeBn || institution?.postOffice}`
      : '',
    institution?.upazilaBn || institution?.upazila
      ? `উপজেলা/থানা: ${institution?.upazilaBn || institution?.upazila}`
      : '',
    institution?.districtBn || institution?.district
      ? `জেলা: ${institution?.districtBn || institution?.district}`
      : '',
  ].filter(Boolean);
  const addressLine = addrParts.length > 0 ? addrParts.join(', ') : formatInstitutionAddressLine(institution, true);

  const metaParts = [
    institution?.eiin ? `EIIN: ${institution.eiin}` : '',
    institution?.mpoCode ? `MPO Code: ${institution.mpoCode}` : '',
    institution?.email ? `Email: ${institution.email}` : '',
    institution?.website ? `Web: ${institution.website}` : '',
    institution?.mobile ? `মোবাইল: ${institution.mobile}` : '',
  ].filter(Boolean);

  return {
    nameBn,
    addressLine,
    metaLine: metaParts.join(' | '),
  };
}

/**
 * 2-Page A4 Official Admission Form (`Admission Form.pdf` + `Admission Form.docx` faithful reconstruction).
 * Automatically adds Page 3 continuation sheet if siblings exceed 2 entries.
 */
export const AdmissionFormDocument: React.FC<AdmissionOfficialDocumentProps> = ({
  institution,
  staff,
  campaign,
  application,
  applicant,
  documentChecks = [],
  testEntry,
  selectionEntry,
  conversion,
  confirmedStudentMeta,
  design: rawDesign,
}) => {
  const design = sanitizeAdmissionFormDesignSettings(rawDesign || DEFAULT_ADMISSION_FORM_DESIGN_SETTINGS);
  const inst = buildInstitutionHeaderLines(institution);
  const head = resolveHeadmasterSignatory(institution, staff, true);

  const marginPx = Math.round(design.pageMarginMm * 3.78);
  const showOuterDouble = design.borderStyle === 'full';
  const showOuterSingle = design.borderStyle === 'section_only';
  const renderTableBorder = design.showTableBorder && design.borderStyle !== 'borderless';
  const cellBorder = renderTableBorder
    ? `${design.tableBorderWidthPx}px ${design.tableBorderStyle} ${design.tableBorderColor}`
    : 'none';
  const boxBorder =
    design.borderStyle !== 'borderless'
      ? `1px solid ${design.tableBorderColor || design.borderColor}`
      : '1px solid #cbd5e1';
  const cellPad = `${design.cellPaddingPx}px ${design.cellPaddingPx + 2}px`;
  const labelColPct = `${design.labelColWidthPct}%`;
  const parentHalfColPct = `${(100 - design.labelColWidthPct) / 2}%`;

  const labelStyle: React.CSSProperties = {
    fontFamily: FONT_STACK_MAP[design.labelFontFamily],
    fontSize: `${design.labelFontSizePx}px`,
    fontWeight: design.labelFontWeight,
    color: design.labelColor,
    lineHeight: design.labelLineHeight,
    textAlign: design.labelAlign,
  };

  const valueStyle: React.CSSProperties = {
    fontFamily: FONT_STACK_MAP[design.valueFontFamily],
    fontSize: `${design.valueFontSizePx}px`,
    fontWeight: design.valueFontWeight,
    color: design.valueColor,
    lineHeight: design.valueLineHeight,
    textAlign: design.valueAlign,
    wordBreak: 'break-word',
  };

  const pageShellStyle: React.CSSProperties = {
    width: '794px',
    height: '1123px',
    padding: `${marginPx}px`,
    boxSizing: 'border-box',
    backgroundColor: '#ffffff',
    color: design.labelColor,
    fontFamily: FONT_STACK_MAP[design.labelFontFamily],
    position: 'relative',
    overflow: 'hidden',
  };

  const innerFrameStyle: React.CSSProperties = {
    width: '100%',
    height: '100%',
    boxSizing: 'border-box',
    border: showOuterDouble
      ? `${Math.max(1.5, design.borderWidthPx * 1.5)}px solid ${design.borderColor}`
      : showOuterSingle
        ? `${design.borderWidthPx}px solid ${design.borderColor}`
        : 'none',
    borderRadius: `${design.cornerRadiusPx}px`,
    padding: showOuterDouble ? '3px' : '0px',
    display: 'flex',
    flexDirection: 'column',
  };

  const innerContentStyle: React.CSSProperties = {
    flex: 1,
    boxSizing: 'border-box',
    border: showOuterDouble ? `1px solid ${design.borderColor}` : 'none',
    padding: '9px 11px',
    display: 'flex',
    flexDirection: 'column',
    overflow: 'hidden',
  };

  // Resolve real applicant fields honestly (never fabricate!)
  const genderLower = (applicant.gender || '').toLowerCase();
  const religionLower = (applicant.religion || '').toLowerCase();
  const nationalityLower = (applicant.nationality || '').toLowerCase();
  const maritalLower = (applicant.maritalStatus || '').toLowerCase();
  const shiftLower = (applicant.shift || campaign.shiftLabel || '').toLowerCase();
  const versionLower = (applicant.version || '').toLowerCase();
  const disabilityLower = (applicant.disability || '').toLowerCase();
  const hasDisability = Boolean(applicant.disability && disabilityLower !== 'none' && disabilityLower !== 'নেই');
  const quotaLower = `${application.quotaCode || ''} ${applicant.quota || ''} ${applicant.minorityStatus || ''}`.toLowerCase();
  const specialCatLower = (applicant.specialCategory || '').toLowerCase();
  const stipendLower = `${applicant.stipendType || ''} ${applicant.specialFacility || ''}`.toLowerCase();

  const dobDigits = formatDateDmyDigits(applicant.dateOfBirth);
  const fatherDobParts = formatDateDmyDigits(applicant.fatherDob);
  const motherDobParts = formatDateDmyDigits(applicant.motherDob);
  const guardianDobParts = formatDateDmyDigits(applicant.guardianDob);

  const parentsStatusLower = (applicant.parentsStatus || '').toLowerCase();
  const hasVitalInfo = Boolean(parentsStatusLower);
  const fatherAlive = !parentsStatusLower.includes('only_mother') && !parentsStatusLower.includes('none') && !parentsStatusLower.includes('শুধু মাতা') && !parentsStatusLower.includes('কেউ');
  const motherAlive = !parentsStatusLower.includes('only_father') && !parentsStatusLower.includes('none') && !parentsStatusLower.includes('শুধু পিতা') && !parentsStatusLower.includes('কেউ');

  const guardianRelLower = (applicant.guardianRelation || applicant.guardianRelationId || '').toLowerCase();
  const isGuardianFather = guardianRelLower.includes('father') || guardianRelLower.includes('পিতা');
  const isGuardianMother = guardianRelLower.includes('mother') || guardianRelLower.includes('মাতা');
  const isGuardianOther = Boolean(guardianRelLower && !isGuardianFather && !isGuardianMother);

  const docCheckByType = new Map(documentChecks.map((c) => [c.documentType, c]));
  const hasDocAttached = (t: AdmissionDocumentCheck['documentType'], fieldVal?: string) => {
    const chk = docCheckByType.get(t);
    return Boolean(fieldVal || (chk && (chk.status === 'verified' || Boolean(chk.documentRef))));
  };

  // 3-item document verification report states (from applicant or checks)
  const brnVer = applicant.brnBilingualVerificationStatus || 'unverified';
  const fatherNidVer = applicant.fatherNidVerificationStatus || 'unverified';
  const motherNidVer = applicant.motherNidVerificationStatus || 'unverified';

  const siblingsList = Array.isArray(applicant.siblings) ? applicant.siblings : [];
  const page2Siblings = siblingsList.slice(0, 2);
  const overflowSiblings = siblingsList.slice(2);

  // Fee & payment values (strictly actual recorded data only — never invented!)
  const formFeeMajor =
    application.applicationFeeAmountMinor && application.applicationFeeAmountMinor > 0
      ? Math.round(application.applicationFeeAmountMinor / 100)
      : campaign.applicationFeeMinor && campaign.applicationFeeMinor > 0
        ? Math.round(campaign.applicationFeeMinor / 100)
        : 0;
  const admFeeMajor =
    campaign.admissionFeeMinor && campaign.admissionFeeMinor > 0
      ? Math.round(campaign.admissionFeeMinor / 100)
      : 0;
  const totalFeeMajor = formFeeMajor + admFeeMajor;
  const paidMajor =
    confirmedStudentMeta?.paidAmountMajor ||
    (application.applicationFeePaid && application.applicationFeeAmountMinor
      ? String(Math.round(application.applicationFeeAmountMinor / 100))
      : '');
  const payMethodLower = (confirmedStudentMeta?.paymentMethod || application.applicationPaymentMethod || '').toLowerCase();
  const receiptNo = confirmedStudentMeta?.receiptNo || application.applicationFeeReceiptNo || '';

  const photoW = design.photoSize === 'compact' ? 76 : 92;
  const photoH = design.photoSize === 'compact' ? 96 : 114;

  const confirmedRollDisplay = conversion?.classRoll || confirmedStudentMeta?.classRoll || '';
  const confirmedSectionDisplay = confirmedStudentMeta?.sectionName || campaign.sectionLabel || '';

  return (
    <div>
      {/* =========================== PAGE 1 =========================== */}
      <div data-pdf-page="true" style={pageShellStyle}>
        <div style={innerFrameStyle}>
          <div style={innerContentStyle}>
            {/* Institution Header + Photo Box */}
            <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '10px', marginBottom: '5px' }}>
              <div style={{ width: `${Math.max(66, design.logoSizePx + 8)}px`, flexShrink: 0, display: 'flex', justifyContent: 'center', paddingTop: '2px' }}>
                {institution?.logoUrl ? (
                  <img
                    src={institution.logoUrl}
                    alt="Logo"
                    style={{ width: `${design.logoSizePx}px`, height: `${design.logoSizePx}px`, objectFit: 'contain' }}
                  />
                ) : (
                  <div
                    style={{
                      width: `${design.logoSizePx}px`,
                      height: `${design.logoSizePx}px`,
                      border: `1px dashed ${design.borderColor}`,
                      borderRadius: '50%',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontSize: '8.5px',
                      color: '#64748b',
                    }}
                  >
                    লোগো
                  </div>
                )}
              </div>

              <div
                style={{
                  flex: 1,
                  textAlign: design.headerAlign,
                  minWidth: 0,
                  paddingTop: '1px',
                }}
              >
                <div
                  style={{
                    fontSize: '20.5px',
                    fontWeight: 700,
                    color: design.headerAccentColor,
                    lineHeight: 1.18,
                  }}
                >
                  {inst.nameBn || 'শিক্ষা প্রতিষ্ঠানের নাম'}
                </div>
                {inst.addressLine && (
                  <div style={{ fontSize: '9.5px', color: '#334155', marginTop: '2px' }}>{inst.addressLine}</div>
                )}
                {inst.metaLine && (
                  <div style={{ fontSize: '8.8px', color: '#475569', marginTop: '1px' }}>{inst.metaLine}</div>
                )}
                <div style={{ marginTop: '6px', textAlign: design.headerAlign }}>
                  <span
                    style={{
                      display: 'inline-block',
                      backgroundColor: design.headerAccentColor,
                      color: design.headerTextColor,
                      padding: '3.5px 28px',
                      fontSize: '13px',
                      fontWeight: 700,
                      borderRadius: `${Math.max(3, design.cornerRadiusPx)}px`,
                      letterSpacing: '0.02em',
                    }}
                  >
                    শিক্ষার্থী ভর্তি ফরম
                  </span>
                </div>
              </div>

              <div
                style={{
                  width: `${photoW}px`,
                  height: `${photoH}px`,
                  flexShrink: 0,
                  border: `1px dashed ${design.borderColor}`,
                  borderRadius: `${design.cornerRadiusPx}px`,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  textAlign: 'center',
                  padding: '3px',
                  boxSizing: 'border-box',
                  overflow: 'hidden',
                  backgroundColor: '#fafafa',
                }}
              >
                {applicant.photo ? (
                  <img
                    src={applicant.photo}
                    alt="Applicant"
                    style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                  />
                ) : (
                  <span style={{ fontSize: '8.5px', color: '#475569', lineHeight: 1.35 }}>
                    শিক্ষার্থীর
                    <br />
                    সদ্য তোলা
                    <br />
                    পাসপোর্ট সাইজ
                    <br />
                    সত্যায়িত ছবি
                    <br />
                    (২ কপি)
                  </span>
                )}
              </div>
            </div>

            {/* Top Meta Strip (Form No, Session, Class, Date / Shift, Version, Section, Roll) */}
            <table
              style={{
                width: '100%',
                borderCollapse: 'collapse',
                tableLayout: 'fixed',
                marginBottom: '3px',
                ...labelStyle,
              }}
            >
              <tbody>
                <tr>
                  <td style={{ border: cellBorder, padding: cellPad, width: '25%' }}>
                    <span>ফরম নং: </span>
                    <span style={valueStyle}>{application.applicationNo}</span>
                  </td>
                  <td style={{ border: cellBorder, padding: cellPad, width: '21%' }}>
                    <span>শিক্ষাবর্ষ: </span>
                    <span style={valueStyle}>
                      {toBengaliNumber(campaign.sessionLabel || campaign.admissionYearLabel)}
                    </span>
                  </td>
                  <td style={{ border: cellBorder, padding: cellPad, width: '27%' }}>
                    <span>ভর্তিচ্ছু শ্রেণি: </span>
                    <span style={valueStyle}>{campaign.classLabelBn || campaign.classLabel}</span>
                  </td>
                  <td style={{ border: cellBorder, padding: cellPad, width: '27%' }}>
                    <span>আবেদনের তারিখ: </span>
                    <span style={valueStyle}>{formatDateBn(application.applicationDate)}</span>
                  </td>
                </tr>
                <tr>
                  <td colSpan={2} style={{ border: cellBorder, padding: cellPad }}>
                    <span style={{ fontWeight: 700, marginRight: '5px' }}>শিফট:</span>
                    <CheckMark
                      checked={shiftLower.includes('morning') || shiftLower.includes('প্রভাতী')}
                      label="প্রভাতী (Morning)"
                      design={design}
                    />
                    <CheckMark
                      checked={shiftLower.includes('day') || shiftLower.includes('দিবা')}
                      label="দিবা (Day)"
                      design={design}
                    />
                  </td>
                  <td style={{ border: cellBorder, padding: cellPad }}>
                    <span style={{ fontWeight: 700, marginRight: '5px' }}>ভার্সন:</span>
                    <CheckMark
                      checked={versionLower.includes('bangla') || versionLower.includes('বাংলা')}
                      label="বাংলা"
                      design={design}
                    />
                    <CheckMark
                      checked={versionLower.includes('english') || versionLower.includes('ইংরেজি')}
                      label="ইংরেজি"
                      design={design}
                    />
                  </td>
                  <td style={{ border: cellBorder, padding: cellPad }}>
                    <span>শাখা: </span>
                    <span style={valueStyle}>{confirmedSectionDisplay || '..........'}</span>
                    <span style={{ marginLeft: '6px' }}>রোল: </span>
                    <span style={valueStyle}>
                      {confirmedRollDisplay ? toBengaliNumber(confirmedRollDisplay) : '..........'}
                    </span>
                  </td>
                </tr>
              </tbody>
            </table>

            {/* SECTION 1: Student Basic & Personal Info */}
            <SectionBar title="১. শিক্ষার্থীর মৌলিক ও ব্যক্তিগত তথ্য" design={design} />

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px', marginBottom: '4px' }}>
              <div>
                <div style={{ ...labelStyle, fontWeight: 700, marginBottom: '2px' }}>
                  শিক্ষার্থীর নাম (বাংলায়) <span style={{ color: '#dc2626' }}>*</span>
                </div>
                <div
                  style={{
                    border: boxBorder,
                    minHeight: `${Math.max(21, design.rowHeightPx)}px`,
                    padding: '2px 6px',
                    display: 'flex',
                    alignItems: 'center',
                    ...valueStyle,
                  }}
                >
                  {applicant.nameBn || ''}
                </div>
              </div>
              <div>
                <div style={{ ...labelStyle, fontWeight: 700, marginBottom: '2px' }}>
                  শিক্ষার্থীর নাম (ইংরেজি বড় অক্ষরে) <span style={{ color: '#dc2626' }}>*</span>
                </div>
                <div
                  style={{
                    border: boxBorder,
                    minHeight: `${Math.max(21, design.rowHeightPx)}px`,
                    padding: '2px 6px',
                    display: 'flex',
                    alignItems: 'center',
                    textTransform: 'uppercase',
                    ...valueStyle,
                  }}
                >
                  {applicant.name || ''}
                </div>
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', gap: '8px', marginBottom: '4px' }}>
              <div>
                <div style={{ ...labelStyle, fontWeight: 700, marginBottom: '2px' }}>
                  অনলাইন জন্ম নিবন্ধন নম্বর (১৭ ডিজিট) <span style={{ color: '#dc2626' }}>*</span>
                </div>
                <DigitBoxStrip
                  digits={applicant.birthRegistrationNo || ''}
                  count={17}
                  design={design}
                  boxWidth={19}
                  boxHeight={19}
                />
              </div>
              <div>
                <div style={{ ...labelStyle, fontWeight: 700, marginBottom: '2px' }}>
                  জন্ম তারিখ (দিন-মাস-বছর) <span style={{ color: '#dc2626' }}>*</span>
                </div>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: '3px' }}>
                  <DigitBoxStrip digits={dobDigits.slice(0, 2).join('')} count={2} design={design} boxWidth={19} boxHeight={19} />
                  <span>-</span>
                  <DigitBoxStrip digits={dobDigits.slice(2, 4).join('')} count={2} design={design} boxWidth={19} boxHeight={19} />
                  <span>-</span>
                  <DigitBoxStrip digits={dobDigits.slice(4, 8).join('')} count={4} design={design} boxWidth={19} boxHeight={19} />
                </div>
              </div>
            </div>

            {/* Gender, Religion, Nationality */}
            <div style={{ ...labelStyle, display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: '4px', marginBottom: '2.5px' }}>
              <div>
                <strong>লিঙ্গ <span style={{ color: '#dc2626' }}>*</span></strong>{' '}
                <CheckMark checked={genderLower === 'male' || genderLower === 'ছেলে'} label="ছেলে" design={design} />
                <CheckMark checked={genderLower === 'female' || genderLower === 'মেয়ে' || genderLower === 'মেয়ে'} label="মেয়ে" design={design} />
                <CheckMark checked={genderLower === 'other' || genderLower === 'third' || genderLower.includes('তৃতীয়')} label="তৃতীয় লিঙ্গ" design={design} />
              </div>
              <div>
                <strong>ধর্ম <span style={{ color: '#dc2626' }}>*</span></strong>{' '}
                <CheckMark checked={religionLower.includes('islam') || religionLower.includes('ইসলাম')} label="ইসলাম" design={design} />
                <CheckMark checked={religionLower.includes('hindu') || religionLower.includes('হিন্দু')} label="হিন্দু" design={design} />
                <CheckMark checked={religionLower.includes('buddh') || religionLower.includes('বৌদ্ধ')} label="বৌদ্ধ" design={design} />
                <CheckMark checked={religionLower.includes('christ') || religionLower.includes('খ্রিস্টান')} label="খ্রিস্টান" design={design} />
              </div>
              <div>
                <strong>জাতীয়তা:</strong>{' '}
                <CheckMark checked={nationalityLower.includes('bangla') || nationalityLower.includes('বাংলাদেশ')} label="বাংলাদেশি" design={design} />
                <CheckMark
                  checked={Boolean(nationalityLower && !nationalityLower.includes('bangla') && !nationalityLower.includes('বাংলাদেশ'))}
                  label={
                    nationalityLower && !nationalityLower.includes('bangla') && !nationalityLower.includes('বাংলাদেশ')
                      ? applicant.nationality || ''
                      : '________'
                  }
                  design={design}
                />
              </div>
            </div>

            {/* Marital Status & Special Category */}
            <div style={{ ...labelStyle, display: 'flex', flexWrap: 'wrap', gap: '8px', marginBottom: '2.5px' }}>
              <div>
                <strong>বৈবাহিক অবস্থা:</strong>{' '}
                <CheckMark checked={maritalLower === 'unmarried' || maritalLower === 'অবিবাহিত'} label="অবিবাহিত" design={design} />
                <CheckMark checked={maritalLower === 'married' || maritalLower === 'বিবাহিত'} label="বিবাহিত" design={design} />
              </div>
              <div>
                <strong>বিশেষ ক্যাটেগরি:</strong>{' '}
                <CheckMark checked={specialCatLower.includes('working') || specialCatLower.includes('কর্মজীবী')} label="কর্মজীবী" design={design} />
                <CheckMark checked={specialCatLower.includes('landless') || specialCatLower.includes('ভূমিহীন')} label="ভূমিহীন অভিভাবক" design={design} />
                <CheckMark checked={specialCatLower.includes('freedom') || specialCatLower.includes('মুক্তিযোদ্ধা')} label="মুক্তিযোদ্ধা পোষ্য/নাতি-নাতনি" design={design} />
                <CheckMark checked={specialCatLower.includes('orphan') || specialCatLower.includes('অনাথ')} label="অনাথ" design={design} />
                <CheckMark checked={specialCatLower.includes('এতিম')} label="এতিম" design={design} />
              </div>
            </div>

            {/* Disability, Blood Group, Quota */}
            <div style={{ ...labelStyle, display: 'grid', gridTemplateColumns: '1.35fr 0.6fr 1.25fr', gap: '6px', marginBottom: '3px' }}>
              <div>
                <div><strong>শারীরিক/মানসিক প্রতিবন্ধিতা (যদি থাকে):</strong></div>
                <div>
                  <CheckMark checked={Boolean(applicant.disability && !hasDisability)} label="নেই" design={design} />
                  <CheckMark
                    checked={hasDisability}
                    label={`হ্যাঁ (ধরন: ${hasDisability ? applicant.disability : '............'})`}
                    design={design}
                  />
                  <CheckMark checked={Boolean(applicant.subornoCardNo)} label="সুবর্ণ কার্ড আছে" design={design} />
                </div>
              </div>
              <div>
                <div><strong>রক্তের গ্রুপ:</strong></div>
                <div style={{ borderBottom: `1px solid ${design.tableBorderColor || design.borderColor}`, minHeight: '15px', ...valueStyle }}>
                  {applicant.bloodGroup || ''}
                </div>
              </div>
              <div>
                <div><strong>ক্ষুদ্র নৃ-গোষ্ঠী ও বিশেষ কোটা (প্রমাণপত্রসহ)</strong></div>
                <div>
                  <CheckMark
                    checked={quotaLower.includes('tribal') || quotaLower.includes('ethnic') || quotaLower.includes('নৃ-গোষ্ঠী')}
                    label="ক্ষুদ্র নৃ-গোষ্ঠী"
                    design={design}
                  />
                  <CheckMark checked={quotaLower.includes('ff') || quotaLower.includes('freedom') || quotaLower.includes('মুক্তিযোদ্ধা')} label="মুক্তিযোদ্ধা" design={design} />
                  <CheckMark checked={quotaLower.includes('july') || quotaLower.includes('জুলাই')} label="জুলাইযোদ্ধা" design={design} />
                </div>
              </div>
            </div>

            {/* SECTION 2: Parents & Legal Guardian */}
            <SectionBar title="২. পিতা, মাতা ও আইনানুগ অভিভাবকের তথ্য" design={design} />

            <table style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed', ...labelStyle, marginBottom: '3px' }}>
              <thead>
                <tr style={{ backgroundColor: design.sectionBgColor }}>
                  <th style={{ border: cellBorder, padding: cellPad, textAlign: design.labelAlign, width: labelColPct }}>তথ্যের বিবরণ</th>
                  <th style={{ border: cellBorder, padding: cellPad, textAlign: 'center', width: parentHalfColPct }}>পিতার তথ্য (Father&apos;s Details)</th>
                  <th style={{ border: cellBorder, padding: cellPad, textAlign: 'center', width: parentHalfColPct }}>মাতার তথ্য (Mother&apos;s Details)</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td style={{ border: cellBorder, padding: cellPad, fontWeight: 700 }}>নাম (বাংলায়) <span style={{ color: '#dc2626' }}>*</span></td>
                  <td style={{ border: cellBorder, padding: cellPad, ...valueStyle }}>{applicant.fatherNameBn || ''}</td>
                  <td style={{ border: cellBorder, padding: cellPad, ...valueStyle }}>{applicant.motherNameBn || ''}</td>
                </tr>
                <tr>
                  <td style={{ border: cellBorder, padding: cellPad, fontWeight: 700 }}>নাম (ইংরেজিতে - BLOCK) <span style={{ color: '#dc2626' }}>*</span></td>
                  <td style={{ border: cellBorder, padding: cellPad, textTransform: 'uppercase', ...valueStyle }}>{applicant.fatherName || ''}</td>
                  <td style={{ border: cellBorder, padding: cellPad, textTransform: 'uppercase', ...valueStyle }}>{applicant.motherName || ''}</td>
                </tr>
                <tr>
                  <td style={{ border: cellBorder, padding: cellPad, fontWeight: 700 }}>জাতীয় পরিচয়পত্র (NID) <span style={{ color: '#dc2626' }}>*</span></td>
                  <td style={{ border: cellBorder, padding: '2px 3px', overflow: 'hidden' }}>
                    <DigitBoxStrip digits={applicant.fatherNid || ''} count={17} design={design} boxWidth={14.5} boxHeight={16} />
                  </td>
                  <td style={{ border: cellBorder, padding: '2px 3px', overflow: 'hidden' }}>
                    <DigitBoxStrip digits={applicant.motherNid || ''} count={17} design={design} boxWidth={14.5} boxHeight={16} />
                  </td>
                </tr>
                <tr>
                  <td style={{ border: cellBorder, padding: cellPad, fontWeight: 700 }}>জন্ম তারিখ (NID অনুযায়ী)</td>
                  <td style={{ border: cellBorder, padding: cellPad }}>
                    দিন: <span style={valueStyle}>{fatherDobParts.slice(0, 2).join('') || '____'}</span>{' '}
                    মাস: <span style={valueStyle}>{fatherDobParts.slice(2, 4).join('') || '____'}</span>{' '}
                    বছর: <span style={valueStyle}>{fatherDobParts.slice(4, 8).join('') || '______'}</span>
                  </td>
                  <td style={{ border: cellBorder, padding: cellPad }}>
                    দিন: <span style={valueStyle}>{motherDobParts.slice(0, 2).join('') || '____'}</span>{' '}
                    মাস: <span style={valueStyle}>{motherDobParts.slice(2, 4).join('') || '____'}</span>{' '}
                    বছর: <span style={valueStyle}>{motherDobParts.slice(4, 8).join('') || '______'}</span>
                  </td>
                </tr>
                <tr>
                  <td style={{ border: cellBorder, padding: cellPad, fontWeight: 700 }}>মোবাইল নম্বর (সচল) <span style={{ color: '#dc2626' }}>*</span></td>
                  <td style={{ border: cellBorder, padding: '2px 3px', overflow: 'hidden' }}>
                    <DigitBoxStrip digits={applicant.fatherMobile || ''} count={11} presetPrefix="01" design={design} boxWidth={18} boxHeight={16} />
                  </td>
                  <td style={{ border: cellBorder, padding: '2px 3px', overflow: 'hidden' }}>
                    <DigitBoxStrip digits={applicant.motherMobile || ''} count={11} presetPrefix="01" design={design} boxWidth={18} boxHeight={16} />
                  </td>
                </tr>
                <tr>
                  <td style={{ border: cellBorder, padding: cellPad, fontWeight: 700 }}>শিক্ষাগত যোগ্যতা</td>
                  <td style={{ border: cellBorder, padding: cellPad }}>
                    <CheckMark checked={(applicant.fatherEducation || '').includes('নিরক্ষর')} label="নিরক্ষর" design={design} />
                    <CheckMark checked={(applicant.fatherEducation || '').includes('প্রাথমিক')} label="প্রাথমিক" design={design} />
                    <CheckMark checked={(applicant.fatherEducation || '').includes('মাধ্যমিক') && !(applicant.fatherEducation || '').includes('উচ্চ')} label="মাধ্যমিক" design={design} />
                    <br />
                    <CheckMark checked={(applicant.fatherEducation || '').includes('উচ্চ')} label="উচ্চ মাধ্যমিক" design={design} />
                    <CheckMark checked={(applicant.fatherEducation || '').includes('স্নাতক') || (applicant.fatherEducation || '').toLowerCase().includes('grad')} label="স্নাতক+" design={design} />
                  </td>
                  <td style={{ border: cellBorder, padding: cellPad }}>
                    <CheckMark checked={(applicant.motherEducation || '').includes('নিরক্ষর')} label="নিরক্ষর" design={design} />
                    <CheckMark checked={(applicant.motherEducation || '').includes('প্রাথমিক')} label="প্রাথমিক" design={design} />
                    <CheckMark checked={(applicant.motherEducation || '').includes('মাধ্যমিক') && !(applicant.motherEducation || '').includes('উচ্চ')} label="মাধ্যমিক" design={design} />
                    <br />
                    <CheckMark checked={(applicant.motherEducation || '').includes('উচ্চ')} label="উচ্চ মাধ্যমিক" design={design} />
                    <CheckMark checked={(applicant.motherEducation || '').includes('স্নাতক') || (applicant.motherEducation || '').toLowerCase().includes('grad')} label="স্নাতক+" design={design} />
                  </td>
                </tr>
                <tr>
                  <td style={{ border: cellBorder, padding: cellPad, fontWeight: 700 }}>পেশা ও কর্মস্থল <span style={{ color: '#dc2626' }}>*</span></td>
                  <td style={{ border: cellBorder, padding: cellPad }}>
                    পেশা: <span style={valueStyle}>{applicant.fatherProfession || '__________'}</span>{' '}
                    (<CheckMark checked={(applicant.fatherWorkplace || '').includes('দেশ') && !(applicant.fatherWorkplace || '').includes('বিদেশ')} label="দেশ" design={design} />
                    <CheckMark checked={(applicant.fatherWorkplace || '').includes('বিদেশ') || (applicant.fatherWorkplace || '').toLowerCase().includes('abroad')} label="বিদেশ" design={design} />)
                  </td>
                  <td style={{ border: cellBorder, padding: cellPad }}>
                    পেশা:{' '}
                    <CheckMark checked={(applicant.motherProfession || '').includes('গৃহিণী') || (applicant.motherProfession || '').toLowerCase().includes('house')} label="গৃহিণী" design={design} />
                    <CheckMark
                      checked={Boolean(applicant.motherProfession && !(applicant.motherProfession || '').includes('গৃহিণী') && !(applicant.motherProfession || '').toLowerCase().includes('house'))}
                      label={`কর্মজীবী (${applicant.motherProfession && !(applicant.motherProfession || '').includes('গৃহিণী') ? applicant.motherProfession : '......'})`}
                      design={design}
                    />
                  </td>
                </tr>
                <tr>
                  <td style={{ border: cellBorder, padding: cellPad, fontWeight: 700 }}>মাসিক গড় আয় (টাকায়)</td>
                  <td style={{ border: cellBorder, padding: cellPad }}>
                    <span style={valueStyle}>{applicant.fatherIncome ? toBengaliNumber(applicant.fatherIncome) : '______________'}</span> টাকা
                  </td>
                  <td style={{ border: cellBorder, padding: cellPad }}>
                    <span style={valueStyle}>{applicant.motherIncome ? toBengaliNumber(applicant.motherIncome) : '__________'}</span> টাকা (আয় না থাকলে ০)
                  </td>
                </tr>
                <tr>
                  <td style={{ border: cellBorder, padding: cellPad, fontWeight: 700 }}>জীবিত / মৃত সংক্রান্ত তথ্য <span style={{ color: '#dc2626' }}>*</span></td>
                  <td colSpan={2} style={{ border: cellBorder, padding: cellPad }}>
                    <div>
                      <CheckMark checked={hasVitalInfo && fatherAlive && motherAlive} label="দুজনেই জীবিত" design={design} />
                      <CheckMark checked={hasVitalInfo && fatherAlive && !motherAlive} label="শুধু পিতা জীবিত" design={design} />
                      <CheckMark checked={hasVitalInfo && !fatherAlive && motherAlive} label="শুধু মাতা জীবিত" design={design} />
                      <CheckMark checked={hasVitalInfo && !fatherAlive && !motherAlive} label="কেউ জীবিত নেই" design={design} />
                    </div>
                    <div style={{ marginTop: '1.5px', fontSize: `${Math.max(8, design.labelFontSizePx - 0.5)}px`, color: '#475569' }}>
                      মৃত হলে সাল: ____________ (কারণ:{' '}
                      <CheckMark checked={false} label="স্বাভাবিক" design={design} />
                      <CheckMark checked={false} label="দুর্ঘটনা" design={design} />)
                    </div>
                  </td>
                </tr>
                <tr>
                  <td style={{ border: cellBorder, padding: cellPad, fontWeight: 700 }}>অভিভাবক নির্বাচন <span style={{ color: '#dc2626' }}>*</span><br /><span style={{ fontWeight: 400, fontSize: '7.8px' }}>(পড়ালেখার খরচ বহনকারী)</span></td>
                  <td colSpan={2} style={{ border: cellBorder, padding: cellPad }}>
                    <CheckMark checked={isGuardianFather} label="পিতা" design={design} />
                    <CheckMark checked={isGuardianMother} label="মাতা" design={design} />
                    <CheckMark checked={isGuardianOther} label="অন্যান্য অভিভাবক (পিতা-মাতা উভয়ের অবর্তমানে আপন ভাই/বোন/দাদা-দাদী/নানা-নানী)" design={design} />
                  </td>
                </tr>
                <tr>
                  <td style={{ border: cellBorder, padding: cellPad, fontWeight: 700 }}>অন্যান্য অভিভাবকের তথ্য<br /><span style={{ fontWeight: 400, fontSize: '7.8px' }}>(কেবল প্রযোজ্য ক্ষেত্রে)</span></td>
                  <td colSpan={2} style={{ border: cellBorder, padding: cellPad }}>
                    <div>
                      নাম: <span style={valueStyle}>{isGuardianOther ? applicant.guardianName || '' : '__________________________'}</span>{' '}
                      সম্পর্ক: <span style={valueStyle}>{isGuardianOther ? applicant.guardianRelation || '' : '____________'}</span>
                    </div>
                    <div style={{ marginTop: '1.5px' }}>
                      NID: <span style={valueStyle}>{isGuardianOther ? applicant.guardianNid || '' : '__________________'}</span>{' '}
                      দিন: <span style={valueStyle}>{isGuardianOther ? guardianDobParts.slice(0, 2).join('') : '__'}</span> /
                      মাস: <span style={valueStyle}>{isGuardianOther ? guardianDobParts.slice(2, 4).join('') : '__'}</span> /
                      বছর: <span style={valueStyle}>{isGuardianOther ? guardianDobParts.slice(4, 8).join('') : '____'}</span>{' '}
                      মোবাইল: <span style={valueStyle}>{isGuardianOther ? applicant.guardianMobile || '' : '____________'}</span>
                    </div>
                  </td>
                </tr>
              </tbody>
            </table>

            {/* SECTION 3: Permanent & Present Address */}
            <SectionBar title="৩. স্থায়ী ও বর্তমান ঠিকানা" design={design} />

            <table style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed', ...labelStyle }}>
              <thead>
                <tr style={{ backgroundColor: design.sectionBgColor }}>
                  <th colSpan={2} style={{ border: cellBorder, padding: cellPad, textAlign: design.labelAlign, width: '50%' }}>
                    স্থায়ী ঠিকানা (জন্ম নিবন্ধন / NID অনুযায়ী) <span style={{ color: '#dc2626' }}>*</span>
                  </th>
                  <th colSpan={2} style={{ border: cellBorder, padding: cellPad, textAlign: design.labelAlign, width: '50%' }}>
                    বর্তমান ঠিকানা (<CheckMark checked={Boolean(applicant.isAddressSame)} label="স্থায়ী ঠিকানার অনুরূপ হলে টিক দিন" design={design} />)
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td colSpan={2} style={{ border: cellBorder, padding: cellPad }}>
                    বাড়ি/হোল্ডিং নং ও পাড়া/মহল্লা: <span style={valueStyle}>{[applicant.houseNo, applicant.para].filter(Boolean).join(', ')}</span>
                  </td>
                  <td colSpan={2} style={{ border: cellBorder, padding: cellPad }}>
                    বাড়ি/হোল্ডিং নং ও পাড়া/মহল্লা:{' '}
                    <span style={valueStyle}>
                      {[applicant.presentHouseNo, applicant.presentPara].filter(Boolean).join(', ') ||
                        (applicant.isAddressSame ? [applicant.houseNo, applicant.para].filter(Boolean).join(', ') : '')}
                    </span>
                  </td>
                </tr>
                <tr>
                  <td colSpan={2} style={{ border: cellBorder, padding: cellPad }}>
                    গ্রাম / রাস্তা: <span style={valueStyle}>{applicant.villageBn || applicant.village || ''}</span>
                  </td>
                  <td colSpan={2} style={{ border: cellBorder, padding: cellPad }}>
                    গ্রাম / রাস্তা:{' '}
                    <span style={valueStyle}>
                      {applicant.presentVillageBn ||
                        applicant.presentVillage ||
                        (applicant.isAddressSame ? applicant.villageBn || applicant.village || '' : '')}
                    </span>
                  </td>
                </tr>
                <tr>
                  <td colSpan={2} style={{ border: cellBorder, padding: cellPad }}>
                    ওয়ার্ড নং: <span style={valueStyle}>{applicant.ward || ''}</span>
                  </td>
                  <td colSpan={2} style={{ border: cellBorder, padding: cellPad }}>
                    ওয়ার্ড নং:{' '}
                    <span style={valueStyle}>
                      {applicant.presentWard || (applicant.isAddressSame ? applicant.ward || '' : '')}
                    </span>
                  </td>
                </tr>
                <tr>
                  <td colSpan={2} style={{ border: cellBorder, padding: cellPad }}>
                    ডাকঘর ও কোড: <span style={valueStyle}>{[applicant.postOfficeBn || applicant.postOffice, applicant.postCode].filter(Boolean).join(' - ')}</span>
                  </td>
                  <td colSpan={2} style={{ border: cellBorder, padding: cellPad }}>
                    ডাকঘর ও কোড:{' '}
                    <span style={valueStyle}>
                      {[applicant.presentPostOfficeBn || applicant.presentPostOffice, applicant.presentPostCode]
                        .filter(Boolean)
                        .join(' - ') ||
                        (applicant.isAddressSame
                          ? [applicant.postOfficeBn || applicant.postOffice, applicant.postCode].filter(Boolean).join(' - ')
                          : '')}
                    </span>
                  </td>
                </tr>
                <tr>
                  <td style={{ border: cellBorder, padding: cellPad, width: '25%' }}>
                    ইউনিয়ন/পৌরসভা: <span style={valueStyle}>{applicant.unionBn || applicant.union || ''}</span>
                  </td>
                  <td style={{ border: cellBorder, padding: cellPad, width: '25%' }}>
                    উপজেলা: <span style={valueStyle}>{applicant.upazilaBn || applicant.upazila || ''}</span>
                  </td>
                  <td style={{ border: cellBorder, padding: cellPad, width: '25%' }}>
                    ইউনিয়ন/পৌরসভা:{' '}
                    <span style={valueStyle}>
                      {applicant.presentUnionBn ||
                        applicant.presentUnion ||
                        (applicant.isAddressSame ? applicant.unionBn || applicant.union || '' : '')}
                    </span>
                  </td>
                  <td style={{ border: cellBorder, padding: cellPad, width: '25%' }}>
                    উপজেলা:{' '}
                    <span style={valueStyle}>
                      {applicant.presentUpazilaBn ||
                        applicant.presentUpazila ||
                        (applicant.isAddressSame ? applicant.upazilaBn || applicant.upazila || '' : '')}
                    </span>
                  </td>
                </tr>
                <tr>
                  <td style={{ border: cellBorder, padding: cellPad }}>
                    জেলা: <span style={valueStyle}>{applicant.districtBn || applicant.district || ''}</span>
                  </td>
                  <td style={{ border: cellBorder, padding: cellPad }}>
                    বিভাগ: <span style={valueStyle}>{applicant.divisionBn || applicant.division || ''}</span>
                  </td>
                  <td style={{ border: cellBorder, padding: cellPad }}>
                    জেলা:{' '}
                    <span style={valueStyle}>
                      {applicant.presentDistrictBn ||
                        applicant.presentDistrict ||
                        (applicant.isAddressSame ? applicant.districtBn || applicant.district || '' : '')}
                    </span>
                  </td>
                  <td style={{ border: cellBorder, padding: cellPad }}>
                    বিভাগ:{' '}
                    <span style={valueStyle}>
                      {applicant.presentDivisionBn ||
                        applicant.presentDivision ||
                        (applicant.isAddressSame ? applicant.divisionBn || applicant.division || '' : '')}
                    </span>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* =========================== PAGE 2 =========================== */}
      <div data-pdf-page="true" style={pageShellStyle}>
        <div style={innerFrameStyle}>
          <div style={innerContentStyle}>
            {/* SECTION 4: Previous Education & Siblings */}
            <SectionBar title="৪. পূর্ববর্তী শিক্ষাগত তথ্য ও সহোদর সংক্রান্ত বিবরণ" design={design} />

            <table style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed', ...labelStyle, marginBottom: '4px' }}>
              <tbody>
                <tr>
                  <td colSpan={3} style={{ border: cellBorder, padding: cellPad, width: '62%' }}>
                    <strong>পূর্ববর্তী শিক্ষা প্রতিষ্ঠানের নাম <span style={{ color: '#dc2626' }}>*</span></strong>
                    <div style={{ minHeight: `${Math.max(15, design.rowHeightPx - 4)}px`, ...valueStyle }}>{applicant.prevSchoolName || ''}</div>
                  </td>
                  <td colSpan={2} style={{ border: cellBorder, padding: cellPad, width: '38%' }}>
                    <strong>বোর্ড / অধিদপ্তর <span style={{ color: '#dc2626' }}>*</span></strong>
                    <div style={{ marginTop: '2px' }}>
                      <CheckMark checked={(applicant.prevBoard || '').toLowerCase().includes('dpe') || (applicant.prevBoard || '').includes('ডিপিই')} label="ডিপিই (প্রাথমিক)" design={design} />
                      <CheckMark
                        checked={Boolean(applicant.prevBoard && !(applicant.prevBoard || '').toLowerCase().includes('dpe') && !(applicant.prevBoard || '').includes('ডিপিই'))}
                        label={`শিক্ষাবোর্ড: ${applicant.prevBoard && !(applicant.prevBoard || '').toLowerCase().includes('dpe') ? applicant.prevBoard : '________'}`}
                        design={design}
                      />
                    </div>
                  </td>
                </tr>
                <tr>
                  <td style={{ border: cellBorder, padding: cellPad }}>
                    উত্তীর্ণ শ্রেণি: <span style={valueStyle}>{applicant.prevClass || ''}</span>
                  </td>
                  <td style={{ border: cellBorder, padding: cellPad }}>
                    পাশের সাল: <span style={valueStyle}>{applicant.prevPassingYear ? toBengaliNumber(applicant.prevPassingYear) : '২০__'}</span>
                  </td>
                  <td style={{ border: cellBorder, padding: cellPad }}>
                    পরীক্ষার রোল: <span style={valueStyle}>{applicant.prevBoardRollNo || ''}</span>
                  </td>
                  <td style={{ border: cellBorder, padding: cellPad }}>
                    রেজি. নং: <span style={valueStyle}>{applicant.prevRegistrationNo || ''}</span>
                  </td>
                  <td style={{ border: cellBorder, padding: cellPad }}>
                    ছাড়পত্র (TC) নম্বর: <span style={valueStyle}>{applicant.prevTcNo || ''}</span>
                  </td>
                </tr>
              </tbody>
            </table>

            {design.showSiblingsSection && (
              <div style={{ marginBottom: '4px' }}>
                <div style={{ ...labelStyle, marginBottom: '3px' }}>
                  <strong>অত্র প্রতিষ্ঠানে অধ্যয়নরত সহোদর (ভাই/বোন) আছে কি?</strong>{' '}
                  <CheckMark checked={siblingsList.length === 0 && applicant.hasSiblingsInSchool === false} label="না" design={design} />
                  <CheckMark checked={siblingsList.length > 0 || applicant.hasSiblingsInSchool === true} label="হ্যাঁ (হ্যাঁ হলে, তথ্য দিন)" design={design} />
                </div>
                <table style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed', ...labelStyle }}>
                  <thead>
                    <tr style={{ backgroundColor: design.sectionBgColor }}>
                      <th style={{ border: cellBorder, padding: cellPad, width: '8%' }}>ক্রম</th>
                      <th style={{ border: cellBorder, padding: cellPad, width: '36%' }}>সহোদরের নাম</th>
                      <th style={{ border: cellBorder, padding: cellPad, width: '16%' }}>শ্রেণি</th>
                      <th style={{ border: cellBorder, padding: cellPad, width: '14%' }}>বিভাগ</th>
                      <th style={{ border: cellBorder, padding: cellPad, width: '14%' }}>শাখা</th>
                      <th style={{ border: cellBorder, padding: cellPad, width: '12%' }}>রোল</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[0, 1].map((idx) => {
                      const sib = page2Siblings[idx];
                      return (
                        <tr key={idx}>
                          <td style={{ border: cellBorder, padding: cellPad, textAlign: 'center', height: `${Math.max(19, design.rowHeightPx)}px` }}>
                            {sib ? toBengaliNumber(idx + 1) : ''}
                          </td>
                          <td style={{ border: cellBorder, padding: cellPad, ...valueStyle }}>{sib?.name || ''}</td>
                          <td style={{ border: cellBorder, padding: cellPad, ...valueStyle }}>{sib?.className || ''}</td>
                          <td style={{ border: cellBorder, padding: cellPad, ...valueStyle }}>{sib?.groupName || ''}</td>
                          <td style={{ border: cellBorder, padding: cellPad, ...valueStyle }}>{sib?.sectionName || ''}</td>
                          <td style={{ border: cellBorder, padding: cellPad, textAlign: 'center', ...valueStyle }}>{sib?.roll || ''}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {/* SECTION 5: Stipend & Financial Assistance (HSP-MIS) */}
            {design.showStipendSection && (
              <>
                <SectionBar title="৫. উপবৃত্তি ও আর্থিক সহায়তা সংক্রান্ত তথ্য (HSP-MIS / প্রধানমন্ত্রীর শিক্ষা সহায়তা ট্রাস্ট)" design={design} />
                <table style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed', ...labelStyle, marginBottom: '4px' }}>
                  <tbody>
                    <tr>
                      <td colSpan={2} style={{ border: cellBorder, padding: cellPad }}>
                        <strong>বিশেষ সুবিধার আবেদন:</strong>{' '}
                        <CheckMark checked={stipendLower.includes('none') || stipendLower.includes('প্রয়োজন নেই')} label="প্রয়োজন নেই" design={design} />
                        <CheckMark checked={stipendLower.includes('hsp') || stipendLower.includes('উপবৃত্তি')} label="সমন্বিত উপবৃত্তি (HSP)" design={design} />
                        <CheckMark checked={stipendLower.includes('free') || stipendLower.includes('বিনা')} label="বিনা বেতন (ফ্রি-স্টুডেন্টশিপ)" design={design} />
                        <CheckMark checked={stipendLower.includes('half') || stipendLower.includes('অর্ধ')} label="অর্ধ-বেতন" design={design} />
                        <CheckMark checked={stipendLower.includes('poor') || stipendLower.includes('দরিদ্র')} label="দরিদ্র তহবিল ভাতা" design={design} />
                      </td>
                    </tr>
                    <tr>
                      <td style={{ border: cellBorder, padding: cellPad, width: '46%' }}>
                        <strong>উপবৃত্তির অর্থ প্রাপক হিসাবধারী:</strong>
                        <div style={{ marginTop: '2px' }}>
                          <CheckMark checked={(applicant.paymentAccountHolderType || '').includes('father')} label="পিতার নামীয়" design={design} />
                          <CheckMark checked={(applicant.paymentAccountHolderType || '').includes('mother')} label="মাতার নামীয়" design={design} />
                          <br />
                          <CheckMark checked={(applicant.paymentAccountHolderType || '').includes('student')} label="শিক্ষার্থীর নিজ নামীয় (স্কুল ব্যাংকিং)" design={design} />
                        </div>
                      </td>
                      <td style={{ border: cellBorder, padding: cellPad, width: '54%' }}>
                        <strong>আর্থিক সেবার ধরন (টিক দিন):</strong>
                        <div style={{ marginTop: '2px' }}>
                          <CheckMark checked={(applicant.paymentAccountType || '').toLowerCase().includes('bank')} label="অনলাইন ব্যাংক / স্কুল ব্যাংকিং" design={design} />
                          <CheckMark checked={(applicant.paymentAccountType || '').toLowerCase().includes('agent')} label="এজেন্ট ব্যাংকিং" design={design} />
                          <br />
                          <CheckMark checked={(applicant.paymentAccountType || '').toLowerCase().includes('mobile') || (applicant.paymentAccountType || '').toLowerCase().includes('mfs')} label="মোবাইল ব্যাংকিং (অভিভাবকের NID-তে নিবন্ধিত সিম)" design={design} />
                        </div>
                      </td>
                    </tr>
                    <tr>
                      <td style={{ border: cellBorder, padding: cellPad }}>
                        <strong>ব্যাংক / মোবাইল ব্যাংকিং প্রতিষ্ঠানের নাম:</strong>{' '}
                        <span style={valueStyle}>{applicant.bankOrMfsName || ''}</span>
                      </td>
                      <td style={{ border: cellBorder, padding: cellPad }}>
                        <strong>শাখা (প্রযোজ্য ক্ষেত্রে):</strong>{' '}
                        <span style={valueStyle}>{applicant.bankBranchName || ''}</span>
                      </td>
                    </tr>
                    <tr>
                      <td style={{ border: cellBorder, padding: cellPad }}>
                        <strong>হিসাবধারীর নাম (Account Holder Name):</strong>
                        <div style={{ border: boxBorder, minHeight: '19px', padding: '1px 5px', marginTop: '2px', ...valueStyle }}>
                          {applicant.accountHolderName || ''}
                        </div>
                      </td>
                      <td style={{ border: cellBorder, padding: cellPad, overflow: 'hidden' }}>
                        <strong>হিসাব নম্বর (১১ থেকে ১৭ ডিজিট):</strong>
                        <div style={{ marginTop: '2px' }}>
                          <DigitBoxStrip digits={applicant.accountNumber || ''} count={17} design={design} boxWidth={18} boxHeight={18} />
                        </div>
                      </td>
                    </tr>
                  </tbody>
                </table>
              </>
            )}

            {/* SECTION 6: Admission Fee Info */}
            {design.showFeeSection && (
              <>
                <SectionBar title="৬. ভর্তি ফি সংক্রান্ত তথ্য" design={design} />
                <div style={{ display: 'grid', gridTemplateColumns: '44% minmax(0, 1fr)', gap: '8px', marginBottom: '5px', ...labelStyle }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed' }}>
                    <thead>
                      <tr style={{ backgroundColor: design.sectionBgColor }}>
                        <th style={{ border: cellBorder, padding: cellPad, textAlign: design.labelAlign }}>ফি এর ধরন</th>
                        <th style={{ border: cellBorder, padding: cellPad, textAlign: 'right', width: '36%' }}>ফি এর পরিমাণ</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr>
                        <td style={{ border: cellBorder, padding: cellPad }}>ভর্তি ফরম ফি</td>
                        <td style={{ border: cellBorder, padding: cellPad, textAlign: 'right', ...valueStyle }}>
                          {formFeeMajor > 0 ? `${toBengaliNumber(formFeeMajor)} ৳` : ''}
                        </td>
                      </tr>
                      <tr>
                        <td style={{ border: cellBorder, padding: cellPad }}>ভর্তি ফি ও অন্যান্য ফি</td>
                        <td style={{ border: cellBorder, padding: cellPad, textAlign: 'right', ...valueStyle }}>
                          {admFeeMajor > 0 ? `${toBengaliNumber(admFeeMajor)} ৳` : ''}
                        </td>
                      </tr>
                      <tr>
                        <td style={{ border: cellBorder, padding: cellPad, fontWeight: 700 }}>মোট নির্ধারিত ফি</td>
                        <td style={{ border: cellBorder, padding: cellPad, textAlign: 'right', ...valueStyle }}>
                          {totalFeeMajor > 0 ? `${toBengaliNumber(totalFeeMajor)} ৳` : ''}
                        </td>
                      </tr>
                    </tbody>
                  </table>

                  <div style={{ display: 'flex', flexDirection: 'column', justifyContent: 'space-between', padding: '2px 4px' }}>
                    <div>
                      <div>
                        <strong>ভর্তি ফি বাবদ জমা:</strong>{' '}
                        <span style={valueStyle}>{paidMajor ? `${toBengaliNumber(paidMajor)} টাকা` : '______________________ টাকা'}</span>
                      </div>
                      <div style={{ marginTop: '3px' }}>
                        <strong>পরিশোধের মাধ্যম:</strong>{' '}
                        <CheckMark checked={payMethodLower.includes('cash') || payMethodLower.includes('নগদ')} label="নগদ" design={design} />
                        <CheckMark checked={payMethodLower.includes('bank') || payMethodLower.includes('ব্যাংক')} label="ব্যাংক" design={design} />
                        <CheckMark checked={payMethodLower.includes('mobile') || payMethodLower.includes('bkash') || payMethodLower.includes('nagad') || payMethodLower.includes('মোবাইল')} label="মোবাইল ব্যাংকিং" design={design} />
                      </div>
                      <div style={{ marginTop: '3px' }}>
                        <strong>রশিদ / ট্রানজেকশন নং:</strong>{' '}
                        <span style={valueStyle}>{receiptNo || '________________________________'}</span>
                      </div>
                    </div>
                    <div style={{ textAlign: 'right', marginTop: '10px', fontWeight: 700 }}>
                      <span style={{ borderTop: `1px dotted ${design.borderColor}`, paddingTop: '2px', display: 'inline-block' }}>
                        হিসাব সহকারী / আদায়কারীর স্বাক্ষর
                      </span>
                    </div>
                  </div>
                </div>
              </>
            )}

            {/* Undertaking (Mandatory — cannot be hidden) */}
            <div style={{ ...labelStyle, marginBottom: '5px' }}>
              <div style={{ fontWeight: 700, textDecoration: 'underline', marginBottom: '2px' }}>অঙ্গীকারনামা ও প্রত্যয়ন:</div>
              <p style={{ margin: 0, textAlign: 'justify', lineHeight: 1.38 }}>
                আমি এই মর্মে অঙ্গীকার করছি যে, উপরে প্রদত্ত সকল তথ্য সম্পূর্ণ সত্য ও নির্ভুল। কোনো তথ্য মিথ্যা বা অসম্পূর্ণ প্রমাণিত হলে শিক্ষার্থীর ভর্তি, বোর্ড রেজিস্ট্রেশন ও উপবৃত্তি আবেদন বাতিল বলে গণ্য হবে। আমাদের তথ্য সংক্রান্ত কোনো গড়মিলের কারণে বোর্ড রেজিস্ট্রেশন, উপবৃত্তি ও অন্য কোনো প্রশাসনিক জটিলতা তৈরি হলে প্রতিষ্ঠান কর্তৃপক্ষকে দায়ী করবো না এবং আমরা প্রতিষ্ঠানের সকল নিয়ম-শৃঙ্খলা মেনে চলতে বাধ্য থাকব।
              </p>
            </div>

            {/* Attachments Checklist (Left) + 3-Item Document Verification Report Box (Right) */}
            <div style={{ display: 'grid', gridTemplateColumns: '42% minmax(0, 1fr)', gap: '10px', alignItems: 'stretch', marginBottom: '8px', ...labelStyle }}>
              <div>
                <div style={{ fontWeight: 700, textDecoration: 'underline', marginBottom: '3px' }}>সংযুক্তিসমূহ (টিক দিন):</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '3px' }}>
                  <CheckMark checked={hasDocAttached('birth_certificate', applicant.documentBirthCertificate)} label="অনলাইন জন্ম নিবন্ধন সনদ" design={design} />
                  <CheckMark checked={hasDocAttached('father_nid', applicant.documentFatherNid)} label="পিতা NID ফটোকপি" design={design} />
                  <CheckMark checked={hasDocAttached('mother_nid', applicant.documentMotherNid)} label="মাতার NID ফটোকপি" design={design} />
                  <CheckMark checked={hasDocAttached('tc', applicant.documentTc)} label="পূর্ববর্তী প্রতিষ্ঠানের ছাড়পত্র/প্রত্যয়ন" design={design} />
                  <CheckMark checked={hasDocAttached('photo', applicant.photo)} label="পাসপোর্ট সাইজ ছবি (২ কপি)" design={design} />
                </div>
              </div>

              <div
                style={{
                  border: boxBorder,
                  borderRadius: '8px',
                  padding: '6px 8px',
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                }}
              >
                <div style={{ textAlign: 'center', fontWeight: 700, borderBottom: `1px solid #cbd5e1`, paddingBottom: '2px', marginBottom: '4px' }}>
                  শিক্ষার্থী ডকুমেন্ট যাচাই ও প্রত্যয়ন প্রতিবেদন
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '3px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '4px' }}>
                    <span>১. জন্ম নিবন্ধন বাংলা ও ইংরেজি ভার্সন:</span>
                    <span>
                      <CheckMark checked={brnVer === 'matched'} label="মিল আছে" design={design} />
                      <CheckMark checked={brnVer === 'mismatched'} label="মিল নেই" design={design} />
                      <CheckMark checked={brnVer === 'unverified'} label="যাচাই হয়নি" design={design} />
                    </span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '4px' }}>
                    <span>২. পিতার এনআইডির সাথে জন্ম নিবন্ধন:</span>
                    <span>
                      <CheckMark checked={fatherNidVer === 'matched'} label="মিল আছে" design={design} />
                      <CheckMark checked={fatherNidVer === 'mismatched'} label="মিল নেই" design={design} />
                      <CheckMark checked={fatherNidVer === 'unverified'} label="যাচাই হয়নি" design={design} />
                    </span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '4px' }}>
                    <span>৩. মাতার এনআইডির সাথে জন্ম নিবন্ধন:</span>
                    <span>
                      <CheckMark checked={motherNidVer === 'matched'} label="মিল আছে" design={design} />
                      <CheckMark checked={motherNidVer === 'mismatched'} label="মিল নেই" design={design} />
                      <CheckMark checked={motherNidVer === 'unverified'} label="যাচাই হয়নি" design={design} />
                    </span>
                  </div>
                </div>
                <div style={{ fontSize: '7.5px', color: '#475569', textAlign: 'center', marginTop: '4px', lineHeight: 1.25 }}>
                  শিক্ষার্থী, পিতা, মাতা ও অভিভাবকের তথ্যের সাথে মিল না থাকলে পিতা/মাতা/অভিভাবককে অবহিত করে তাদের অনুরোধক্রমে বোর্ড রেজিস্ট্রেশন, উপবৃত্তি ও অন্যান্য তথ্য এন্ট্রি করতে হবে। এক্ষেত্রে কর্তৃপক্ষকে দায়ী করা যাবে না।
                </div>
              </div>
            </div>

            {/* Applicant & Guardian Signatures */}
            <div
              style={{
                display: 'flex',
                justifyContent: design.signatureLayout === 'compact' ? 'space-around' : 'space-between',
                alignItems: 'flex-end',
                marginTop: design.signatureLayout === 'compact' ? '8px' : '14px',
                marginBottom: design.signatureLayout === 'compact' ? '5px' : '8px',
                ...labelStyle,
                fontWeight: 700,
              }}
            >
              <div style={{ textAlign: 'center', width: '40%' }}>
                <div style={{ borderTop: `1px dotted ${design.borderColor}`, paddingTop: '3px' }}>
                  আবেদনকারী শিক্ষার্থীর স্বাক্ষর ও তারিখ
                </div>
              </div>
              <div style={{ textAlign: 'center', width: '44%' }}>
                <div style={{ borderTop: `1px dotted ${design.borderColor}`, paddingTop: '3px' }}>
                  পিতা / মাতা / অভিভাবকের স্বাক্ষর ও তারিখ
                </div>
              </div>
            </div>

            {/* Office-Use Box */}
            {design.showOfficeUseSection && (
              <div
                style={{
                  border: `1.5px solid ${design.borderColor}`,
                  borderRadius: `${design.cornerRadiusPx}px`,
                  padding: '6px 8px',
                  marginTop: 'auto',
                  ...labelStyle,
                }}
              >
                <div style={{ textAlign: 'center', fontWeight: 700, textDecoration: 'underline', marginBottom: '5px' }}>
                  দাপ্তরিক ব্যবহারের জন্য (অফিস ও যাচাই-বাছাই কমিটি কর্তৃক পূরণীয়)
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '38% minmax(0, 1fr)', gap: '10px', marginBottom: '6px' }}>
                  <div>
                    <div style={{ fontWeight: 700, marginBottom: '2px' }}>ভর্তি পরীক্ষা / ভর্তি লটারী ফলাফল:</div>
                    <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                      <tbody>
                        <tr>
                          <td style={{ border: cellBorder, padding: '2px 5px', width: '46%' }}>রোল</td>
                          <td style={{ border: cellBorder, padding: '2px 5px', ...valueStyle }}>
                            {testEntry?.admissionExamRoll || ''}
                          </td>
                        </tr>
                        <tr>
                          <td style={{ border: cellBorder, padding: '2px 5px' }}>প্রাপ্ত নম্বর</td>
                          <td style={{ border: cellBorder, padding: '2px 5px', ...valueStyle }}>
                            {testEntry?.totalScore !== null && testEntry?.totalScore !== undefined ? toBengaliNumber(testEntry.totalScore) : ''}
                          </td>
                        </tr>
                        <tr>
                          <td style={{ border: cellBorder, padding: '2px 5px' }}>মেরিট পজিশন</td>
                          <td style={{ border: cellBorder, padding: '2px 5px', ...valueStyle }}>
                            {selectionEntry?.rank ? toBengaliNumber(selectionEntry.rank) : ''}
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
                    <div>
                      <div style={{ fontWeight: 700, textDecoration: 'underline', marginBottom: '3px' }}>ভর্তি কমিটির সুপারিশ:</div>
                      <div>
                        ভর্তির অনুমোদন:{' '}
                        <CheckMark checked={Boolean(conversion || selectionEntry?.outcome === 'selected')} label="অনুমোদন যোগ্য" design={design} />
                        <CheckMark checked={application.status === 'ineligible' || selectionEntry?.outcome === 'not_selected'} label="অনুমোদন অযোগ্য" design={design} />
                        {' '}শ্রেণি রোল নির্ধারণ: <span style={valueStyle}>{confirmedRollDisplay ? toBengaliNumber(confirmedRollDisplay) : '________'}</span>
                      </div>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', marginTop: '14px', fontWeight: 700 }}>
                      <span style={{ borderTop: `1px dotted ${design.borderColor}`, paddingTop: '2px' }}>
                        শ্রেণি শিক্ষক / যাচাইকারীর স্বাক্ষর
                      </span>
                      <span style={{ borderTop: `1px dotted ${design.borderColor}`, paddingTop: '2px' }}>
                        ভর্তি কমিটির প্রধানের স্বাক্ষর
                      </span>
                    </div>
                  </div>
                </div>

                <div style={{ borderTop: `1px solid ${design.borderColor}`, paddingTop: '5px' }}>
                  <div style={{ fontWeight: 700, textDecoration: 'underline', marginBottom: '2px' }}>
                    প্রতিষ্ঠানের প্রধানের প্রত্যয়ন ও অনুমোদন
                  </div>
                  <p style={{ margin: 0, lineHeight: 1.45 }}>
                    ভর্তি পরীক্ষা / লটারীর ফলাফল ও ভর্তি কমিটির সুপারিশ মোতাবেক এবং সকল নথিপত্র পর্যালোচনা করে আবেদনকারী শিক্ষার্থীকে{' '}
                    <strong style={valueStyle}>{conversion ? toBengaliNumber(campaign.sessionLabel) : '________'}</strong> শিক্ষাবর্ষে{' '}
                    <strong style={valueStyle}>{conversion ? campaign.classLabelBn || campaign.classLabel : '________'}</strong> শ্রেণিতে{' '}
                    <strong style={valueStyle}>{conversion ? campaign.groupLabel || 'সাধারণ' : '________'}</strong> বিভাগে{' '}
                    <strong style={valueStyle}>{conversion ? confirmedSectionDisplay || '—' : '________'}</strong> শাখায় ভর্তির জন্য মনোনীত করা হলো।
                  </p>
                  <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '14px' }}>
                    <div style={{ textAlign: 'center', minWidth: '170px' }}>
                      {conversion && head.signature ? (
                        <img src={head.signature} alt="Headmaster Signature" style={{ height: '24px', margin: '0 auto 2px', objectFit: 'contain' }} />
                      ) : (
                        <div style={{ height: '16px' }} />
                      )}
                      <div style={{ borderTop: `1px dotted ${design.borderColor}`, paddingTop: '2px', fontWeight: 700 }}>
                        প্রতিষ্ঠান প্রধানের স্বাক্ষর ও সিলমোহর
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* =========================== OPTIONAL PAGE 3 (CONTINUATION IF OVERFLOW) =========================== */}
      {overflowSiblings.length > 0 && (
        <div data-pdf-page="true" style={pageShellStyle}>
          <div style={innerFrameStyle}>
            <div style={innerContentStyle}>
              <SectionBar title={`সংযোজনী পাতা — অতিরিক্ত সহোদর তালিকা (আবেদন নং: ${application.applicationNo})`} design={design} />
              <table style={{ width: '100%', borderCollapse: 'collapse', ...labelStyle, marginTop: '8px' }}>
                <thead>
                  <tr style={{ backgroundColor: '#f1f5f9' }}>
                    <th style={{ border: cellBorder, padding: '4px 6px', width: '8%' }}>ক্রম</th>
                    <th style={{ border: cellBorder, padding: '4px 6px', width: '36%' }}>সহোদরের নাম</th>
                    <th style={{ border: cellBorder, padding: '4px 6px', width: '16%' }}>শ্রেণি</th>
                    <th style={{ border: cellBorder, padding: '4px 6px', width: '14%' }}>বিভাগ</th>
                    <th style={{ border: cellBorder, padding: '4px 6px', width: '14%' }}>শাখা</th>
                    <th style={{ border: cellBorder, padding: '4px 6px', width: '12%' }}>রোল</th>
                  </tr>
                </thead>
                <tbody>
                  {overflowSiblings.map((sib, idx) => (
                    <tr key={idx}>
                      <td style={{ border: cellBorder, padding: '4px 6px', textAlign: 'center' }}>{toBengaliNumber(idx + 3)}</td>
                      <td style={{ border: cellBorder, padding: '4px 6px', ...valueStyle }}>{sib.name || ''}</td>
                      <td style={{ border: cellBorder, padding: '4px 6px', ...valueStyle }}>{sib.className || ''}</td>
                      <td style={{ border: cellBorder, padding: '4px 6px', ...valueStyle }}>{sib.groupName || ''}</td>
                      <td style={{ border: cellBorder, padding: '4px 6px', ...valueStyle }}>{sib.sectionName || ''}</td>
                      <td style={{ border: cellBorder, padding: '4px 6px', textAlign: 'center', ...valueStyle }}>{sib.roll || ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

/**
 * 1-Page A4 Detachable Admit Card (Top Half) + Cutting Line + Admission Confirmation (Bottom Half)
 * Reconstructs `Admission Confirmation.pdf` faithfully with strict lifecycle honesty:
 *  - Genuine Admit Card ONLY when `testPlan` & `testEntry?.admissionExamRoll` exist.
 *  - Genuine Admission Confirmation ONLY when `conversion` exists; otherwise clearly marked pending office template.
 */
export const AdmissionDetachableSheetDocument: React.FC<AdmissionOfficialDocumentProps> = ({
  institution,
  staff,
  campaign,
  application,
  applicant,
  testPlan,
  testEntry,
  conversion,
  confirmedStudentMeta,
  design: rawDesign,
}) => {
  const design = sanitizeAdmissionFormDesignSettings(rawDesign || DEFAULT_ADMISSION_FORM_DESIGN_SETTINGS);
  const inst = buildInstitutionHeaderLines(institution);
  const head = resolveHeadmasterSignatory(institution, staff, true);

  const marginPx = Math.round(design.pageMarginMm * 3.78);
  const showOuterFrame = design.borderStyle !== 'borderless';
  const renderTableBorder = design.showTableBorder && design.borderStyle !== 'borderless';
  const cellBorder = renderTableBorder
    ? `${design.tableBorderWidthPx}px ${design.tableBorderStyle} ${design.tableBorderColor}`
    : 'none';
  const cellPad = `${design.cellPaddingPx + 1}px ${design.cellPaddingPx + 3}px`;

  const labelStyle: React.CSSProperties = {
    fontFamily: FONT_STACK_MAP[design.labelFontFamily],
    fontSize: `${design.labelFontSizePx + 0.5}px`,
    fontWeight: design.labelFontWeight,
    color: design.labelColor,
    lineHeight: design.labelLineHeight,
    textAlign: design.labelAlign,
  };
  const valueStyle: React.CSSProperties = {
    fontFamily: FONT_STACK_MAP[design.valueFontFamily],
    fontSize: `${design.valueFontSizePx + 0.5}px`,
    fontWeight: design.valueFontWeight,
    color: design.valueColor,
    lineHeight: design.valueLineHeight,
    textAlign: design.valueAlign,
    wordBreak: 'break-word',
  };

  const isGenuineExamAdmit = Boolean(
    campaign.selectionMode === 'admission_test' && testPlan && testEntry?.admissionExamRoll
  );
  const isGenuineConfirmation = Boolean(conversion && conversion.status === 'committed');

  const shiftLower = (applicant.shift || campaign.shiftLabel || '').toLowerCase();
  const versionLower = (applicant.version || '').toLowerCase();
  const confirmedClass = confirmedStudentMeta?.className || campaign.classLabelBn || campaign.classLabel;
  const confirmedSection = confirmedStudentMeta?.sectionName || campaign.sectionLabel || '';
  const confirmedRoll = conversion?.classRoll || confirmedStudentMeta?.classRoll || '';
  const confirmedStudentId = conversion?.publicStudentId || confirmedStudentMeta?.publicStudentId || '';
  const esifNo = confirmedStudentMeta?.esifNo || '';
  const paidMajor = confirmedStudentMeta?.paidAmountMajor || '';
  const receiptNo = confirmedStudentMeta?.receiptNo || '';

  const photoW = design.photoSize === 'compact' ? 76 : 86;
  const photoH = design.photoSize === 'compact' ? 96 : 108;

  const renderCardHeader = (bannerTitle: string, showPhoto: boolean) => (
    <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '10px', marginBottom: '8px' }}>
      <div style={{ width: `${Math.max(62, design.logoSizePx + 6)}px`, flexShrink: 0, display: 'flex', justifyContent: 'center' }}>
        {institution?.logoUrl && (
          <img src={institution.logoUrl} alt="Logo" style={{ width: `${Math.min(64, design.logoSizePx)}px`, height: `${Math.min(64, design.logoSizePx)}px`, objectFit: 'contain' }} />
        )}
      </div>
      <div style={{ flex: 1, textAlign: design.headerAlign, minWidth: 0 }}>
        <div style={{ fontSize: '19px', fontWeight: 700, color: design.headerAccentColor, lineHeight: 1.18 }}>
          {inst.nameBn || 'শিক্ষা প্রতিষ্ঠানের নাম'}
        </div>
        {inst.addressLine && <div style={{ fontSize: '9.5px', color: '#334155', marginTop: '2px' }}>{inst.addressLine}</div>}
        {inst.metaLine && <div style={{ fontSize: '8.8px', color: '#475569', marginTop: '1px' }}>{inst.metaLine}</div>}
        <div style={{ marginTop: '6px', textAlign: design.headerAlign }}>
          <span
            style={{
              display: 'inline-block',
              backgroundColor: design.headerAccentColor,
              color: design.headerTextColor,
              padding: '3.5px 24px',
              fontSize: '12.5px',
              fontWeight: 700,
              borderRadius: `${Math.max(3, design.cornerRadiusPx)}px`,
            }}
          >
            {bannerTitle}
          </span>
        </div>
      </div>
      {showPhoto && (
        <div
          style={{
            width: `${photoW}px`,
            height: `${photoH}px`,
            flexShrink: 0,
            border: `1px dashed ${design.borderColor}`,
            borderRadius: `${design.cornerRadiusPx}px`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            textAlign: 'center',
            padding: '4px',
            boxSizing: 'border-box',
            overflow: 'hidden',
            backgroundColor: '#fafafa',
          }}
        >
          {applicant.photo ? (
            <img src={applicant.photo} alt="Photo" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
          ) : (
            <span style={{ fontSize: '8.5px', color: '#475569', lineHeight: 1.35 }}>
              শিক্ষার্থীর
              <br />
              পাসপোর্ট ছবি
              <br />
              35 × 45 mm
            </span>
          )}
        </div>
      )}
    </div>
  );

  return (
    <div
      data-pdf-page="true"
      style={{
        width: '794px',
        height: '1123px',
        padding: `${marginPx}px`,
        boxSizing: 'border-box',
        backgroundColor: '#ffffff',
        color: design.labelColor,
        fontFamily: FONT_STACK_MAP[design.labelFontFamily],
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        overflow: 'hidden',
      }}
    >
      {/* TOP HALF: Admit Card (Genuine ONLY for Admission Test with assigned exam roll!) */}
      <div
        style={{
          border: showOuterFrame ? `${Math.max(1.5, design.borderWidthPx * 1.5)}px solid ${design.borderColor}` : 'none',
          borderRadius: `${design.cornerRadiusPx}px`,
          padding: '11px 14px',
          minHeight: '472px',
          boxSizing: 'border-box',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
        }}
      >
        <div>
          {renderCardHeader(
            isGenuineExamAdmit ? 'ভর্তি পরীক্ষার প্রবেশপত্র' : 'আবেদন প্রাপ্তি ও নির্বাচন তথ্য (ভর্তি পরীক্ষা প্রযোজ্য নয়)',
            true
          )}

          {!isGenuineExamAdmit && (
            <div
              style={{
                padding: '4px 8px',
                marginBottom: '6px',
                backgroundColor: '#fffbeb',
                border: '1px dashed #d97706',
                fontSize: '9px',
                color: '#92400e',
                textAlign: 'center',
              }}
            >
              এই ভর্তি কার্যক্রমে কোনো সক্রিয় ভর্তি পরীক্ষার রোল নির্ধারিত হয়নি — এটি ভর্তি পরীক্ষার প্রবেশপত্র নয়।
            </div>
          )}

          <table style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed', ...labelStyle }}>
            <tbody>
              <tr>
                <td style={{ border: cellBorder, padding: cellPad, width: '34%' }}>
                  <strong>ভর্তি রোল নং:</strong>{' '}
                  <span style={valueStyle}>{isGenuineExamAdmit ? testEntry?.admissionExamRoll : '—'}</span>
                </td>
                <td style={{ border: cellBorder, padding: cellPad, width: '36%' }}>
                  <strong>ফরম নং:</strong> <span style={valueStyle}>{application.applicationNo}</span>
                </td>
                <td style={{ border: cellBorder, padding: cellPad, width: '30%' }}>
                  <strong>শিক্ষাবর্ষ:</strong> <span style={valueStyle}>{toBengaliNumber(campaign.sessionLabel)}</span>
                </td>
              </tr>
              <tr>
                <td colSpan={2} style={{ border: cellBorder, padding: cellPad }}>
                  <strong>শিক্ষার্থীর নাম (বাংলায়):</strong>{' '}
                  <span style={valueStyle}>{applicant.nameBn || ''}</span>
                </td>
                <td style={{ border: cellBorder, padding: cellPad }}>
                  <strong>ভর্তিচ্ছু শ্রেণি:</strong>{' '}
                  <span style={valueStyle}>{campaign.classLabelBn || campaign.classLabel}</span>
                </td>
              </tr>
              <tr>
                <td colSpan={2} style={{ border: cellBorder, padding: cellPad }}>
                  <strong>শিক্ষার্থীর নাম (ইংরেজি - BLOCK):</strong>{' '}
                  <span style={{ ...valueStyle, textTransform: 'uppercase' }}>{applicant.name || ''}</span>
                </td>
                <td style={{ border: cellBorder, padding: cellPad }}>
                  <div>
                    <strong>শিফট:</strong>{' '}
                    <CheckMark checked={shiftLower.includes('morning') || shiftLower.includes('প্রভাতী')} label="প্রভাতী" design={design} />
                    <CheckMark checked={shiftLower.includes('day') || shiftLower.includes('দিবা')} label="দিবা" design={design} />
                    <CheckMark checked={shiftLower.includes('single') || shiftLower.includes('একক')} label="একক" design={design} />
                  </div>
                  <div>
                    <strong>ভার্সন:</strong>{' '}
                    <CheckMark checked={versionLower.includes('bangla') || versionLower.includes('বাংলা')} label="বাংলা" design={design} />
                    <CheckMark checked={versionLower.includes('english') || versionLower.includes('ইংরেজি')} label="ইংরেজি" design={design} />
                  </div>
                </td>
              </tr>
              <tr>
                <td style={{ border: cellBorder, padding: cellPad }}>
                  <strong>পিতার নাম:</strong> <span style={valueStyle}>{applicant.fatherNameBn || applicant.fatherName || ''}</span>
                </td>
                <td style={{ border: cellBorder, padding: cellPad }}>
                  <strong>মাতার নাম:</strong> <span style={valueStyle}>{applicant.motherNameBn || applicant.motherName || ''}</span>
                </td>
                <td style={{ border: cellBorder, padding: cellPad }}>
                  <strong>মোবাইল নং:</strong> <span style={valueStyle}>{applicant.fatherMobile || applicant.guardianMobile || ''}</span>
                </td>
              </tr>
              <tr>
                <td style={{ border: cellBorder, padding: cellPad }}>
                  <strong>পরীক্ষার তারিখ ও বার:</strong>{' '}
                  <span style={valueStyle}>{isGenuineExamAdmit ? formatDateBn(testPlan?.examDate) : ''}</span>
                </td>
                <td style={{ border: cellBorder, padding: cellPad }}>
                  <strong>পরীক্ষার সময়:</strong>{' '}
                  <span style={valueStyle}>
                    {isGenuineExamAdmit && testPlan?.startTime ? `${testPlan.startTime}${testPlan.endTime ? ` - ${testPlan.endTime}` : ''}` : ''}
                  </span>
                </td>
                <td style={{ border: cellBorder, padding: cellPad }}>
                  <strong>পরীক্ষা কেন্দ্র ও কক্ষ নং:</strong>{' '}
                  <span style={valueStyle}>
                    {isGenuineExamAdmit ? [testEntry?.roomName, testEntry?.seatNumber ? `আসন ${testEntry.seatNumber}` : ''].filter(Boolean).join(', ') : ''}
                  </span>
                </td>
              </tr>
            </tbody>
          </table>

          <div style={{ ...labelStyle, marginTop: '7px' }}>
            <div style={{ fontWeight: 700, color: '#b45309', marginBottom: '2px' }}>পরীক্ষার্থীদের জন্য নির্দেশাবলি:</div>
            <div>(১) পরীক্ষা শুরুর অন্তত ৩০ মিনিট পূর্বে প্রবেশপত্রসহ নির্ধারিত আসন গ্রহণ করতে হবে।</div>
            <div>(২) প্রয়োজনীয় কলম, পেন্সিল ও জ্যামিতি বক্স সঙ্গে আনতে হবে; মোবাইল ফোন বা যেকোনো ইলেকট্রনিক ডিভাইস বহন সম্পূর্ণ নিষিদ্ধ।</div>
            <div>(৩) প্রবেশপত্র ব্যতীত পরীক্ষায় অংশগ্রহণ করা যাবে না।</div>
          </div>
        </div>

        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'flex-end',
            marginTop: design.signatureLayout === 'compact' ? '6px' : design.signatureLayout === 'spacious' ? '18px' : '12px',
            ...labelStyle,
            fontWeight: 700,
          }}
        >
          <div style={{ textAlign: 'center', width: '28%' }}>
            <div style={{ borderTop: `1px dotted ${design.borderColor}`, paddingTop: '3px' }}>পরীক্ষার্থীর স্বাক্ষর</div>
          </div>
          <div style={{ textAlign: 'center', width: '34%' }}>
            <div style={{ borderTop: `1px dotted ${design.borderColor}`, paddingTop: '3px' }}>পরীক্ষা নিয়ন্ত্রক / আহ্বায়কের স্বাক্ষর</div>
          </div>
          <div style={{ textAlign: 'center', width: '30%' }}>
            {isGenuineExamAdmit && head.signature ? (
              <img src={head.signature} alt="Headmaster Signature" style={{ height: '22px', margin: '0 auto 2px', objectFit: 'contain' }} />
            ) : (
              <div style={{ height: '14px' }} />
            )}
            <div style={{ borderTop: `1px dotted ${design.borderColor}`, paddingTop: '3px' }}>প্রতিষ্ঠান প্রধানের স্বাক্ষর ও সিল</div>
          </div>
        </div>
      </div>

      {/* CENTER DETACHABLE CUTTING LINE */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: '8px',
          margin: '8px 0',
          color: '#c2410c',
          fontSize: '10px',
          fontWeight: 700,
        }}
      >
        <span>✂</span>
        <div style={{ flex: 1, borderTop: `1.5px ${design.dividerStyle === 'double' ? 'double' : 'dashed'} #c2410c` }} />
        <span>মাঝ বরাবর কেটে আলাদা করুন</span>
        <div style={{ flex: 1, borderTop: `1.5px ${design.dividerStyle === 'double' ? 'double' : 'dashed'} #c2410c` }} />
        <span>✂</span>
      </div>

      {/* BOTTOM HALF: Admission Confirmation (Genuine ONLY after authoritative conversion!) */}
      <div
        style={{
          border: showOuterFrame ? `${Math.max(1.5, design.borderWidthPx * 1.5)}px solid ${design.borderColor}` : 'none',
          borderRadius: `${design.cornerRadiusPx}px`,
          padding: '11px 14px',
          minHeight: '472px',
          boxSizing: 'border-box',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
        }}
      >
        <div>
          {renderCardHeader('ভর্তি নিশ্চায়নপত্র', true)}

          {!isGenuineConfirmation && (
            <div
              style={{
                padding: '4px 8px',
                marginBottom: '6px',
                backgroundColor: '#fef2f2',
                border: '1px dashed #dc2626',
                fontSize: '9px',
                color: '#991b1b',
                fontWeight: 700,
                textAlign: 'center',
              }}
            >
              চূড়ান্ত ভর্তির পূর্বে অফিস ব্যবহারের খালি নমুনা — অননুমোদিত (চূড়ান্ত ভর্তি নিশ্চিত হলে স্বয়ংক্রিয়ভাবে পূরণ হবে)
            </div>
          )}

          <p style={{ ...labelStyle, margin: '4px 0 8px', textAlign: 'justify' }}>
            এই মর্মে নিশ্চিত করা যাচ্ছে যে, নিচে বর্ণিত শিক্ষার্থী অত্র প্রতিষ্ঠানের ভর্তি প্রক্রিয়া ও নির্ধারিত শর্তাবলি সফলভাবে সম্পন্ন করায় তাকে{' '}
            <strong style={valueStyle}>{isGenuineConfirmation ? toBengaliNumber(campaign.sessionLabel) : '২০......'}</strong> শিক্ষাবর্ষে নিয়মিত শিক্ষার্থী হিসেবে চূড়ান্তভাবে ভর্তি করা হলো।
          </p>

          <table style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed', ...labelStyle }}>
            <tbody>
              <tr>
                <td style={{ border: cellBorder, padding: cellPad, width: '50%' }}>
                  <strong>শিক্ষার্থীর নাম (বাংলায়):</strong>{' '}
                  <span style={valueStyle}>{isGenuineConfirmation ? applicant.nameBn || '' : ''}</span>
                </td>
                <td style={{ border: cellBorder, padding: cellPad, width: '50%' }}>
                  <strong>শিক্ষার্থীর নাম (ইংরেজি):</strong>{' '}
                  <span style={valueStyle}>{isGenuineConfirmation ? applicant.name || '' : ''}</span>
                </td>
              </tr>
              <tr>
                <td style={{ border: cellBorder, padding: cellPad }}>
                  <strong>পিতার নাম:</strong>{' '}
                  <span style={valueStyle}>{isGenuineConfirmation ? applicant.fatherNameBn || applicant.fatherName || '' : ''}</span>
                </td>
                <td style={{ border: cellBorder, padding: cellPad }}>
                  <strong>মাতার নাম:</strong>{' '}
                  <span style={valueStyle}>{isGenuineConfirmation ? applicant.motherNameBn || applicant.motherName || '' : ''}</span>
                </td>
              </tr>
              <tr>
                <td style={{ border: cellBorder, padding: cellPad }}>
                  <strong>ভর্তিকৃত শ্রেণি:</strong> <span style={valueStyle}>{isGenuineConfirmation ? confirmedClass : '____________'}</span>{' '}
                  | <strong>শাখা:</strong> <span style={valueStyle}>{isGenuineConfirmation ? confirmedSection || '—' : '________'}</span>
                </td>
                <td style={{ border: cellBorder, padding: cellPad }}>
                  <strong>শ্রেণি রোল নং:</strong> <span style={valueStyle}>{isGenuineConfirmation && confirmedRoll ? toBengaliNumber(confirmedRoll) : '________'}</span>{' '}
                  | <strong>শিফট/ভার্সন:</strong> <span style={valueStyle}>{isGenuineConfirmation ? [applicant.shift || campaign.shiftLabel, applicant.version].filter(Boolean).join(' / ') || '—' : '________'}</span>
                </td>
              </tr>
              <tr>
                <td style={{ border: cellBorder, padding: cellPad }}>
                  <strong>স্টুডেন্ট আইডি:</strong> <span style={valueStyle}>{isGenuineConfirmation ? confirmedStudentId : '____________'}</span>{' '}
                  | <strong>eSIF নং:</strong> <span style={valueStyle}>{isGenuineConfirmation ? esifNo || '—' : '________'}</span>
                </td>
                <td style={{ border: cellBorder, padding: cellPad }}>
                  <strong>পরিশোধিত ভর্তি ফি (টাকা):</strong> <span style={valueStyle}>{isGenuineConfirmation && paidMajor ? toBengaliNumber(paidMajor) : '________'}</span>{' '}
                  | <strong>রশিদ নং:</strong> <span style={valueStyle}>{isGenuineConfirmation ? receiptNo || '—' : '________'}</span>
                </td>
              </tr>
            </tbody>
          </table>

          <div style={{ ...labelStyle, marginTop: '7px' }}>
            <strong style={{ color: '#b45309' }}>বিশেষ দ্রষ্টব্য:</strong> এই ভর্তি নিশ্চিতকরণ পত্রটি শিক্ষার্থীর পরিচয়পত্র (ID Card) ও পাঠ্যপুস্তক গ্রহণের সময় শ্রেণি শিক্ষকের নিকট প্রদর্শন করতে হবে। নির্ধারিত তারিখ থেকে নিয়মিত শ্রেণি কার্যক্রমে উপস্থিত থাকা বাধ্যতামূলক।
          </div>
        </div>

        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'flex-end',
            marginTop: design.signatureLayout === 'compact' ? '6px' : design.signatureLayout === 'spacious' ? '18px' : '12px',
            ...labelStyle,
            fontWeight: 700,
          }}
        >
          <div style={{ textAlign: 'center', width: '28%' }}>
            <div style={{ borderTop: `1px dotted ${design.borderColor}`, paddingTop: '3px' }}>হিসাবরক্ষক / অফিস সহকারী</div>
          </div>
          <div style={{ textAlign: 'center', width: '34%' }}>
            <div style={{ borderTop: `1px dotted ${design.borderColor}`, paddingTop: '3px' }}>ভর্তি কমিটির আহ্বায়ক / শ্রেণি শিক্ষক</div>
          </div>
          <div style={{ textAlign: 'center', width: '30%' }}>
            {isGenuineConfirmation && head.signature ? (
              <img src={head.signature} alt="Headmaster Signature" style={{ height: '22px', margin: '0 auto 2px', objectFit: 'contain' }} />
            ) : (
              <div style={{ height: '14px' }} />
            )}
            <div style={{ borderTop: `1px dotted ${design.borderColor}`, paddingTop: '3px' }}>প্রতিষ্ঠান প্রধানের স্বাক্ষর ও সিলমোহর</div>
          </div>
        </div>
      </div>
    </div>
  );
};
