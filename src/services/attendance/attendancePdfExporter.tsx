import type { Institution, StaffMember } from '../../types';
import { toBengaliNumber } from '../../utils/bengaliUtils';
import {
  exportInstitutionalTablePdf,
  type InstitutionalTablePdfColumn,
} from '../../utils/institutionalPrintPdf';
import { exportSecureSpreadsheet } from '../../utils/secureSpreadsheet';
import type { MonthlyRegisterRow } from './attendanceStudioService';

export async function exportAttendanceMonthlyPdf(params: {
  institution?: Institution | null;
  staff?: StaffMember[] | null;
  isBn: boolean;
  yearMonth: string;
  title: string;
  subtitle: string;
  rows: MonthlyRegisterRow[];
  daysInMonth: number;
  filename: string;
}): Promise<boolean> {
  const { institution, staff, isBn, yearMonth, title, subtitle, rows, daysInMonth, filename } = params;
  const fmt = (v: string | number) => (isBn ? toBengaliNumber(v) : String(v));

  const columns: InstitutionalTablePdfColumn[] = [
    { header: isBn ? 'রোল/আইডি' : 'Roll/ID', width: '50px', align: 'center' },
    { header: isBn ? 'নাম' : 'Name', width: '110px', align: 'left' },
  ];
  for (let d = 1; d <= daysInMonth; d++) {
    columns.push({ header: fmt(d), width: '18px', align: 'center' });
  }
  columns.push(
    { header: isBn ? 'কার্য.' : 'Work', width: '28px', align: 'center' },
    { header: isBn ? 'উপ.' : 'P', width: '26px', align: 'center' },
    { header: isBn ? 'বিলম্ব' : 'L', width: '26px', align: 'center' },
    { header: isBn ? 'অর্ধ.' : 'HD', width: '26px', align: 'center' },
    { header: isBn ? 'অনু.' : 'A', width: '26px', align: 'center' },
    { header: isBn ? 'ছুটি' : 'LV', width: '26px', align: 'center' },
    { header: isBn ? 'অচি.' : 'Unm.', width: '28px', align: 'center' },
    { header: '%', width: '36px', align: 'right' }
  );

  const tableRows = rows.map((r) => {
    const cells: (string | number)[] = [fmt(r.code), r.name];
    for (let d = 1; d <= daysInMonth; d++) {
      cells.push(r.days[d] || '—');
    }
    cells.push(
      fmt(r.workingDays),
      fmt(r.presentDays),
      fmt(r.lateDays),
      fmt(r.halfDays || 0),
      fmt(r.absentDays),
      fmt(r.leaveDays),
      fmt(r.unmarkedDays),
      `${fmt(r.percentage)}%`
    );
    return cells;
  });

  if (rows.length > 0) {
    const totWork = rows.reduce((s, r) => s + r.workingDays, 0);
    const totP = rows.reduce((s, r) => s + r.presentDays, 0);
    const totL = rows.reduce((s, r) => s + r.lateDays, 0);
    const totHD = rows.reduce((s, r) => s + (r.halfDays || 0), 0);
    const totEff = rows.reduce((s, r) => s + (r.effectivePresentDays ?? r.presentDays), 0);
    const totA = rows.reduce((s, r) => s + r.absentDays, 0);
    const totLV = rows.reduce((s, r) => s + r.leaveDays, 0);
    const totUnm = rows.reduce((s, r) => s + r.unmarkedDays, 0);
    const avgPct = totWork > 0 ? Math.min(100, Math.round((totEff / totWork) * 1000) / 10) : 0;

    const totalRow: (string | number)[] = ['', isBn ? 'মোট / গড়' : 'Total / Avg'];
    for (let d = 1; d <= daysInMonth; d++) totalRow.push('');
    totalRow.push(
      fmt(totWork),
      fmt(totP),
      fmt(totL),
      fmt(totHD),
      fmt(totA),
      fmt(totLV),
      fmt(totUnm),
      `${fmt(avgPct)}%`
    );
    tableRows.push(totalRow);
  }

  return exportInstitutionalTablePdf({
    institution,
    staff,
    title,
    subtitle,
    metaRight: isBn ? `মাস: ${toBengaliNumber(yearMonth)}` : `Month: ${yearMonth}`,
    columns,
    rows: tableRows,
    filename,
    orientation: 'landscape',
    isBn,
    rowsPerPage: 16,
    showSignatures: true,
    leftSignLabel: isBn ? 'শ্রেণি শিক্ষক / দায়িত্বপ্রাপ্ত' : 'Class Teacher / In-Charge',
  });
}

export async function exportAttendanceSummaryPdf(params: {
  institution?: Institution | null;
  staff?: StaffMember[] | null;
  isBn: boolean;
  title: string;
  subtitle: string;
  metaRight?: string;
  columns: InstitutionalTablePdfColumn[];
  rows: (string | number)[][];
  filename: string;
  orientation?: 'portrait' | 'landscape';
}): Promise<boolean> {
  return exportInstitutionalTablePdf({
    institution: params.institution,
    staff: params.staff,
    title: params.title,
    subtitle: params.subtitle,
    metaRight: params.metaRight,
    columns: params.columns,
    rows: params.rows,
    filename: params.filename,
    orientation: params.orientation || 'portrait',
    isBn: params.isBn,
    showSignatures: true,
    leftSignLabel: params.isBn ? 'প্রস্তুতকারী / শ্রেণি শিক্ষক' : 'Prepared By',
  });
}

export async function exportAttendanceExcel(params: {
  filename: string;
  sheetName: string;
  rows: Record<string, string | number>[];
}): Promise<void> {
  const headers = params.rows.length > 0 ? Object.keys(params.rows[0]) : [];
  const aoa: (string | number)[][] = [
    headers,
    ...params.rows.map((r) => headers.map((h) => r[h] ?? '')),
  ];
  exportSecureSpreadsheet(aoa, params.sheetName, params.filename);
}
