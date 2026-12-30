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
    { header: isBn ? 'রোল/আইডি' : 'Roll/ID', width: '58px', align: 'center' },
    { header: isBn ? 'নাম' : 'Name', width: '125px', align: 'left' },
  ];
  for (let d = 1; d <= daysInMonth; d++) {
    columns.push({ header: fmt(d), width: '21px', align: 'center' });
  }
  columns.push(
    { header: isBn ? 'উপ.' : 'P', width: '30px', align: 'center' },
    { header: isBn ? 'অনু.' : 'A', width: '30px', align: 'center' },
    { header: isBn ? 'ছুটি' : 'LV', width: '30px', align: 'center' },
    { header: '%', width: '40px', align: 'right' }
  );

  const tableRows = rows.map((r) => {
    const cells: (string | number)[] = [fmt(r.code), r.name];
    for (let d = 1; d <= daysInMonth; d++) {
      cells.push(r.days[d] || '—');
    }
    cells.push(fmt(r.presentDays), fmt(r.absentDays), fmt(r.leaveDays), `${fmt(r.percentage)}%`);
    return cells;
  });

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
