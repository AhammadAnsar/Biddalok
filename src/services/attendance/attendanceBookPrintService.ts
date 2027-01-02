import type { AcademicClass, AcademicSection, Institution, StaffMember, Student } from '../../types';
import type { Holiday } from '../../types/staffHr';
import { isHolidayDate } from './attendanceRulesEngine';
import { toBengaliNumber } from '../../utils/bengaliUtils';
import type { MonthlyRegisterRow } from './attendanceStudioService';

export type BookFillMode = 'filled' | 'blank_roster' | 'fully_blank';
export type BookPaperSize = 'A4' | 'A3' | 'Legal' | 'Letter';

const MONTHS_BN = [
  'জানুয়ারি', 'ফেব্রুয়ারি', 'মার্চ', 'এপ্রিল', 'মে', 'জুন',
  'জুলাই', 'আগস্ট', 'সেপ্টেম্বর', 'অক্টোবর', 'নভেম্বর', 'ডিসেম্বর',
];
const MONTHS_EN = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];
const WEEKDAYS_SHORT_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const WEEKDAYS_SHORT_BN = ['রবি', 'সোম', 'মঙ্গল', 'বুধ', 'বৃহঃ', 'শুক্র', 'শনি'];

function esc(val: unknown): string {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export type StaffRegisterCategory = 'all' | 'teachers' | 'staff';

const NON_TEACHING_KEYWORDS = [
  'office', 'clerk', 'assistant', 'peon', 'mlss', 'guard', 'night', 'cleaner', 'aya',
  'driver', 'librarian', 'lab', 'computer operator', 'accountant', 'cashier', 'security',
  'অফিস', 'করণিক', 'সহকারী হিসাব', 'হিসাবরক্ষক', 'দপ্তরী', 'পিয়ন', 'নৈশ', 'প্রহরী',
  'পরিচ্ছন্নতা', 'আয়া', 'মালি', 'নিরাপত্তা', 'কম্পিউটার অপারেটর', 'ল্যাব সহকারী',
];

const TEACHING_KEYWORDS = [
  'teacher', 'headmaster', 'head teacher', 'principal', 'vice principal', 'lecturer',
  'professor', 'superintendent', 'muhaddis', 'mufassir', 'maulvi', 'qari',
  'instructor', 'demonstrator',
  'শিক্ষক', 'প্রধান শিক্ষক', 'সহকারী প্রধান', 'অধ্যক্ষ', 'উপাধ্যক্ষ', 'প্রভাষক',
  'অধ্যাপক', 'সুপার', 'সহ-সুপার', 'মৌলভী', 'ক্বারী', 'ইবতেদায়ী', 'ইন্সট্রাক্টর',
];

export function isTeachingStaffMember(member: StaffMember): boolean {
  const combined = `${member.designation || ''} ${member.designationBn || ''} ${member.role || ''}`.toLowerCase();
  if (TEACHING_KEYWORDS.some((kw) => combined.includes(kw))) return true;
  if (NON_TEACHING_KEYWORDS.some((kw) => combined.includes(kw))) return false;
  return member.role === 'teacher' || member.role === 'super_admin';
}

export function filterStaffByRegisterCategory(
  staffList: StaffMember[],
  category: StaffRegisterCategory = 'all'
): StaffMember[] {
  if (category === 'teachers') return staffList.filter(isTeachingStaffMember);
  if (category === 'staff') return staffList.filter((m) => !isTeachingStaffMember(m));
  return staffList;
}

/**
 * Resolves offline bundled Noto Serif Bengali woff2 fonts so Attendance Books render
 * crisp Bengali conjuncts with zero internet dependency in Electron & PWA.
 */
export function buildOfflineNotoSerifBengaliCss(): string {
  const baseHref =
    typeof document !== 'undefined' && document.baseURI
      ? document.baseURI
      : typeof window !== 'undefined' && window.location?.href
      ? window.location.href
      : 'http://localhost/';
  const resolveFont = (file: string) => {
    try {
      return new URL(`fonts/${file}`, baseHref).href;
    } catch {
      return `./fonts/${file}`;
    }
  };
  return `
  @font-face {
    font-family: 'Noto Serif Bengali';
    src: url('${resolveFont('noto-serif-bengali-400.woff2')}') format('woff2');
    font-weight: 400;
    font-style: normal;
    font-display: swap;
  }
  @font-face {
    font-family: 'Noto Serif Bengali';
    src: url('${resolveFont('noto-serif-bengali-600.woff2')}') format('woff2');
    font-weight: 600;
    font-style: normal;
    font-display: swap;
  }
  @font-face {
    font-family: 'Noto Serif Bengali';
    src: url('${resolveFont('noto-serif-bengali-700.woff2')}') format('woff2');
    font-weight: 700;
    font-style: normal;
    font-display: swap;
  }`;
}

export function openPrintDocument(html: string, title: string): void {
  // IMPORTANT: Do NOT pass 'noopener,noreferrer' to window.open — per HTML spec that forces
  // window.open to return null, making document.write impossible and breaking Attendance Book printing.
  const win = typeof window !== 'undefined' ? window.open('', '_blank', 'width=1200,height=850') : null;
  if (win && win.document) {
    win.document.open();
    win.document.write(html);
    win.document.close();
    win.document.title = title;
    try {
      win.opener = null;
    } catch {
      // ignore read-only opener in strict sandboxes
    }
    const triggerPrint = () => {
      try {
        win.focus();
        win.print();
      } catch {
        // ignore if user closed window early
      }
    };
    const fontsReady = (win.document as any).fonts?.ready;
    if (fontsReady && typeof fontsReady.then === 'function') {
      fontsReady.then(() => setTimeout(triggerPrint, 120)).catch(() => setTimeout(triggerPrint, 350));
    } else {
      setTimeout(triggerPrint, 350);
    }
    return;
  }

  // Fallback when popups are blocked: print via a temporary hidden iframe in the current document
  if (typeof document !== 'undefined' && document.body) {
    const iframe = document.createElement('iframe');
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    iframe.setAttribute('aria-hidden', 'true');
    document.body.appendChild(iframe);
    const doc = iframe.contentDocument || iframe.contentWindow?.document;
    if (doc && iframe.contentWindow) {
      doc.open();
      doc.write(html);
      doc.close();
      doc.title = title;
      const cleanup = () => {
        setTimeout(() => {
          if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
        }, 1500);
      };
      setTimeout(() => {
        try {
          iframe.contentWindow?.focus();
          iframe.contentWindow?.print();
        } finally {
          cleanup();
        }
      }, 350);
      return;
    }
    if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
  }

  throw new Error('Unable to open print preview in this runtime.');
}

/**
 * Generates and opens the print-ready Student Hajira Khata (দৈনিক শিক্ষার্থী হাজিরা বহি)
 * matching the traditional Bangladesh classroom register layout (with vertical weekday subheaders,
 * holiday highlights, repeated headers across pages, and filled / blank-roster / fully-blank modes).
 */
export function buildStudentHajiraKhataHtml(params: {
  institution?: Institution | null;
  isBn: boolean;
  yearMonth: string; // YYYY-MM
  classObj?: AcademicClass | null;
  sectionObj?: AcademicSection | null;
  rows: MonthlyRegisterRow[];
  holidays: Holiday[];
  weeklyHolidays: number[];
  fillMode: BookFillMode;
  blankRowCount?: number;
  paperSize?: BookPaperSize;
}): string {
  const {
    institution,
    isBn,
    yearMonth,
    classObj,
    sectionObj,
    rows,
    holidays,
    weeklyHolidays,
    fillMode,
    blankRowCount = 35,
    paperSize = 'A4',
  } = params;

  const [yearNum, monthNum] = yearMonth.split('-').map(Number);
  const daysInMonth = new Date(yearNum, monthNum, 0).getDate();
  const monthLabel = isBn ? MONTHS_BN[(monthNum || 1) - 1] : MONTHS_EN[(monthNum || 1) - 1];
  const yearLabel = isBn ? toBengaliNumber(yearNum) : String(yearNum);
  const fmt = (v: string | number) => (isBn ? toBengaliNumber(v) : String(v));

  const instName = (isBn ? institution?.nameBn || institution?.name : institution?.name || institution?.nameBn) || '';
  const instAddr = (isBn ? institution?.addressBn || institution?.address : institution?.address || institution?.addressBn) || '';
  const classLabel = classObj ? (isBn ? classObj.nameBn || classObj.name : classObj.name) : isBn ? 'সকল শ্রেণি' : 'All Classes';
  const sectionLabel = sectionObj ? (isBn ? sectionObj.nameBn || sectionObj.name : sectionObj.name) : '—';

  const dayMeta = Array.from({ length: daysInMonth }, (_, i) => {
    const day = i + 1;
    const dateStr = `${yearMonth}-${String(day).padStart(2, '0')}`;
    const dObj = new Date(yearNum, monthNum - 1, day);
    const dow = dObj.getDay();
    const hol = isHolidayDate(dateStr, holidays, weeklyHolidays, 'student');
    return {
      day,
      weekday: isBn ? WEEKDAYS_SHORT_BN[dow] : WEEKDAYS_SHORT_EN[dow],
      isHoliday: hol.isHoliday,
    };
  });

  const displayRows: Array<{
    sl: string;
    name: string;
    days: Record<number, string>;
    present: string;
    absent: string;
  }> =
    fillMode === 'fully_blank'
      ? Array.from({ length: Math.max(10, Math.min(100, blankRowCount)) }, (_, idx) => ({
          sl: fmt(idx + 1),
          name: '',
          days: {},
          present: '',
          absent: '',
        }))
      : rows.map((r, idx) => ({
          sl: r.code ? fmt(r.code) : fmt(idx + 1),
          name: r.name,
          days: fillMode === 'filled' ? r.days : {},
          present: fillMode === 'filled' ? fmt(r.presentDays) : '',
          absent: fillMode === 'filled' ? fmt(r.absentDays) : '',
        }));

  const dayHeaderTop = dayMeta
    .map(
      (d) =>
        `<th class="day-col ${d.isHoliday ? 'hol' : ''}">${fmt(d.day)}</th>`
    )
    .join('');

  const dayHeaderSub = dayMeta
    .map(
      (d) =>
        `<th class="day-sub ${d.isHoliday ? 'hol' : ''}"><span>${esc(d.weekday)}</span></th>`
    )
    .join('');

  const bodyHtml = displayRows
    .map((r) => {
      const cells = dayMeta
        .map((d) => {
          const mark = r.days[d.day] || '';
          const markCls =
            mark === 'P' || mark === 'L'
              ? 'm-p'
              : mark === 'A'
              ? 'm-a'
              : mark === 'LV'
              ? 'm-lv'
              : '';
          return `<td class="day-cell ${d.isHoliday ? 'hol' : ''} ${markCls}">${d.isHoliday && !mark ? '' : esc(mark)}</td>`;
        })
        .join('');
      return `<tr>
        <td class="sl-cell">${esc(r.sl)}</td>
        <td class="name-cell">${esc(r.name)}</td>
        ${cells}
        <td class="tot-cell">${esc(r.present)}</td>
        <td class="tot-cell">${esc(r.absent)}</td>
      </tr>`;
    })
    .join('');

  return `<!DOCTYPE html>
<html lang="${isBn ? 'bn' : 'en'}">
<head>
<meta charset="UTF-8" />
<title>${esc(isBn ? 'দৈনিক শিক্ষার্থী হাজিরা বহি' : 'Daily Student Attendance Register')}</title>
<style>
  ${buildOfflineNotoSerifBengaliCss()}
  @page {
    size: ${paperSize} landscape;
    margin: 10mm 10mm 10mm 14mm;
  }
  * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body {
    font-family: 'Noto Serif Bengali', 'SolaimanLipi', serif;
    color: #0f172a;
    margin: 0;
    padding: 0;
    font-size: 10px;
  }
  .header { text-align: center; margin-bottom: 6px; }
  .inst-name { font-size: 16px; font-weight: 700; margin: 0; }
  .inst-sub { font-size: 10px; color: #334155; margin: 1px 0 4px; }
  .doc-title {
    display: inline-block;
    font-size: 13px;
    font-weight: 700;
    border-bottom: 1.5px solid #0f172a;
    padding: 0 12px 2px;
  }
  .meta-bar {
    display: flex;
    justify-content: space-between;
    font-size: 10.5px;
    font-weight: 600;
    margin: 6px 0;
    padding: 4px 8px;
    border: 1px solid #334155;
    background: #f8fafc;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    table-layout: fixed;
  }
  thead { display: table-header-group; }
  tr { page-break-inside: avoid; }
  th, td {
    border: 1px solid #334155;
    padding: 2px;
    text-align: center;
    vertical-align: middle;
  }
  th { background: #f1f5f9; font-weight: 700; }
  .sl-col { width: 34px; }
  .name-col { width: 155px; text-align: left; padding-left: 5px; }
  .day-col { width: 19px; font-size: 9px; padding: 2px 0; }
  .day-sub { height: 34px; padding: 1px 0; font-size: 8px; font-weight: 600; }
  .day-sub span {
    writing-mode: vertical-rl;
    transform: rotate(180deg);
    display: inline-block;
    line-height: 1;
  }
  .tot-col { width: 36px; font-size: 9px; }
  .sl-cell { font-weight: 600; font-size: 9.5px; }
  .name-cell { text-align: left; padding: 2px 5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; height: 21px; }
  .day-cell { font-size: 8.5px; font-weight: 700; height: 21px; }
  .tot-cell { font-weight: 700; font-size: 9.5px; }
  .hol { background: #fee2e2 !important; color: #991b1b; }
  .m-p { color: #065f46; }
  .m-a { color: #b91c1c; }
  .m-lv { color: #0369a1; }
  .sign-row {
    display: flex;
    justify-content: space-between;
    margin-top: 24px;
    padding: 0 18px;
    font-size: 10.5px;
    font-weight: 600;
  }
  .sign-box { border-top: 1px solid #334155; padding-top: 3px; min-width: 150px; text-align: center; }
</style>
</head>
<body>
  <div class="header">
    <div class="inst-name">${esc(instName)}</div>
    ${instAddr ? `<div class="inst-sub">${esc(instAddr)}${institution?.eiin ? ` • EIIN: ${esc(institution.eiin)}` : ''}</div>` : ''}
    <div class="doc-title">${esc(isBn ? 'দৈনিক শিক্ষার্থী হাজিরা বহি' : 'Daily Student Attendance Register')}</div>
  </div>
  <div class="meta-bar">
    <span>${isBn ? 'শ্রেণি' : 'Class'}: ${esc(classLabel)}</span>
    <span>${isBn ? 'শাখা / বিভাগ' : 'Section'}: ${esc(sectionLabel)}</span>
    <span>${isBn ? 'মাসের নাম' : 'Month'}: ${esc(monthLabel)}</span>
    <span>${isBn ? 'সাল' : 'Year'}: ${esc(yearLabel)}</span>
  </div>
  <table>
    <thead>
      <tr>
        <th rowspan="2" class="sl-col">${isBn ? 'ক্রমিক / রোল' : 'Roll'}</th>
        <th rowspan="2" class="name-col">${isBn ? 'শিক্ষার্থীর নাম' : 'Student Name'}</th>
        ${dayHeaderTop}
        <th rowspan="2" class="tot-col">${isBn ? 'উপস্থিত' : 'Pres.'}</th>
        <th rowspan="2" class="tot-col">${isBn ? 'অনুপস্থিত' : 'Abs.'}</th>
      </tr>
      <tr>
        ${dayHeaderSub}
      </tr>
    </thead>
    <tbody>
      ${bodyHtml}
    </tbody>
  </table>
  <div class="sign-row">
    <div class="sign-box">${isBn ? 'শ্রেণি শিক্ষকের স্বাক্ষর' : 'Class Teacher Signature'}</div>
    <div class="sign-box">${isBn ? 'প্রধান শিক্ষক / অধ্যক্ষের স্বাক্ষর' : 'Head Teacher / Principal Signature'}</div>
  </div>
</body>
</html>`;
}

export function printStudentHajiraKhata(params: Parameters<typeof buildStudentHajiraKhataHtml>[0]): void {
  const html = buildStudentHajiraKhataHtml(params);
  openPrintDocument(html, `Student_Hajira_Khata_${params.yearMonth}`);
}

/**
 * Generates and opens the print-ready Teacher & Staff Attendance Register Book
 * inspired by the A3 Portrait facing-page register format:
 * - Cover page with institution details & year
 * - Annual holiday schedule page from canonical holidays
 * - Facing monthly pages (12 staff per page = 24 per spread) with vertical name/designation headers,
 *   red holiday/weekend rows, and 14mm alternating binding gutter for duplex printing.
 */
export function buildStaffAttendanceBookHtml(params: {
  institution?: Institution | null;
  isBn: boolean;
  year: number;
  months: number[]; // 1..12
  staffList: StaffMember[];
  staffCategory?: StaffRegisterCategory;
  holidays: Holiday[];
  weeklyHolidays: number[];
  fillMode: BookFillMode;
  recordsByStaffDate?: Map<string, string>; // key: `${staffId}|${YYYY-MM-DD}` -> mark
  paperSize?: 'A3' | 'A4';
  includeCover?: boolean;
  includeHolidayPage?: boolean;
}): string {
  const {
    institution,
    isBn,
    year,
    months,
    staffList,
    staffCategory = 'all',
    holidays,
    weeklyHolidays,
    fillMode,
    recordsByStaffDate,
    paperSize = 'A3',
    includeCover = true,
    includeHolidayPage = true,
  } = params;

  const fmt = (v: string | number) => (isBn ? toBengaliNumber(v) : String(v));
  const instName = (isBn ? institution?.nameBn || institution?.name : institution?.name || institution?.nameBn) || '';
  const instAddr = (isBn ? institution?.addressBn || institution?.address : institution?.address || institution?.addressBn) || '';

  const registerTitle =
    staffCategory === 'teachers'
      ? isBn
        ? 'শিক্ষক হাজিরা বহি'
        : 'Teacher Attendance Register'
      : staffCategory === 'staff'
      ? isBn
        ? 'কর্মচারী হাজিরা বহি'
        : 'Staff Attendance Register'
      : isBn
      ? 'শিক্ষক ও কর্মচারী হাজিরা বহি'
      : 'Teacher & Staff Attendance Register';

  const scopedStaff = filterStaffByRegisterCategory(staffList, staffCategory);

  const effectiveStaff: Array<{ id: string; name: string; designation: string }> =
    fillMode === 'fully_blank'
      ? Array.from({ length: 24 }, (_, idx) => ({
          id: `blank_${idx}`,
          name: '',
          designation: '',
        }))
      : scopedStaff.map((s) => ({
          id: s.id,
          name: isBn ? s.nameBn || s.name : s.name,
          designation: isBn ? s.designationBn || s.designation || '' : s.designation || '',
        }));

  // Chunk into pages of 12 staff each (facing spread = 24)
  const chunks: Array<Array<{ id: string; name: string; designation: string }>> = [];
  for (let i = 0; i < Math.max(12, effectiveStaff.length); i += 12) {
    const slice = effectiveStaff.slice(i, i + 12);
    while (slice.length < 12) {
      slice.push({ id: `pad_${i}_${slice.length}`, name: '', designation: '' });
    }
    chunks.push(slice);
  }

  const yearHolidays = holidays
    .filter((h) => h.date.startsWith(`${year}-`) && !h.isWorkingDay && (h.appliesTo || 'all') !== 'students')
    .sort((a, b) => a.date.localeCompare(b.date));

  let pagesHtml = '';

  if (includeCover) {
    pagesHtml += `
      <section class="page cover-page gutter-left">
        <div class="cover-frame">
          <div class="cover-inst">${esc(instName)}</div>
          ${instAddr ? `<div class="cover-addr">${esc(instAddr)}</div>` : ''}
          ${institution?.eiin ? `<div class="cover-eiin">EIIN: ${esc(institution.eiin)}</div>` : ''}
          <div class="cover-rule"></div>
          <h1 class="cover-title">${esc(registerTitle)}</h1>
          <div class="cover-year">${isBn ? `শিক্ষাবর্ষ / সাল: ${fmt(year)}` : `Year: ${year}`}</div>
          <div class="cover-footer">
            ${isBn ? 'প্রতিষ্ঠানের অফিসিয়াল রেকর্ড • বিদ্যালোক হাজিরা স্টুডিও' : 'Official Institutional Record • Biddalok Attendance Studio'}
          </div>
        </div>
      </section>
    `;
  }

  if (includeHolidayPage) {
    const holRows =
      yearHolidays.length === 0
        ? `<tr><td colspan="3" style="text-align:center;color:#64748b;padding:12px;">${isBn ? 'এই বছরের কোনো ছুটি তালিকাভুক্ত নেই।' : 'No holidays listed for this year.'}</td></tr>`
        : yearHolidays
            .map(
              (h, i) => `<tr>
                <td style="text-align:center;width:48px;">${fmt(i + 1)}</td>
                <td style="text-align:center;width:120px;font-family:monospace;">${esc(fmt(h.date))}</td>
                <td style="text-align:left;padding-left:8px;">${esc(isBn ? h.nameBn || h.name : h.name)}</td>
              </tr>`
            )
            .join('');

    pagesHtml += `
      <section class="page gutter-right">
        <div class="page-head">
          <div class="page-inst">${esc(instName)}</div>
          <div class="page-title">${isBn ? `বার্ষিক ছুটির তালিকা — ${fmt(year)}` : `Annual Holiday Schedule — ${year}`}</div>
        </div>
        <table class="hol-table">
          <thead>
            <tr>
              <th>${isBn ? 'ক্রমিক' : 'SL'}</th>
              <th>${isBn ? 'তারিখ' : 'Date'}</th>
              <th style="text-align:left;padding-left:8px;">${isBn ? 'ছুটির বিবরণ' : 'Holiday Description'}</th>
            </tr>
          </thead>
          <tbody>${holRows}</tbody>
        </table>
      </section>
    `;
  }

  let pageCounter = 0;
  for (const month of months) {
    const ym = `${year}-${String(month).padStart(2, '0')}`;
    const daysInMonth = new Date(year, month, 0).getDate();
    const monthLabel = isBn ? MONTHS_BN[month - 1] : MONTHS_EN[month - 1];

    chunks.forEach((group, chunkIdx) => {
      pageCounter += 1;
      const gutterClass = pageCounter % 2 === 1 ? 'gutter-left' : 'gutter-right';

      const staffColsHead = group
        .map(
          (st) => `<th class="v-head">
            <div class="v-inner">
              <div class="v-name">${esc(st.name)}</div>
              ${st.designation ? `<div class="v-desig">${esc(st.designation)}</div>` : ''}
            </div>
          </th>`
        )
        .join('');

      const dayRowsHtml = Array.from({ length: daysInMonth }, (_, dIdx) => {
        const day = dIdx + 1;
        const dateStr = `${ym}-${String(day).padStart(2, '0')}`;
        const dow = new Date(year, month - 1, day).getDay();
        const weekday = isBn ? WEEKDAYS_SHORT_BN[dow] : WEEKDAYS_SHORT_EN[dow];
        const hol = isHolidayDate(dateStr, holidays, weeklyHolidays, 'staff');

        const cells = group
          .map((st) => {
            if (fillMode !== 'filled' || !st.name) {
              return `<td class="sig-cell ${hol.isHoliday ? 'hol-row' : ''}"></td>`;
            }
            const mark = recordsByStaffDate?.get(`${st.id}|${dateStr}`) || '';
            return `<td class="sig-cell ${hol.isHoliday ? 'hol-row' : ''}">${esc(mark)}</td>`;
          })
          .join('');

        return `<tr class="${hol.isHoliday ? 'hol-row' : ''}">
          <td class="date-col">${fmt(day)} <span class="wd">${esc(weekday)}</span></td>
          ${cells}
        </tr>`;
      }).join('');

      pagesHtml += `
        <section class="page ${gutterClass}">
          <div class="page-head-row">
            <div>
              <strong>${esc(instName)}</strong> — ${esc(registerTitle)}
            </div>
            <div>
              <strong>${esc(monthLabel)} ${fmt(year)}</strong>
              (${isBn ? `পাতা ${fmt(chunkIdx + 1)}/${fmt(chunks.length)}` : `Page ${chunkIdx + 1}/${chunks.length}`})
            </div>
          </div>
          <table class="reg-table">
            <thead>
              <tr>
                <th class="date-head">${isBn ? 'তারিখ / বার' : 'Date / Day'}</th>
                ${staffColsHead}
              </tr>
            </thead>
            <tbody>
              ${dayRowsHtml}
            </tbody>
          </table>
          <div class="page-sign">
            <span>${isBn ? 'প্রধান শিক্ষক / অধ্যক্ষের স্বাক্ষর ও সিল' : 'Head Teacher / Principal Signature & Seal'}</span>
          </div>
        </section>
      `;
    });
  }

  return `<!DOCTYPE html>
<html lang="${isBn ? 'bn' : 'en'}">
<head>
<meta charset="UTF-8" />
<title>${esc(isBn ? 'শিক্ষক ও কর্মচারী হাজিরা বহি' : 'Teacher & Staff Attendance Register')}</title>
<style>
  ${buildOfflineNotoSerifBengaliCss()}
  @page {
    size: ${paperSize} portrait;
    margin: 10mm;
  }
  * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body {
    font-family: 'Noto Serif Bengali', 'SolaimanLipi', serif;
    color: #0f172a;
    margin: 0;
    padding: 0;
    font-size: ${paperSize === 'A3' ? '11px' : '9px'};
  }
  .page {
    page-break-after: always;
    min-height: 100%;
    padding-top: 2mm;
    padding-bottom: 2mm;
  }
  .page:last-child { page-break-after: auto; }
  .gutter-left { padding-left: 14mm; padding-right: 4mm; }
  .gutter-right { padding-left: 4mm; padding-right: 14mm; }
  .cover-page {
    display: flex;
    align-items: center;
    justify-content: center;
    min-height: ${paperSize === 'A3' ? '390mm' : '270mm'};
  }
  .cover-frame {
    width: 100%;
    border: 3px double #1e293b;
    padding: 40mm 20mm;
    text-align: center;
  }
  .cover-inst { font-size: 26px; font-weight: 700; }
  .cover-addr { font-size: 13px; color: #334155; margin-top: 6px; }
  .cover-eiin { font-size: 12px; font-family: monospace; margin-top: 4px; }
  .cover-rule { width: 120px; height: 2px; background: #0f172a; margin: 26px auto; }
  .cover-title { font-size: 28px; font-weight: 700; margin: 0 0 14px; }
  .cover-year { font-size: 18px; font-weight: 600; color: #1e293b; }
  .cover-footer { margin-top: 60mm; font-size: 11px; color: #64748b; }
  .page-head { text-align: center; margin-bottom: 12px; }
  .page-inst { font-size: 18px; font-weight: 700; }
  .page-title { font-size: 14px; font-weight: 600; margin-top: 4px; }
  .page-head-row {
    display: flex;
    justify-content: space-between;
    font-size: ${paperSize === 'A3' ? '12px' : '10px'};
    border-bottom: 1.5px solid #0f172a;
    padding-bottom: 4px;
    margin-bottom: 6px;
  }
  table { width: 100%; border-collapse: collapse; table-layout: fixed; }
  th, td { border: 1px solid #334155; padding: 2px; text-align: center; vertical-align: middle; }
  .hol-table th { background: #f1f5f9; padding: 6px; }
  .hol-table td { padding: 5px; }
  .date-head { width: ${paperSize === 'A3' ? '68px' : '54px'}; background: #f1f5f9; font-weight: 700; }
  .v-head {
    height: ${paperSize === 'A3' ? '125px' : '92px'};
    background: #f8fafc;
    vertical-align: bottom;
    padding: 4px 2px;
  }
  .v-inner {
    writing-mode: vertical-rl;
    transform: rotate(180deg);
    margin: 0 auto;
    max-height: ${paperSize === 'A3' ? '115px' : '84px'};
    overflow: hidden;
    text-align: left;
  }
  .v-name { font-weight: 700; font-size: ${paperSize === 'A3' ? '11px' : '9px'}; }
  .v-desig { font-size: ${paperSize === 'A3' ? '9px' : '7.5px'}; color: #475569; }
  .date-col { font-weight: 700; text-align: left; padding-left: 5px; height: ${paperSize === 'A3' ? '26px' : '19px'}; }
  .wd { font-weight: 400; font-size: 0.85em; color: #475569; margin-left: 3px; }
  .sig-cell { height: ${paperSize === 'A3' ? '26px' : '19px'}; font-weight: 600; }
  .hol-row { background: #fee2e2 !important; color: #991b1b; }
  .page-sign { margin-top: 12px; text-align: right; font-weight: 600; }
</style>
</head>
<body>
  ${pagesHtml}
</body>
</html>`;
}

export function printStaffAttendanceBook(params: Parameters<typeof buildStaffAttendanceBookHtml>[0]): void {
  const html = buildStaffAttendanceBookHtml(params);
  const cat = params.staffCategory || 'all';
  openPrintDocument(html, `Staff_Attendance_Book_${cat}_${params.year}`);
}

/**
 * Generates a complete 12-month Student Annual Attendance Book (বার্ষিক শিক্ষার্থী হাজিরা বহি):
 * - Institutional Cover Page
 * - Annual Student Holiday Calendar
 * - All 12 Monthly Hajira Khata pages (or selected months)
 * - Annual Student Attendance Summary table
 */
export function buildStudentAnnualAttendanceBookHtml(params: {
  institution?: Institution | null;
  isBn: boolean;
  year: number;
  months?: number[]; // default 1..12
  classObj?: AcademicClass | null;
  sectionObj?: AcademicSection | null;
  monthlyRowsByMonth: Record<number, MonthlyRegisterRow[]>;
  holidays: Holiday[];
  weeklyHolidays: number[];
  fillMode: BookFillMode;
  blankRowCount?: number;
  paperSize?: BookPaperSize;
  includeCover?: boolean;
  includeHolidayPage?: boolean;
}): string {
  const {
    institution,
    isBn,
    year,
    months = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
    classObj,
    sectionObj,
    monthlyRowsByMonth,
    holidays,
    weeklyHolidays,
    fillMode,
    blankRowCount = 35,
    paperSize = 'A4',
    includeCover = true,
    includeHolidayPage = true,
  } = params;

  const fmt = (v: string | number) => (isBn ? toBengaliNumber(v) : String(v));
  const instName = (isBn ? institution?.nameBn || institution?.name : institution?.name || institution?.nameBn) || '';
  const instAddr = (isBn ? institution?.addressBn || institution?.address : institution?.address || institution?.addressBn) || '';
  const classLabel = classObj ? (isBn ? classObj.nameBn || classObj.name : classObj.name) : isBn ? 'সকল শ্রেণি' : 'All Classes';
  const sectionLabel = sectionObj ? (isBn ? sectionObj.nameBn || sectionObj.name : sectionObj.name) : '—';

  const studentHolidays = holidays
    .filter((h) => h.date.startsWith(`${year}-`) && !h.isWorkingDay && (h.appliesTo || 'all') !== 'staff')
    .sort((a, b) => a.date.localeCompare(b.date));

  let sectionsHtml = '';

  if (includeCover) {
    sectionsHtml += `
      <section class="page cover-page">
        <div class="cover-frame">
          <div class="cover-inst">${esc(instName)}</div>
          ${instAddr ? `<div class="cover-addr">${esc(instAddr)}</div>` : ''}
          ${institution?.eiin ? `<div class="cover-eiin">EIIN: ${esc(institution.eiin)}</div>` : ''}
          <div class="cover-rule"></div>
          <h1 class="cover-title">${isBn ? 'বার্ষিক শিক্ষার্থী হাজিরা বহি' : 'Annual Student Attendance Register'}</h1>
          <div class="cover-meta">${isBn ? 'শ্রেণি' : 'Class'}: ${esc(classLabel)} &nbsp;|&nbsp; ${isBn ? 'শাখা' : 'Section'}: ${esc(sectionLabel)}</div>
          <div class="cover-year">${isBn ? `শিক্ষাবর্ষ: ${fmt(year)}` : `Academic Year: ${year}`}</div>
          <div class="cover-footer">${isBn ? 'অফিসিয়াল শ্রেণি হাজিরা বহি • বিদ্যালোক' : 'Official Class Attendance Book • Biddalok'}</div>
        </div>
      </section>
    `;
  }

  if (includeHolidayPage) {
    const holRows =
      studentHolidays.length === 0
        ? `<tr><td colspan="3" style="text-align:center;color:#64748b;padding:10px;">${isBn ? 'এই বছরের কোনো শিক্ষার্থী ছুটি তালিকাভুক্ত নেই।' : 'No student holidays listed for this year.'}</td></tr>`
        : studentHolidays
            .map(
              (h, idx) => `<tr>
                <td style="width:45px;">${fmt(idx + 1)}</td>
                <td style="width:110px;font-family:monospace;">${esc(fmt(h.date))}</td>
                <td style="text-align:left;padding-left:8px;">${esc(isBn ? h.nameBn || h.name : h.name)}</td>
              </tr>`
            )
            .join('');
    sectionsHtml += `
      <section class="page">
        <div class="header">
          <div class="inst-name">${esc(instName)}</div>
          <div class="doc-title">${isBn ? `বার্ষিক শিক্ষার্থী ছুটির তালিকা — ${fmt(year)}` : `Annual Student Holiday Calendar — ${year}`}</div>
        </div>
        <table>
          <thead>
            <tr>
              <th>${isBn ? 'ক্রমিক' : 'SL'}</th>
              <th>${isBn ? 'তারিখ' : 'Date'}</th>
              <th style="text-align:left;padding-left:8px;">${isBn ? 'ছুটির বিবরণ' : 'Holiday Description'}</th>
            </tr>
          </thead>
          <tbody>${holRows}</tbody>
        </table>
      </section>
    `;
  }

  // Track annual totals per student across months
  const annualMap = new Map<string, { code: string; name: string; present: number; absent: number; working: number }>();

  for (const monthNum of months) {
    const ym = `${year}-${String(monthNum).padStart(2, '0')}`;
    const daysInMonth = new Date(year, monthNum, 0).getDate();
    const monthLabel = isBn ? MONTHS_BN[(monthNum || 1) - 1] : MONTHS_EN[(monthNum || 1) - 1];
    const rows = monthlyRowsByMonth[monthNum] || [];

    const dayMeta = Array.from({ length: daysInMonth }, (_, i) => {
      const day = i + 1;
      const dateStr = `${ym}-${String(day).padStart(2, '0')}`;
      const dow = new Date(year, monthNum - 1, day).getDay();
      const hol = isHolidayDate(dateStr, holidays, weeklyHolidays, 'student');
      return {
        day,
        weekday: isBn ? WEEKDAYS_SHORT_BN[dow] : WEEKDAYS_SHORT_EN[dow],
        isHoliday: hol.isHoliday,
      };
    });

    if (fillMode !== 'fully_blank') {
      for (const r of rows) {
        const cur = annualMap.get(r.personId) || {
          code: r.code || '',
          name: r.name,
          present: 0,
          absent: 0,
          working: 0,
        };
        cur.present += r.presentDays + r.lateDays;
        cur.absent += r.absentDays;
        cur.working += r.workingDays;
        annualMap.set(r.personId, cur);
      }
    }

    const displayRows =
      fillMode === 'fully_blank'
        ? Array.from({ length: Math.max(10, Math.min(100, blankRowCount)) }, (_, idx) => ({
            sl: fmt(idx + 1),
            name: '',
            days: {} as Record<number, string>,
            present: '',
            absent: '',
          }))
        : rows.map((r, idx) => ({
            sl: r.code ? fmt(r.code) : fmt(idx + 1),
            name: r.name,
            days: fillMode === 'filled' ? r.days : {},
            present: fillMode === 'filled' ? fmt(r.presentDays + r.lateDays) : '',
            absent: fillMode === 'filled' ? fmt(r.absentDays) : '',
          }));

    const dayHeaderTop = dayMeta.map((d) => `<th class="day-col ${d.isHoliday ? 'hol' : ''}">${fmt(d.day)}</th>`).join('');
    const dayHeaderSub = dayMeta.map((d) => `<th class="day-sub ${d.isHoliday ? 'hol' : ''}"><span>${esc(d.weekday)}</span></th>`).join('');
    const bodyHtml = displayRows
      .map((r) => {
        const cells = dayMeta
          .map((d) => {
            const mark = r.days[d.day] || '';
            const markCls = mark === 'P' || mark === 'L' ? 'm-p' : mark === 'A' ? 'm-a' : mark === 'LV' ? 'm-lv' : '';
            return `<td class="day-cell ${d.isHoliday ? 'hol' : ''} ${markCls}">${d.isHoliday && !mark ? '' : esc(mark)}</td>`;
          })
          .join('');
        return `<tr>
          <td class="sl-cell">${esc(r.sl)}</td>
          <td class="name-cell">${esc(r.name)}</td>
          ${cells}
          <td class="tot-cell">${esc(r.present)}</td>
          <td class="tot-cell">${esc(r.absent)}</td>
        </tr>`;
      })
      .join('');

    sectionsHtml += `
      <section class="page">
        <div class="header">
          <div class="inst-name">${esc(instName)}</div>
          <div class="doc-title">${esc(isBn ? 'দৈনিক শিক্ষার্থী হাজিরা বহি' : 'Daily Student Attendance Register')}</div>
        </div>
        <div class="meta-bar">
          <span>${isBn ? 'শ্রেণি' : 'Class'}: ${esc(classLabel)}</span>
          <span>${isBn ? 'শাখা' : 'Section'}: ${esc(sectionLabel)}</span>
          <span>${isBn ? 'মাস' : 'Month'}: ${esc(monthLabel)}</span>
          <span>${isBn ? 'সাল' : 'Year'}: ${esc(fmt(year))}</span>
        </div>
        <table>
          <thead>
            <tr>
              <th rowspan="2" class="sl-col">${isBn ? 'রোল' : 'Roll'}</th>
              <th rowspan="2" class="name-col">${isBn ? 'শিক্ষার্থীর নাম' : 'Student Name'}</th>
              ${dayHeaderTop}
              <th rowspan="2" class="tot-col">${isBn ? 'উপস্থিত' : 'Pres.'}</th>
              <th rowspan="2" class="tot-col">${isBn ? 'অনুপস্থিত' : 'Abs.'}</th>
            </tr>
            <tr>${dayHeaderSub}</tr>
          </thead>
          <tbody>${bodyHtml}</tbody>
        </table>
        <div class="sign-row">
          <div class="sign-box">${isBn ? 'শ্রেণি শিক্ষকের স্বাক্ষর' : 'Class Teacher Signature'}</div>
          <div class="sign-box">${isBn ? 'প্রধান শিক্ষক / অধ্যক্ষের স্বাক্ষর' : 'Head Teacher / Principal Signature'}</div>
        </div>
      </section>
    `;
  }

  // Annual Summary Page (for filled / blank_roster)
  if (fillMode !== 'fully_blank' && annualMap.size > 0) {
    const summaryRows = Array.from(annualMap.values())
      .map((item, idx) => {
        const pct = item.working > 0 ? Math.round((item.present / item.working) * 1000) / 10 : 0;
        return `<tr>
          <td>${esc(item.code ? fmt(item.code) : fmt(idx + 1))}</td>
          <td style="text-align:left;padding-left:6px;">${esc(item.name)}</td>
          <td>${fillMode === 'filled' ? fmt(item.working) : ''}</td>
          <td>${fillMode === 'filled' ? fmt(item.present) : ''}</td>
          <td>${fillMode === 'filled' ? fmt(item.absent) : ''}</td>
          <td>${fillMode === 'filled' ? `${fmt(pct)}%` : ''}</td>
        </tr>`;
      })
      .join('');

    sectionsHtml += `
      <section class="page">
        <div class="header">
          <div class="inst-name">${esc(instName)}</div>
          <div class="doc-title">${isBn ? `বার্ষিক শিক্ষার্থী উপস্থিতি সারসংক্ষেপ — ${fmt(year)}` : `Annual Student Attendance Summary — ${year}`}</div>
        </div>
        <div class="meta-bar">
          <span>${isBn ? 'শ্রেণি' : 'Class'}: ${esc(classLabel)}</span>
          <span>${isBn ? 'শাখা' : 'Section'}: ${esc(sectionLabel)}</span>
          <span>${isBn ? 'সাল' : 'Year'}: ${esc(fmt(year))}</span>
        </div>
        <table>
          <thead>
            <tr>
              <th style="width:55px;">${isBn ? 'রোল' : 'Roll'}</th>
              <th style="text-align:left;padding-left:6px;">${isBn ? 'শিক্ষার্থীর নাম' : 'Student Name'}</th>
              <th style="width:85px;">${isBn ? 'মোট কার্যদিবস' : 'Working Days'}</th>
              <th style="width:80px;">${isBn ? 'মোট উপস্থিত' : 'Present'}</th>
              <th style="width:80px;">${isBn ? 'মোট অনুপস্থিত' : 'Absent'}</th>
              <th style="width:80px;">${isBn ? 'উপস্থিতির হার' : 'Attendance %'}</th>
            </tr>
          </thead>
          <tbody>${summaryRows}</tbody>
        </table>
      </section>
    `;
  }

  return `<!DOCTYPE html>
<html lang="${isBn ? 'bn' : 'en'}">
<head>
<meta charset="UTF-8" />
<title>${esc(isBn ? `বার্ষিক শিক্ষার্থী হাজিরা বহি — ${year}` : `Annual Student Attendance Book — ${year}`)}</title>
<style>
  ${buildOfflineNotoSerifBengaliCss()}
  @page { size: ${paperSize} landscape; margin: 10mm 10mm 10mm 14mm; }
  * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body { font-family: 'Noto Serif Bengali', 'SolaimanLipi', serif; color: #0f172a; margin: 0; padding: 0; font-size: 10px; }
  .page { page-break-after: always; }
  .page:last-child { page-break-after: auto; }
  .cover-page { display: flex; align-items: center; justify-content: center; min-height: 180mm; }
  .cover-frame { width: 100%; border: 3px double #1e293b; padding: 24mm 16mm; text-align: center; }
  .cover-inst { font-size: 24px; font-weight: 700; }
  .cover-addr { font-size: 12px; color: #334155; margin-top: 5px; }
  .cover-eiin { font-size: 11px; font-family: monospace; margin-top: 4px; }
  .cover-rule { width: 110px; height: 2px; background: #0f172a; margin: 18px auto; }
  .cover-title { font-size: 26px; font-weight: 700; margin: 0 0 10px; }
  .cover-meta { font-size: 14px; font-weight: 600; color: #334155; margin-bottom: 6px; }
  .cover-year { font-size: 16px; font-weight: 700; color: #0f172a; }
  .cover-footer { margin-top: 26mm; font-size: 11px; color: #64748b; }
  .header { text-align: center; margin-bottom: 6px; }
  .inst-name { font-size: 16px; font-weight: 700; margin: 0; }
  .doc-title { display: inline-block; font-size: 13px; font-weight: 700; border-bottom: 1.5px solid #0f172a; padding: 0 12px 2px; }
  .meta-bar { display: flex; justify-content: space-between; font-size: 10.5px; font-weight: 600; margin: 6px 0; padding: 4px 8px; border: 1px solid #334155; background: #f8fafc; }
  table { width: 100%; border-collapse: collapse; table-layout: fixed; }
  thead { display: table-header-group; }
  tr { page-break-inside: avoid; }
  th, td { border: 1px solid #334155; padding: 2px; text-align: center; vertical-align: middle; }
  th { background: #f1f5f9; font-weight: 700; }
  .sl-col { width: 34px; }
  .name-col { width: 155px; text-align: left; padding-left: 5px; }
  .day-col { width: 19px; font-size: 9px; padding: 2px 0; }
  .day-sub { height: 34px; padding: 1px 0; font-size: 8px; font-weight: 600; }
  .day-sub span { writing-mode: vertical-rl; transform: rotate(180deg); display: inline-block; line-height: 1; }
  .tot-col { width: 36px; font-size: 9px; }
  .sl-cell { font-weight: 600; font-size: 9.5px; }
  .name-cell { text-align: left; padding: 2px 5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; height: 21px; }
  .day-cell { font-size: 8.5px; font-weight: 700; height: 21px; }
  .tot-cell { font-weight: 700; font-size: 9.5px; }
  .hol { background: #fee2e2 !important; color: #991b1b; }
  .m-p { color: #065f46; }
  .m-a { color: #b91c1c; }
  .m-lv { color: #0369a1; }
  .sign-row { display: flex; justify-content: space-between; margin-top: 22px; padding: 0 18px; font-size: 10.5px; font-weight: 600; }
  .sign-box { border-top: 1px solid #334155; padding-top: 3px; min-width: 150px; text-align: center; }
</style>
</head>
<body>${sectionsHtml}</body>
</html>`;
}

export function printStudentAnnualAttendanceBook(
  params: Parameters<typeof buildStudentAnnualAttendanceBookHtml>[0]
): void {
  const html = buildStudentAnnualAttendanceBookHtml(params);
  openPrintDocument(html, `Student_Annual_Attendance_Book_${params.year}`);
}
