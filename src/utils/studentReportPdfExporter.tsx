/**
 * Direct PDF Exporter for Student Enrollment & Verification Reports:
 * - Document Verification & Attestation Report PDF (Single & Batch, 1 student per A4 page,
 *   showing all recorded student + Father/Mother/Guardian BN/EN names, NID, DOB & মিল আছে / মিল নেই)
 * - Full Student Profile & Enrollment Dossier Report PDF (Strictly optimized to 1 A4 Portrait page,
 *   preserving crisp readable typography, stacked BN/EN parent names, and combined profession+income cells)
 *
 * Uses the existing Biddalok stack (`html-to-image` + `jsPDF` + `savePdfWithFilePicker`)
 * so Bengali HarfBuzz conjuncts (`Noto Serif Bengali`) render identically to screen.
 */

import React from 'react';
import { createRoot } from 'react-dom/client';
import { jsPDF } from 'jspdf';
import { toJpeg } from 'html-to-image';
import { Institution, Language, MasterLookupItem, StaffMember, Student } from '../types';
import { canonicalDb as db } from '../db/canonicalClient';
import { useAppStore } from '../store/useAppStore';
import { savePdfWithFilePicker } from './pdfGenerator';
import { toBengaliNumber } from './bengaliUtils';
import { normalizeStudentSiblings } from './enrollmentHelpers';
import { getStudentFacilityLabels } from './specialFacilityUtils';
import { findClass, findGroup, findSection, findSession } from './academicRelations';
import { resolveBilingualLocationPair } from '../services/layoutAndSchemaMergeService';
import {
  buildOfficialStudentVerificationRows,
  FieldVerificationRecord,
} from '../components/student/StudentDocumentVerificationPanel';

const A4_WIDTH_PX = 794;
const A4_HEIGHT_PX = 1123;

async function waitForFontsAndImages(container: HTMLElement): Promise<void> {
  if (typeof document !== 'undefined' && document.fonts) {
    try {
      await document.fonts.ready;
    } catch {
      // ignore timeout
    }
  }
  const imgs = Array.from(container.querySelectorAll('img'));
  await Promise.all(
    imgs.map((img) => {
      if (img.complete) return Promise.resolve();
      return new Promise<void>((resolve) => {
        const done = () => resolve();
        img.addEventListener('load', done, { once: true });
        img.addEventListener('error', done, { once: true });
        setTimeout(done, 2500);
      });
    })
  );
  await new Promise((r) => setTimeout(r, 80));
}

function resolveHeadmasterSignature(
  institution: Institution | null | undefined,
  staff: StaffMember[] = []
): { signatureUrl?: string; name?: string; title?: string } {
  const headTeacher = (staff || []).find(
    (s) =>
      s.designationId === 'des_head_teacher' ||
      s.designation === 'Head Teacher' ||
      s.designationBn === 'প্রধান শিক্ষক'
  );
  return {
    signatureUrl: headTeacher?.signaturePhoto || institution?.headmasterSignature || undefined,
    name: headTeacher?.nameBn || headTeacher?.name || institution?.headmasterNameBn || institution?.headmasterName,
    title: headTeacher?.designationBn || institution?.headmasterTitleBn || 'প্রধান শিক্ষক',
  };
}

function formatNum(val: string | number | undefined | null, isBn: boolean): string {
  if (val === undefined || val === null || String(val).trim() === '') return '—';
  const s = String(val).trim();
  return isBn ? toBengaliNumber(s) : s;
}

/**
 * Renders an element onto a single crisp A4 PDF page, scaling down proportionally ONLY if
 * content slightly exceeds A4_HEIGHT_PX so zero rows or signatures are ever cut across 2 pages.
 */
function addSinglePageA4Image(
  pdf: jsPDF,
  dataUrl: string,
  capturedWidthPx: number,
  capturedHeightPx: number
): void {
  const pageW = pdf.internal.pageSize.getWidth();
  const pageH = pdf.internal.pageSize.getHeight();
  const naturalHeightMm = (capturedHeightPx / capturedWidthPx) * pageW;

  if (naturalHeightMm <= pageH) {
    pdf.addImage(dataUrl, 'JPEG', 0, 0, pageW, naturalHeightMm, undefined, 'FAST');
  } else {
    const scale = pageH / naturalHeightMm;
    const drawW = pageW * scale;
    const offsetX = (pageW - drawW) / 2;
    pdf.addImage(dataUrl, 'JPEG', offsetX, 0, drawW, pageH, undefined, 'FAST');
  }
}

interface VerificationSheetProps {
  student: Student;
  institution: Institution;
  language: Language;
  staff?: StaffMember[];
  fieldVerifications?: Record<string, FieldVerificationRecord>;
}

const VerificationReportPage: React.FC<VerificationSheetProps> = ({
  student,
  institution,
  language,
  staff = [],
  fieldVerifications = {},
}) => {
  const isBn = language === 'bn';
  const dv = student.documentVerification || {};
  const headSig = resolveHeadmasterSignature(institution, staff);
  const appState = useAppStore.getState();

  const rows = buildOfficialStudentVerificationRows(student, isBn, {
    academicClasses: appState.academicClasses,
    academicGroups: appState.academicGroups,
    academicSections: appState.academicSections,
    academicSessions: appState.academicSessions,
    learnedLocations: appState.learnedLocations,
  });

  const todayFormatted = isBn
    ? toBengaliNumber(new Date().toLocaleDateString('en-GB'))
    : new Date().toLocaleDateString('en-GB');

  return (
    <div
      style={{
        width: `${A4_WIDTH_PX}px`,
        minHeight: `${A4_HEIGHT_PX}px`,
        backgroundColor: '#ffffff',
        color: '#0f172a',
        padding: '22px 28px',
        boxSizing: 'border-box',
        fontFamily: isBn
          ? "'Noto Serif Bengali', 'SolaimanLipi', 'Kalpurush', system-ui, sans-serif"
          : "system-ui, -apple-system, 'Segoe UI', sans-serif",
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
      }}
    >
      <div>
        {/* Official Letterhead */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            paddingBottom: '10px',
            borderBottom: '2px solid #0f172a',
            gap: '12px',
          }}
        >
          <div style={{ width: '58px', display: 'flex', justifyContent: 'center' }}>
            {(institution.logoUrl || institution.logo) && (
              <img
                src={institution.logoUrl || institution.logo}
                alt="Logo"
                style={{ width: '50px', height: '50px', objectFit: 'contain' }}
              />
            )}
          </div>
          <div style={{ flex: 1, textAlign: 'center' }}>
            <div style={{ fontSize: '19px', fontWeight: 800, color: '#0f172a', lineHeight: 1.2 }}>
              {isBn ? institution.nameBn || institution.name : institution.name}
            </div>
            <div style={{ fontSize: '11px', color: '#475569', marginTop: '2px' }}>
              {isBn ? institution.addressBn || institution.address : institution.address}
            </div>
            <div style={{ fontSize: '10.5px', color: '#475569', marginTop: '2px' }}>
              {institution.eiin ? `EIIN: ${formatNum(institution.eiin, isBn)}` : ''}
              {institution.mobile ? ` • ${isBn ? 'মোবাইল:' : 'Mobile:'} ${formatNum(institution.mobile, isBn)}` : ''}
            </div>
            <div
              style={{
                display: 'inline-block',
                marginTop: '6px',
                padding: '3px 16px',
                backgroundColor: '#0f172a',
                color: '#ffffff',
                borderRadius: '4px',
                fontSize: '11.5px',
                fontWeight: 700,
              }}
            >
              {isBn ? 'শিক্ষার্থী ডকুমেন্ট যাচাই ও প্রত্যয়ন প্রতিবেদন' : 'STUDENT DOCUMENT VERIFICATION & ATTESTATION REPORT'}
            </div>
          </div>
          <div style={{ width: '62px', display: 'flex', justifyContent: 'flex-end' }}>
            {student.photo || student.photoUrl ? (
              <img
                src={student.photo || student.photoUrl}
                alt="Student"
                style={{
                  width: '58px',
                  height: '74px',
                  objectFit: 'cover',
                  borderRadius: '4px',
                  border: '1px solid #64748b',
                }}
              />
            ) : (
              <div
                style={{
                  width: '58px',
                  height: '74px',
                  borderRadius: '4px',
                  border: '1px dashed #94a3b8',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: '9.5px',
                  color: '#64748b',
                }}
              >
                {isBn ? 'ছবি' : 'Photo'}
              </div>
            )}
          </div>
        </div>

        {/* Complete Official Verification Table */}
        <table
          style={{
            width: '100%',
            borderCollapse: 'collapse',
            fontSize: '10.5px',
            marginTop: '10px',
            border: '1px solid #94a3b8',
          }}
        >
          <thead>
            <tr style={{ backgroundColor: '#f1f5f9', color: '#0f172a' }}>
              <th style={{ padding: '4px 6px', width: '34px', textAlign: 'center', border: '1px solid #cbd5e1' }}>
                {isBn ? 'ক্রম' : '#'}
              </th>
              <th style={{ padding: '4px 8px', width: '112px', textAlign: 'left', border: '1px solid #cbd5e1' }}>
                {isBn ? 'তথ্যের বিভাগ' : 'Category'}
              </th>
              <th style={{ padding: '4px 8px', width: '195px', textAlign: 'left', border: '1px solid #cbd5e1' }}>
                {isBn ? 'ফিল্ডের নাম' : 'Field Name'}
              </th>
              <th style={{ padding: '4px 8px', textAlign: 'left', border: '1px solid #cbd5e1' }}>
                {isBn ? 'এন্ট্রিকৃত তথ্য' : 'Recorded Data'}
              </th>
              <th style={{ padding: '4px 8px', width: '145px', textAlign: 'center', border: '1px solid #cbd5e1' }}>
                {isBn ? 'মন্তব্য (মিল আছে / মিল নেই)' : 'Verification Remark'}
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, idx) => {
              const rec = fieldVerifications[r.key];
              const st = rec?.status;
              return (
                <tr key={r.key}>
                  <td style={{ padding: '3.5px 6px', textAlign: 'center', border: '1px solid #cbd5e1', color: '#475569' }}>
                    {formatNum(idx + 1, isBn)}
                  </td>
                  <td style={{ padding: '3.5px 8px', border: '1px solid #cbd5e1', color: '#334155', fontWeight: 600 }}>
                    {isBn ? r.sectionBn : r.sectionEn}
                  </td>
                  <td style={{ padding: '3.5px 8px', border: '1px solid #cbd5e1', fontWeight: 600, color: '#0f172a' }}>
                    {isBn ? r.labelBn : r.labelEn}
                  </td>
                  <td style={{ padding: '3.5px 8px', border: '1px solid #cbd5e1', color: '#0f172a' }}>
                    {r.value || (isBn ? 'তথ্য এন্ট্রি নেই' : 'Not Recorded')}
                  </td>
                  <td style={{ padding: '3.5px 6px', textAlign: 'center', border: '1px solid #cbd5e1', fontWeight: 700 }}>
                    {st === 'matched' ? (
                      <span style={{ color: '#047857' }}>{isBn ? '✓ মিল আছে' : '✓ Matched'}</span>
                    ) : st === 'mismatched' ? (
                      <span style={{ color: '#be123c' }}>{isBn ? '✗ মিল নেই' : '✗ Mismatch'}</span>
                    ) : (
                      <span style={{ color: '#334155', fontWeight: 500, fontSize: '10px' }}>
                        {isBn ? '☐ মিল আছে   ☐ মিল নেই' : '☐ Match   ☐ Mismatch'}
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>

        {/* Notes & Official Attestation */}
        {(dv.anomaliesDetails || dv.specialNote) && (
          <div
            style={{
              marginTop: '8px',
              padding: '5px 10px',
              backgroundColor: '#f8fafc',
              border: '1px solid #cbd5e1',
              borderRadius: '4px',
              fontSize: '10px',
              color: '#334155',
            }}
          >
            {dv.anomaliesDetails && (
              <div>
                <strong>{isBn ? 'অসঙ্গতির বিবরণ:' : 'Anomalies:'}</strong> {dv.anomaliesDetails}
              </div>
            )}
            {dv.specialNote && (
              <div>
                <strong>{isBn ? 'বিশেষ নোট:' : 'Special Note:'}</strong> {dv.specialNote}
              </div>
            )}
          </div>
        )}

        <div
          style={{
            marginTop: '8px',
            padding: '6px 10px',
            backgroundColor: '#f8fafc',
            border: '1px solid #e2e8f0',
            borderRadius: '4px',
            fontSize: '10px',
            color: '#334155',
            lineHeight: 1.45,
          }}
        >
          {isBn
            ? 'প্রত্যয়ন করা যাচ্ছে যে, উপরোক্ত শিক্ষার্থীর দাখিলকৃত মূল জন্ম নিবন্ধন সনদ, পিতা/মাতা/অভিভাবকের জাতীয় পরিচয়পত্র (NID) ও একাডেমিক সনদসমূহের সাথে সিস্টেমে এন্ট্রিকৃত তথ্যাবলি যাচাইপূর্বক এই প্রতিবেদন প্রস্তুত করা হলো।'
            : 'This is to certify that the student data recorded above has been verified against the original Birth Registration Certificate, Parent/Guardian NIDs, and academic records.'}
        </div>
      </div>

      {/* Signatures Footer */}
      <div
        style={{
          paddingTop: '14px',
          marginTop: '10px',
          borderTop: '1px solid #cbd5e1',
          display: 'grid',
          gridTemplateColumns: '1fr 1fr 1fr',
          gap: '20px',
          textAlign: 'center',
          fontSize: '10.5px',
        }}
      >
        <div>
          <div style={{ height: '32px', borderBottom: '1px dashed #64748b', width: '165px', margin: '0 auto 4px' }} />
          <div style={{ fontWeight: 700 }}>{isBn ? 'শিক্ষার্থী / অভিভাবকের স্বাক্ষর' : 'Student / Guardian Signature'}</div>
        </div>
        <div>
          <div
            style={{
              height: '32px',
              borderBottom: '1px dashed #64748b',
              width: '165px',
              margin: '0 auto 4px',
              display: 'flex',
              alignItems: 'flex-end',
              justifyContent: 'center',
              fontSize: '9.5px',
              color: '#475569',
            }}
          >
            {dv.verifiedBy || ''}
          </div>
          <div style={{ fontWeight: 700 }}>{isBn ? 'যাচাইকারী কর্মকর্তার স্বাক্ষর' : 'Verifying Officer Signature'}</div>
          <div style={{ color: '#64748b', fontSize: '9.5px' }}>{dv.verifiedAt || todayFormatted}</div>
        </div>
        <div>
          <div
            style={{
              height: '32px',
              borderBottom: '1px dashed #64748b',
              width: '165px',
              margin: '0 auto 4px',
              display: 'flex',
              alignItems: 'flex-end',
              justifyContent: 'center',
            }}
          >
            {headSig.signatureUrl && (
              <img
                src={headSig.signatureUrl}
                alt="Signature"
                style={{ maxHeight: '28px', maxWidth: '130px', objectFit: 'contain' }}
              />
            )}
          </div>
          <div style={{ fontWeight: 700 }}>{isBn ? 'প্রতিষ্ঠান প্রধানের স্বাক্ষর ও সিল' : 'Head of Institution Signature & Seal'}</div>
        </div>
      </div>
    </div>
  );
};

/**
 * Generates and downloads a real PDF for one or more students' Document Verification Reports (1 A4 page per student).
 */
export async function downloadDocumentVerificationReportPdf(
  students: Student[],
  institution: Institution,
  language: Language = 'bn',
  staff: StaffMember[] = []
): Promise<boolean> {
  if (!students || students.length === 0) return false;

  const verifByStudent: Record<string, Record<string, FieldVerificationRecord>> = {};
  if (typeof indexedDB !== 'undefined') {
    try {
      const ids = students.map((s) => s.id).filter(Boolean);
      if (ids.length > 0) {
        const dbRows = await db.studentDocumentVerifications.where('studentId').anyOf(ids).toArray();
        for (const r of dbRows) {
          if (!r?.studentId || !r?.fieldKey) continue;
          if (!verifByStudent[r.studentId]) verifByStudent[r.studentId] = {};
          verifByStudent[r.studentId][r.fieldKey] = r as FieldVerificationRecord;
        }
      }
    } catch {
      // proceed with empty map if DB read unavailable
    }
  }

  const staging = document.createElement('div');
  staging.style.position = 'fixed';
  staging.style.left = '-10000px';
  staging.style.top = '0';
  staging.style.width = `${A4_WIDTH_PX}px`;
  staging.style.background = '#ffffff';
  staging.style.zIndex = '-9999';
  document.body.appendChild(staging);

  const root = createRoot(staging);
  try {
    const pdf = new jsPDF({
      orientation: 'portrait',
      unit: 'mm',
      format: 'a4',
      compress: true,
    });

    for (let i = 0; i < students.length; i++) {
      if (i > 0) pdf.addPage('a4', 'portrait');
      const stu = students[i];
      root.render(
        <VerificationReportPage
          student={stu}
          institution={institution}
          language={language}
          staff={staff}
          fieldVerifications={verifByStudent[stu.id] || {}}
        />
      );
      await waitForFontsAndImages(staging);
      const target = (staging.firstElementChild as HTMLElement) || staging;
      const capturedHeight = Math.max(A4_HEIGHT_PX, target.scrollHeight);
      const dataUrl = await toJpeg(target, {
        quality: 0.96,
        pixelRatio: 2,
        backgroundColor: '#ffffff',
        cacheBust: true,
        width: A4_WIDTH_PX,
        height: capturedHeight,
      });
      addSinglePageA4Image(pdf, dataUrl, A4_WIDTH_PX, capturedHeight);
    }

    const filename =
      students.length === 1
        ? `Document_Verification_${(students[0].studentId || students[0].id || 'Student').replace(/[^a-zA-Z0-9_-]/g, '_')}.pdf`
        : `Document_Verification_Batch_${students.length}_Students.pdf`;

    return await savePdfWithFilePicker(pdf, filename);
  } finally {
    root.unmount();
    if (staging.parentNode) staging.parentNode.removeChild(staging);
  }
}

interface FullStudentReportProps {
  student: Student;
  institution: Institution;
  language: Language;
  staff?: StaffMember[];
  facilities?: MasterLookupItem[];
}

const CompactSectionBar: React.FC<{ title: string }> = ({ title }) => (
  <div
    style={{
      backgroundColor: '#1e293b',
      color: '#ffffff',
      fontSize: '10.5px',
      fontWeight: 700,
      padding: '3px 8px',
      borderRadius: '3px',
      marginTop: '6px',
      marginBottom: '3px',
      letterSpacing: '0.01em',
    }}
  >
    {title}
  </div>
);

interface GridItem {
  label: string;
  value: React.ReactNode;
  fullRow?: boolean;
}

/**
 * High-density printable grid supporting 2-pair (4 cols) or 3-pair (6 cols) layouts
 * plus optional `fullRow` items (e.g. full addresses) to fit 100% of student data onto 1 A4 page.
 */
const DenseInfoTable: React.FC<{ items: GridItem[]; pairsPerRow?: 2 | 3 }> = ({
  items,
  pairsPerRow = 2,
}) => {
  const totalCols = pairsPerRow * 2;
  const rows: Array<GridItem[]> = [];
  let bucket: GridItem[] = [];

  for (const item of items) {
    if (item.fullRow) {
      if (bucket.length > 0) {
        rows.push(bucket);
        bucket = [];
      }
      rows.push([item]);
    } else {
      bucket.push(item);
      if (bucket.length === pairsPerRow) {
        rows.push(bucket);
        bucket = [];
      }
    }
  }
  if (bucket.length > 0) rows.push(bucket);

  const labelW = pairsPerRow === 3 ? '14%' : '18%';
  const valW = pairsPerRow === 3 ? '19.3%' : '32%';

  return (
    <table
      style={{
        width: '100%',
        borderCollapse: 'collapse',
        fontSize: '10.5px',
        lineHeight: 1.25,
        border: '1px solid #cbd5e1',
      }}
    >
      <tbody>
        {rows.map((r, rIdx) => {
          if (r.length === 1 && r[0].fullRow) {
            return (
              <tr key={rIdx}>
                <td
                  style={{
                    padding: '3px 6px',
                    backgroundColor: '#f8fafc',
                    fontWeight: 600,
                    color: '#334155',
                    width: labelW,
                    border: '1px solid #cbd5e1',
                    verticalAlign: 'middle',
                  }}
                >
                  {r[0].label}
                </td>
                <td
                  colSpan={totalCols - 1}
                  style={{
                    padding: '3px 6px',
                    color: '#0f172a',
                    fontWeight: 500,
                    border: '1px solid #cbd5e1',
                    verticalAlign: 'middle',
                  }}
                >
                  {r[0].value || '—'}
                </td>
              </tr>
            );
          }

          const missingPairs = pairsPerRow - r.length;
          return (
            <tr key={rIdx}>
              {r.map((cell, cIdx) => (
                <React.Fragment key={cIdx}>
                  <td
                    style={{
                      padding: '3px 6px',
                      backgroundColor: '#f8fafc',
                      fontWeight: 600,
                      color: '#334155',
                      width: labelW,
                      border: '1px solid #cbd5e1',
                      verticalAlign: 'middle',
                    }}
                  >
                    {cell.label}
                  </td>
                  <td
                    style={{
                      padding: '3px 6px',
                      color: '#0f172a',
                      fontWeight: 500,
                      width: valW,
                      border: '1px solid #cbd5e1',
                      verticalAlign: 'middle',
                    }}
                  >
                    {cell.value || '—'}
                  </td>
                </React.Fragment>
              ))}
              {missingPairs > 0 && (
                <td colSpan={missingPairs * 2} style={{ padding: '3px 6px', border: '1px solid #cbd5e1' }} />
              )}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
};

const StackedBilingualName: React.FC<{ bn?: string; en?: string }> = ({ bn, en }) => (
  <div style={{ lineHeight: 1.2 }}>
    <div style={{ fontWeight: 700, color: '#0f172a' }}>{bn || '—'}</div>
    <div style={{ fontSize: '9.5px', color: '#334155', fontWeight: 500 }}>{en || '—'}</div>
  </div>
);

export const FullStudentReportDocument: React.FC<FullStudentReportProps> = ({
  student,
  institution,
  language,
  staff = [],
  facilities = [],
}) => {
  const isBn = language === 'bn';
  const dv = student.documentVerification || {};
  const siblings = normalizeStudentSiblings(student);
  const facilityLabels = getStudentFacilityLabels(student, facilities, isBn);
  const headSig = resolveHeadmasterSignature(institution, staff);
  const appState = useAppStore.getState();

  const clsObj = findClass(student.classId || student.class, appState.academicClasses || []);
  const grpObj = findGroup(student.groupId || student.group, appState.academicGroups || []);
  const secObj = findSection(student.sectionId || student.section, appState.academicSections || []);
  const sessObj = findSession(student.sessionId || student.session, appState.academicSessions || []);
  const locs = appState.learnedLocations || [];

  const classLabel = isBn ? clsObj?.nameBn || student.class || '—' : clsObj?.name || student.class || '—';
  const groupLabel = isBn ? grpObj?.nameBn || student.group || '—' : grpObj?.name || student.group || '—';
  const sectionLabel = isBn ? secObj?.nameBn || student.section || '—' : secObj?.name || student.section || '—';
  const sessionLabel = isBn ? sessObj?.nameBn || formatNum(student.session, true) : sessObj?.name || student.session || '—';

  const vilPair = resolveBilingualLocationPair(student.villageId, student.village, student.villageBn, locs);
  const poPair = resolveBilingualLocationPair(student.postOfficeId, student.postOffice, student.postOfficeBn, locs);
  const uniPair = resolveBilingualLocationPair(student.unionId, student.union, student.unionBn, locs);
  const upzPair = resolveBilingualLocationPair(student.upazilaId, student.upazila, student.upazilaBn, locs);
  const distPair = resolveBilingualLocationPair(student.districtId, student.district, student.districtBn, locs);
  const divPair = resolveBilingualLocationPair(student.divisionId, student.division, student.divisionBn, locs);

  const pickLoc = (pair: { bn: string; en: string }) => (isBn ? pair.bn || pair.en : pair.en || pair.bn);

  const permAddressParts = [
    student.houseNo,
    student.para,
    pickLoc(vilPair),
    pickLoc(poPair),
    student.postCode ? formatNum(student.postCode, isBn) : '',
    pickLoc(uniPair),
    pickLoc(upzPair),
    pickLoc(distPair),
    pickLoc(divPair),
  ].filter(Boolean);

  const presAddressParts = student.isAddressSame
    ? permAddressParts
    : [
        student.presentHouseNo,
        student.presentPara,
        student.presentVillage,
        student.presentPostOffice,
        student.presentUnion,
        student.presentUpazila,
        student.presentDistrict,
        student.presentDivision,
      ].filter(Boolean);

  const combineProfAndIncome = (prof?: string, inc?: string) => {
    const p = prof && prof.trim() ? prof.trim() : '—';
    const i =
      inc !== undefined && inc !== null && String(inc).trim() !== ''
        ? `৳ ${formatNum(inc, isBn)}`
        : '';
    return i ? `${p}  |  ${i}` : p;
  };

  const todayFormatted = isBn
    ? toBengaliNumber(new Date().toLocaleDateString('en-GB'))
    : new Date().toLocaleDateString('en-GB');

  const yn = (v?: boolean) =>
    v === true ? (isBn ? 'হ্যাঁ' : 'Yes') : v === false ? (isBn ? 'না' : 'No') : isBn ? 'যাচাই হয়নি' : 'Pending';

  return (
    <div
      style={{
        width: `${A4_WIDTH_PX}px`,
        minHeight: `${A4_HEIGHT_PX}px`,
        backgroundColor: '#ffffff',
        color: '#0f172a',
        padding: '18px 24px',
        boxSizing: 'border-box',
        fontFamily: isBn
          ? "'Noto Serif Bengali', 'SolaimanLipi', 'Kalpurush', system-ui, sans-serif"
          : "system-ui, -apple-system, 'Segoe UI', sans-serif",
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
      }}
    >
      <div>
        {/* Compact Official Letterhead + BD Govt 35x45mm Photo */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            paddingBottom: '8px',
            borderBottom: '2px solid #0f172a',
            gap: '10px',
          }}
        >
          <div style={{ width: '60px', display: 'flex', justifyContent: 'center' }}>
            {(institution.logoUrl || institution.logo) && (
              <img
                src={institution.logoUrl || institution.logo}
                alt="Logo"
                style={{ width: '52px', height: '52px', objectFit: 'contain' }}
              />
            )}
          </div>
          <div style={{ flex: 1, textAlign: 'center' }}>
            <div style={{ fontSize: '18.5px', fontWeight: 800, color: '#0f172a', lineHeight: 1.18 }}>
              {isBn ? institution.nameBn || institution.name : institution.name}
            </div>
            <div style={{ fontSize: '10.5px', color: '#475569', marginTop: '2px' }}>
              {isBn ? institution.addressBn || institution.address : institution.address}
            </div>
            <div style={{ fontSize: '10px', color: '#475569', marginTop: '1px' }}>
              {institution.eiin ? `EIIN: ${formatNum(institution.eiin, isBn)}` : ''}
              {institution.mobile ? ` • ${isBn ? 'মোবাইল:' : 'Mobile:'} ${formatNum(institution.mobile, isBn)}` : ''}
              {institution.email ? ` • ${institution.email}` : ''}
            </div>
            <div
              style={{
                display: 'inline-block',
                marginTop: '5px',
                padding: '2.5px 14px',
                backgroundColor: '#1e1b4b',
                color: '#ffffff',
                borderRadius: '4px',
                fontSize: '11px',
                fontWeight: 700,
              }}
            >
              {isBn ? 'শিক্ষার্থীর পূর্ণাঙ্গ তথ্য বিবরণী (ভর্তি ও প্রোফাইল প্রতিবেদন)' : 'COMPLETE STUDENT ENROLLMENT & PROFILE REPORT'}
            </div>
          </div>
          <div style={{ width: '62px', display: 'flex', justifyContent: 'flex-end' }}>
            {student.photo || student.photoUrl ? (
              <img
                src={student.photo || student.photoUrl}
                alt="Student"
                style={{
                  width: '58px',
                  height: '74px',
                  objectFit: 'cover',
                  borderRadius: '4px',
                  border: '1px solid #64748b',
                }}
              />
            ) : (
              <div
                style={{
                  width: '58px',
                  height: '74px',
                  borderRadius: '4px',
                  border: '1px dashed #94a3b8',
                  backgroundColor: '#f8fafc',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: '9.5px',
                  color: '#94a3b8',
                }}
              >
                {isBn ? 'ছবি নেই' : 'No Photo'}
              </div>
            )}
          </div>
        </div>

        {/* 1. Academic & Identity (Stacked BN/EN student name + 3-pair dense academic row) */}
        <CompactSectionBar title={isBn ? '১. প্রাতিষ্ঠানিক ও মৌলিক পরিচয়' : '1. Academic & Identity Information'} />
        <DenseInfoTable
          pairsPerRow={2}
          items={[
            {
              label: isBn ? 'শিক্ষার্থীর নাম (বাংলা/ইংরেজি)' : 'Student Name (BN / EN)',
              value: <StackedBilingualName bn={student.nameBn} en={student.name} />,
            },
            {
              label: isBn ? 'শিক্ষার্থী আইডি ও ফরম নং' : 'Student ID & Form No',
              value: `${formatNum(student.studentId, isBn)}  |  ${isBn ? 'ফরম:' : 'Form:'} ${formatNum(student.formNo, isBn)}`,
            },
          ]}
        />
        <div style={{ marginTop: '-1px' }}>
          <DenseInfoTable
            pairsPerRow={3}
            items={[
              { label: isBn ? 'শ্রেণি' : 'Class', value: classLabel },
              { label: isBn ? 'রোল নম্বর' : 'Class Roll', value: formatNum(student.roll, isBn) },
              { label: isBn ? 'শাখা' : 'Section', value: sectionLabel },
              { label: isBn ? 'বিভাগ / গ্রুপ' : 'Group', value: groupLabel },
              {
                label: isBn ? 'সাল ও সেশন' : 'Year & Session',
                value: `${formatNum(student.year || student.admissionYear, isBn)} (${sessionLabel})`,
              },
              {
                label: isBn ? 'ভর্তির তারিখ' : 'Admission Date',
                value: formatNum(student.applicationDate, isBn),
              },
            ]}
          />
        </div>

        {/* 2. Personal & Demographic Details (Dense 3-pair layout) */}
        <CompactSectionBar title={isBn ? '২. ব্যক্তিগত ও জন্মসংক্রান্ত তথ্য' : '2. Personal & Demographic Details'} />
        <DenseInfoTable
          pairsPerRow={3}
          items={[
            { label: isBn ? 'জন্ম নিবন্ধন (১৭ ডিজিট)' : 'Birth Reg. No', value: formatNum(student.birthRegistrationNo, false) },
            { label: isBn ? 'জন্ম তারিখ' : 'Date of Birth', value: formatNum(student.dateOfBirth, isBn) },
            { label: isBn ? 'লিঙ্গ ও ধর্ম' : 'Gender & Religion', value: [student.gender, student.religion].filter(Boolean).join(' • ') || '—' },
            { label: isBn ? 'রক্তের গ্রুপ' : 'Blood Group', value: student.bloodGroup || '—' },
            { label: isBn ? 'জাতীয়তা ও বৈবাহিক' : 'Nationality/Marital', value: [student.nationality, student.maritalStatus].filter(Boolean).join(' • ') || '—' },
            { label: isBn ? 'প্রতিবন্ধিতা / মোবাইল' : 'Disability / Mobile', value: [student.disability, student.mobile ? formatNum(student.mobile, isBn) : ''].filter(Boolean).join(' • ') || '—' },
          ]}
        />

        {/* 3. Address (Full-row single lines saving vertical space) */}
        <CompactSectionBar title={isBn ? '৩. স্থায়ী ও বর্তমান ঠিকানা' : '3. Permanent & Present Address'} />
        <DenseInfoTable
          pairsPerRow={2}
          items={[
            {
              label: isBn ? 'স্থায়ী ঠিকানা' : 'Permanent Address',
              value: permAddressParts.join(', ') || '—',
              fullRow: true,
            },
            {
              label: isBn ? 'বর্তমান ঠিকানা' : 'Present Address',
              value: student.isAddressSame
                ? isBn
                  ? `স্থায়ী ঠিকানার অনুরূপ (${permAddressParts.join(', ') || '—'})`
                  : `Same as Permanent (${permAddressParts.join(', ') || '—'})`
                : presAddressParts.join(', ') || '—',
              fullRow: true,
            },
          ]}
        />

        {/* 4. Parents Information (Father left, Mother right: Stacked BN/EN names in same row, Profession & Income in same cell) */}
        <CompactSectionBar title={isBn ? '৪. পিতা ও মাতার তথ্য' : "4. Father's & Mother's Information"} />
        <DenseInfoTable
          pairsPerRow={2}
          items={[
            {
              label: isBn ? 'পিতার নাম (বাংলা/ইংরেজি)' : "Father's Name (BN/EN)",
              value: <StackedBilingualName bn={student.fatherNameBn} en={student.fatherName} />,
            },
            {
              label: isBn ? 'মাতার নাম (বাংলা/ইংরেজি)' : "Mother's Name (BN/EN)",
              value: <StackedBilingualName bn={student.motherNameBn} en={student.motherName} />,
            },
            {
              label: isBn ? 'পিতার এনআইডি ও জন্ম তারিখ' : 'Father NID & DOB',
              value: [
                student.fatherNidStatus === 'unavailable' ? (isBn ? 'এনআইডি নেই' : 'Unavailable') : formatNum(student.fatherNid, isBn),
                student.fatherDob ? `${isBn ? 'জন্ম:' : 'DOB:'} ${formatNum(student.fatherDob, isBn)}` : '',
              ]
                .filter(Boolean)
                .join('  |  '),
            },
            {
              label: isBn ? 'মাতার এনআইডি ও জন্ম তারিখ' : 'Mother NID & DOB',
              value: [
                student.motherNidStatus === 'unavailable' ? (isBn ? 'এনআইডি নেই' : 'Unavailable') : formatNum(student.motherNid, isBn),
                student.motherDob ? `${isBn ? 'জন্ম:' : 'DOB:'} ${formatNum(student.motherDob, isBn)}` : '',
              ]
                .filter(Boolean)
                .join('  |  '),
            },
            {
              label: isBn ? 'পিতার পেশা ও আয়' : 'Father Profession & Income',
              value: combineProfAndIncome(student.fatherProfession, student.fatherIncome),
            },
            {
              label: isBn ? 'মাতার পেশা ও আয়' : 'Mother Profession & Income',
              value: combineProfAndIncome(student.motherProfession, student.motherIncome),
            },
            {
              label: isBn ? 'পিতার মোবাইল ও অবস্থা' : 'Father Mobile & Status',
              value: `${formatNum(student.fatherMobile, isBn)}  (${student.parentsStatus || (isBn ? 'উভয়ই জীবিত' : 'Both Alive')})`,
            },
            {
              label: isBn ? 'মাতার মোবাইল' : 'Mother Mobile',
              value: formatNum(student.motherMobile, isBn),
            },
          ]}
        />

        {/* 5. Guardian & Siblings */}
        <CompactSectionBar title={isBn ? '৫. আইনগত অভিভাবক ও সহোদর তথ্য' : '5. Legal Guardian & Siblings'} />
        <DenseInfoTable
          pairsPerRow={2}
          items={[
            {
              label: isBn ? 'অভিভাবকের নাম (বাংলা/ইংরেজি)' : 'Guardian Name (BN/EN)',
              value: <StackedBilingualName bn={student.guardianName} en={student.guardianNameEn} />,
            },
            {
              label: isBn ? 'সম্পর্ক ও মোবাইল' : 'Relation & Mobile',
              value: `${student.guardianRelation || '—'}  |  ${formatNum(student.guardianMobile, isBn)}`,
            },
            {
              label: isBn ? 'অভিভাবকের এনআইডি ও জন্ম' : 'Guardian NID & DOB',
              value: [
                formatNum(student.guardianNid, isBn),
                student.guardianDob ? `${isBn ? 'জন্ম:' : 'DOB:'} ${formatNum(student.guardianDob, isBn)}` : '',
              ]
                .filter(Boolean)
                .join('  |  '),
            },
            {
              label: isBn ? 'অভিভাবকের পেশা ও আয়' : 'Guardian Prof. & Income',
              value: combineProfAndIncome(student.guardianProfession, student.guardianIncome),
            },
            ...(siblings.length > 0
              ? [
                  {
                    label: isBn ? 'অধ্যয়নরত সহোদর' : 'Enrolled Siblings',
                    value: siblings
                      .map(
                        (sb) =>
                          `${isBn ? sb.nameBn || sb.name : sb.name || sb.nameBn} (${sb.className || '—'}${sb.sectionName ? `, ${sb.sectionName}` : ''}${sb.roll ? `, ${isBn ? 'রোল' : 'Roll'} ${formatNum(sb.roll, isBn)}` : ''})`
                      )
                      .join(' ; '),
                    fullRow: true,
                  },
                ]
              : []),
          ]}
        />

        {/* 6. Previous Education, Payment, Facilities & Verification Summary */}
        <CompactSectionBar title={isBn ? '৬. পূর্ববর্তী শিক্ষা, ভর্তি ফি, বিশেষ সুবিধা ও যাচাই সারসংক্ষেপ' : '6. Previous Education, Fee, Facilities & Verification'} />
        <DenseInfoTable
          pairsPerRow={3}
          items={[
            { label: isBn ? 'পূর্ববর্তী প্রতিষ্ঠান' : 'Prev. School', value: student.prevSchoolName || '—' },
            {
              label: isBn ? 'পূর্বের শ্রেণি ও সন' : 'Prev. Class & Year',
              value: [student.prevClass, formatNum(student.prevPassingYear || student.passingYear, isBn)].filter((x) => x && x !== '—').join(' / ') || '—',
            },
            { label: isBn ? 'বোর্ড ও জিপিএ' : 'Board & GPA', value: [student.prevBoard || student.board, student.gpa ? `GPA ${formatNum(student.gpa, isBn)}` : ''].filter(Boolean).join(' • ') || '—' },
            {
              label: isBn ? 'রোল, রেজি. ও টিসি' : 'Roll, Reg & TC',
              value: [student.prevRoll || student.boardRollNo, student.prevRegistrationNo || student.registrationNo, student.prevTcNo ? `TC:${student.prevTcNo}` : ''].filter(Boolean).join(' / ') || '—',
            },
            {
              label: isBn ? 'ভর্তি ফি ও মাধ্যম' : 'Fee & Method',
              value: student.admissionPayment ? `৳ ${formatNum(student.admissionPayment, isBn)} (${student.paymentMethod || '—'})` : '—',
            },
            {
              label: isBn ? 'বিশেষ সুবিধা / কোটা' : 'Special Quota',
              value: facilityLabels.length > 0 ? facilityLabels.join(', ') : isBn ? 'প্রযোজ্য নয়' : 'None',
            },
            {
              label: isBn ? 'ডকুমেন্ট যাচাই' : 'Doc Verification',
              value: `${isBn ? 'জন্মসনদ:' : 'BRN:'} ${yn(dv.hasBirthCertBnEn)}  •  ${isBn ? 'পিতার NID:' : 'Father NID:'} ${yn(dv.fatherNidMatch)}  •  ${isBn ? 'মাতার NID:' : 'Mother NID:'} ${yn(dv.motherNidMatch)}  •  ${isBn ? 'অসঙ্গতি:' : 'Anomaly:'} ${yn(dv.hasAnomalies)}${dv.specialNote ? `  •  ${dv.specialNote}` : ''}`,
              fullRow: true,
            },
          ]}
        />
      </div>

      {/* Compact Official Signatures Footer */}
      <div
        style={{
          marginTop: '12px',
          paddingTop: '10px',
          borderTop: '1px solid #cbd5e1',
          display: 'grid',
          gridTemplateColumns: '1fr 1fr 1fr',
          gap: '18px',
          textAlign: 'center',
          fontSize: '10px',
        }}
      >
        <div>
          <div style={{ height: '28px', borderBottom: '1px dashed #64748b', width: '155px', margin: '0 auto 3px' }} />
          <div style={{ fontWeight: 700 }}>{isBn ? 'শিক্ষার্থী / অভিভাবকের স্বাক্ষর' : 'Guardian Signature'}</div>
        </div>
        <div>
          <div style={{ height: '28px', borderBottom: '1px dashed #64748b', width: '155px', margin: '0 auto 3px' }} />
          <div style={{ fontWeight: 700 }}>{isBn ? 'ভর্তি / যাচাইকারী কর্মকর্তা' : 'Verifying Officer'}</div>
          <div style={{ color: '#64748b', fontSize: '9.5px' }}>{todayFormatted}</div>
        </div>
        <div>
          <div
            style={{
              height: '28px',
              borderBottom: '1px dashed #64748b',
              width: '155px',
              margin: '0 auto 3px',
              display: 'flex',
              alignItems: 'flex-end',
              justifyContent: 'center',
            }}
          >
            {headSig.signatureUrl && (
              <img
                src={headSig.signatureUrl}
                alt="Signature"
                style={{ maxHeight: '26px', maxWidth: '125px', objectFit: 'contain' }}
              />
            )}
          </div>
          <div style={{ fontWeight: 700 }}>{isBn ? 'প্রতিষ্ঠান প্রধানের স্বাক্ষর ও সিল' : 'Head of Institution'}</div>
        </div>
      </div>
    </div>
  );
};

/**
 * Generates and downloads a complete 1-page A4 Student Enrollment & Profile Report PDF.
 */
export async function downloadFullStudentReportPdf(
  student: Student,
  institution: Institution,
  language: Language = 'bn',
  options?: { staff?: StaffMember[]; facilities?: MasterLookupItem[] }
): Promise<boolean> {
  const staging = document.createElement('div');
  staging.style.position = 'fixed';
  staging.style.left = '-10000px';
  staging.style.top = '0';
  staging.style.width = `${A4_WIDTH_PX}px`;
  staging.style.background = '#ffffff';
  staging.style.zIndex = '-9999';
  document.body.appendChild(staging);

  const root = createRoot(staging);
  try {
    root.render(
      <FullStudentReportDocument
        student={student}
        institution={institution}
        language={language}
        staff={options?.staff}
        facilities={options?.facilities}
      />
    );
    await waitForFontsAndImages(staging);
    const target = (staging.firstElementChild as HTMLElement) || staging;
    const contentHeight = Math.max(target.scrollHeight, A4_HEIGHT_PX);

    const fullImgData = await toJpeg(target, {
      quality: 0.96,
      pixelRatio: 2,
      backgroundColor: '#ffffff',
      cacheBust: true,
      width: A4_WIDTH_PX,
      height: contentHeight,
    });

    const pdf = new jsPDF({
      orientation: 'portrait',
      unit: 'mm',
      format: 'a4',
      compress: true,
    });

    addSinglePageA4Image(pdf, fullImgData, A4_WIDTH_PX, contentHeight);

    const safeId = (student.studentId || student.id || 'Student').replace(/[^a-zA-Z0-9_-]/g, '_');
    return await savePdfWithFilePicker(pdf, `Full_Student_Report_${safeId}.pdf`);
  } finally {
    root.unmount();
    if (staging.parentNode) staging.parentNode.removeChild(staging);
  }
}
