/**
 * Integrated Admission Document Preview & Form Design Studio (`ফরম ডিজাইন সেটিংস`).
 *
 * - Normal office staff can download the reference-matched 2-page Admission Form,
 *   1-page Detachable Admit Card / Confirmation, or Full 3-page Admission Packet
 *   immediately without touching design settings.
 * - Authorized users can toggle the progressive-disclosure `ফরম ডিজাইন সেটিংস` panel,
 *   preview changes live on real saved applicant data (read-only, never mutates applicant),
 *   Save institution-scoped preferences through canonical `DatabaseProvider`, or Reset to Default.
 * - Preview and downloaded PDF use the EXACT SAME React components & settings.
 */

import React, { useEffect, useState } from 'react';
import {
  Download,
  Palette,
  RotateCcw,
  Save,
  X,
  ZoomIn,
  ZoomOut,
  FileText,
  Scissors,
  Layers,
} from 'lucide-react';
import {
  ADMISSION_FORM_DESIGN_SETTING_KEY,
  AdmissionApplicant,
  AdmissionApplication,
  AdmissionCampaign,
  AdmissionConversion,
  AdmissionDocumentCheck,
  AdmissionDocumentDesignType,
  AdmissionFormBorderStyle,
  AdmissionFormCheckboxStyle,
  AdmissionFormDesignSettings,
  AdmissionFormDividerStyle,
  AdmissionFormFontFamily,
  AdmissionFormSignatureLayout,
  AdmissionFormTableBorderStyle,
  AdmissionFormTextAlign,
  AdmissionSelectionEntry,
  AdmissionTestEntry,
  AdmissionTestPlan,
  DEFAULT_ADMISSION_FORM_DESIGN_SETTINGS,
  Institution,
  StaffMember,
  buildAdmissionFormDesignSettingKey,
  sanitizeAdmissionFormDesignSettings,
} from '../../types';
import { DatabaseProvider } from '../../db/DatabaseProvider';
import { checkPermission } from '../../security/guard';
import { exportReactElementToPdf } from '../../utils/institutionalPrintPdf';
import { toast } from '../../utils/toast';
import {
  AdmissionDetachableSheetDocument,
  AdmissionFormDocument,
} from './AdmissionOfficialDocuments';

export type AdmissionDocumentMode = 'form' | 'detachable' | 'complete';

export interface AdmissionDocumentStudioModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialMode?: AdmissionDocumentMode;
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
  isBn: boolean;
}

export async function loadSavedAdmissionFormDesign(
  institutionId?: string | null,
  docType: AdmissionDocumentDesignType = 'admission_form'
): Promise<AdmissionFormDesignSettings> {
  try {
    const scopedKey = buildAdmissionFormDesignSettingKey(institutionId, docType);
    const scopedRaw = await DatabaseProvider.getSettings(scopedKey);
    if (scopedRaw && typeof scopedRaw === 'object') {
      return sanitizeAdmissionFormDesignSettings(scopedRaw as Partial<AdmissionFormDesignSettings>);
    }
    const legacyRaw = await DatabaseProvider.getSettings(ADMISSION_FORM_DESIGN_SETTING_KEY);
    return sanitizeAdmissionFormDesignSettings(legacyRaw as Partial<AdmissionFormDesignSettings> | null);
  } catch {
    return { ...DEFAULT_ADMISSION_FORM_DESIGN_SETTINGS };
  }
}

export async function saveAdmissionFormDesign(
  settings: Partial<AdmissionFormDesignSettings>,
  institutionId?: string | null,
  docType: AdmissionDocumentDesignType = 'admission_form'
): Promise<AdmissionFormDesignSettings> {
  const sanitized = sanitizeAdmissionFormDesignSettings(settings);
  const scopedKey = buildAdmissionFormDesignSettingKey(institutionId, docType);
  await DatabaseProvider.saveSettings(scopedKey, sanitized);
  if (docType === 'admission_form') {
    await DatabaseProvider.saveSettings(ADMISSION_FORM_DESIGN_SETTING_KEY, sanitized);
  }
  return sanitized;
}

export const AdmissionDocumentStudioModal: React.FC<AdmissionDocumentStudioModalProps> = ({
  isOpen,
  onClose,
  initialMode = 'form',
  institution,
  staff,
  campaign,
  application,
  applicant,
  documentChecks,
  testPlan,
  testEntry,
  selectionEntry,
  conversion,
  confirmedStudentMeta,
  isBn,
}) => {
  const canEditDesign = checkPermission('admission:manage_campaign');

  const [mode, setMode] = useState<AdmissionDocumentMode>(initialMode);
  const activeDesignDocType: AdmissionDocumentDesignType =
    mode === 'detachable' ? 'detachable_sheet' : 'admission_form';

  const [design, setDesign] = useState<AdmissionFormDesignSettings>({
    ...DEFAULT_ADMISSION_FORM_DESIGN_SETTINGS,
  });
  const [showDesigner, setShowDesigner] = useState(false);
  const [zoom, setZoom] = useState(0.82);
  const [savingDesign, setSavingDesign] = useState(false);
  const [downloading, setDownloading] = useState(false);

  useEffect(() => {
    setMode(initialMode);
  }, [initialMode, isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    loadSavedAdmissionFormDesign(institution?.id, activeDesignDocType).then((loaded) => {
      if (active) setDesign(loaded);
    });
    return () => {
      active = false;
    };
  }, [isOpen, institution?.id, activeDesignDocType]);

  if (!isOpen) return null;

  const updateDesign = <K extends keyof AdmissionFormDesignSettings>(
    key: K,
    val: AdmissionFormDesignSettings[K]
  ) => {
    setDesign((prev) => sanitizeAdmissionFormDesignSettings({ ...prev, [key]: val }));
  };

  const handleSaveDesign = async () => {
    if (!canEditDesign) {
      toast.error(isBn ? 'ডিজাইন সংরক্ষণের অনুমতি নেই।' : 'Permission denied to save design.');
      return;
    }
    setSavingDesign(true);
    try {
      const saved = await saveAdmissionFormDesign(design, institution?.id, activeDesignDocType);
      setDesign(saved);
      toast.success(
        isBn
          ? `${activeDesignDocType === 'detachable_sheet' ? 'প্রবেশপত্র ও নিশ্চায়ন' : 'ভর্তি ফরম'} ডিজাইন সেটিংস সংরক্ষিত হয়েছে।`
          : 'Form design settings saved.'
      );
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Failed to save design settings.');
    } finally {
      setSavingDesign(false);
    }
  };

  const handleResetDesign = async () => {
    const defaults = { ...DEFAULT_ADMISSION_FORM_DESIGN_SETTINGS };
    setDesign(defaults);
    if (canEditDesign) {
      try {
        await saveAdmissionFormDesign(defaults, institution?.id, activeDesignDocType);
        toast.success(isBn ? 'মূল রেফারেন্স ডিজাইনে রিসেট করা হয়েছে।' : 'Reset to default reference design.');
      } catch {
        // non-fatal; UI already reset
      }
    }
  };

  const renderActiveDocument = () => {
    const commonProps = {
      institution,
      staff,
      campaign,
      application,
      applicant,
      documentChecks,
      testPlan,
      testEntry,
      selectionEntry,
      conversion,
      confirmedStudentMeta,
      design,
      isBn,
    };

    if (mode === 'form') {
      return <AdmissionFormDocument {...commonProps} />;
    }
    if (mode === 'detachable') {
      return <AdmissionDetachableSheetDocument {...commonProps} />;
    }
    return (
      <div>
        <AdmissionFormDocument {...commonProps} />
        <AdmissionDetachableSheetDocument {...commonProps} />
      </div>
    );
  };

  const handleDownloadPdf = async () => {
    setDownloading(true);
    try {
      const suffix =
        mode === 'form'
          ? 'admission_form'
          : mode === 'detachable'
            ? 'admit_confirmation'
            : 'complete_admission_packet';
      await exportReactElementToPdf(
        renderActiveDocument(),
        `${suffix}_${application.applicationNo}.pdf`,
        'portrait'
      );
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={isBn ? 'ভর্তি ডকুমেন্ট ও ফরম ডিজাইন স্টুডিও' : 'Admission Document & Form Design Studio'}
      className="fixed inset-0 z-50 bg-slate-950/75 flex flex-col overflow-hidden"
    >
      {/* Top Toolbar */}
      <header className="px-4 sm:px-6 py-3 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100 mr-2">
            {isBn ? 'ভর্তি ডকুমেন্ট প্রিভিউ' : 'Admission Document Preview'}
          </h2>
          <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 p-0.5 bg-slate-50 dark:bg-slate-800 text-xs">
            <button
              type="button"
              onClick={() => setMode('form')}
              className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md font-semibold cursor-pointer ${
                mode === 'form'
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900'
              }`}
            >
              <FileText className="w-3.5 h-3.5" />
              <span>{isBn ? 'ভর্তি ফরম (২ পাতা)' : 'Admission Form (2p)'}</span>
            </button>
            <button
              type="button"
              onClick={() => setMode('detachable')}
              className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md font-semibold cursor-pointer ${
                mode === 'detachable'
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900'
              }`}
            >
              <Scissors className="w-3.5 h-3.5" />
              <span>{isBn ? 'প্রবেশপত্র ও নিশ্চায়ন (১ পাতা)' : 'Admit & Confirm (1p)'}</span>
            </button>
            <button
              type="button"
              onClick={() => setMode('complete')}
              className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md font-semibold cursor-pointer ${
                mode === 'complete'
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              <span>{isBn ? 'সম্পূর্ণ ডকুমেন্ট' : 'Full Packet'}</span>
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          {/* Zoom Controls */}
          <div className="inline-flex items-center gap-1 border border-slate-200 dark:border-slate-700 rounded-lg px-1.5 py-1">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(0.55, Number((z - 0.1).toFixed(2))))}
              aria-label="Zoom out"
              className="p-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <span className="font-mono font-semibold w-10 text-center">{Math.round(zoom * 100)}%</span>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(1.15, Number((z + 0.1).toFixed(2))))}
              aria-label="Zoom in"
              className="p-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
          </div>

          <button
            type="button"
            onClick={() => setShowDesigner((v) => !v)}
            className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border font-semibold cursor-pointer ${
              showDesigner
                ? 'bg-indigo-600 border-indigo-600 text-white'
                : 'border-slate-300 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-50'
            }`}
          >
            <Palette className="w-3.5 h-3.5" />
            <span>{isBn ? 'ফরম ডিজাইন সেটিংস' : 'Form Design Settings'}</span>
          </button>

          <button
            type="button"
            disabled={downloading}
            onClick={handleDownloadPdf}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold cursor-pointer disabled:opacity-50"
          >
            <Download className="w-4 h-4" />
            <span>
              {downloading
                ? isBn
                  ? 'PDF তৈরি হচ্ছে...'
                  : 'Generating PDF...'
                : isBn
                  ? 'PDF ডাউনলোড'
                  : 'Download PDF'}
            </span>
          </button>

          <button
            type="button"
            onClick={onClose}
            aria-label={isBn ? 'বন্ধ করুন' : 'Close'}
            className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* Main Split Workspace: Live A4 Preview + Optional Collapsible Designer Drawer */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* Live A4 Sheet Preview */}
        <div className="flex-1 overflow-auto bg-slate-200/90 dark:bg-slate-950 p-6 flex flex-col items-center">
          <div
            style={{
              transform: `scale(${zoom})`,
              transformOrigin: 'top center',
              display: 'flex',
              flexDirection: 'column',
              gap: '20px',
            }}
            className="shadow-2xl"
          >
            {renderActiveDocument()}
          </div>
        </div>

        {/* Progressive Disclosure Design Studio Drawer */}
        {showDesigner && (
          <aside className="w-80 sm:w-96 shrink-0 bg-white dark:bg-slate-900 border-l border-slate-200 dark:border-slate-800 flex flex-col overflow-hidden text-xs">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <span className="font-bold text-slate-900 dark:text-slate-100">
                {isBn ? 'ফরম ডিজাইন সেটিংস' : 'Form Design Settings'}
              </span>
              <button
                type="button"
                onClick={handleResetDesign}
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-600 hover:text-slate-900 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>{isBn ? 'ডিফল্ট রিসেট' : 'Reset'}</span>
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-4">
              {/* 1. Border Controls (Outer Frame, Section Bar, Table Borders) */}
              <div className="space-y-2.5 pb-3 border-b border-slate-200 dark:border-slate-800">
                <div className="font-bold text-slate-800 dark:text-slate-200">
                  {isBn ? '১. বর্ডার ও ফ্রেম' : '1. Borders & Frame'}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">{isBn ? 'পৃষ্ঠার ফ্রেম' : 'Outer Frame'}</label>
                    <select
                      aria-label={isBn ? 'পৃষ্ঠার ফ্রেম' : 'Outer Frame'}
                      value={design.borderStyle}
                      onChange={(e) => updateDesign('borderStyle', e.target.value as AdmissionFormBorderStyle)}
                      className="w-full px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                    >
                      <option value="full">{isBn ? 'পূর্ণ ডাবল ফ্রেম (মূল)' : 'Full Double Frame'}</option>
                      <option value="section_only">{isBn ? 'একক ফ্রেম' : 'Single Frame'}</option>
                      <option value="table_only">{isBn ? 'শুধু টেবিল বর্ডার' : 'Table Only'}</option>
                      <option value="borderless">{isBn ? 'বর্ডারবিহীন' : 'Borderless'}</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">{isBn ? 'টেবিল বর্ডার স্টাইল' : 'Table Border Style'}</label>
                    <select
                      aria-label={isBn ? 'টেবিল বর্ডার স্টাইল' : 'Table Border Style'}
                      value={design.tableBorderStyle}
                      onChange={(e) => updateDesign('tableBorderStyle', e.target.value as AdmissionFormTableBorderStyle)}
                      className="w-full px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                    >
                      <option value="solid">{isBn ? 'সলিড (মূল)' : 'Solid'}</option>
                      <option value="dashed">{isBn ? 'ড্যাশড' : 'Dashed'}</option>
                      <option value="dotted">{isBn ? 'ডটেড' : 'Dotted'}</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">{isBn ? 'ফ্রেম রঙ' : 'Frame Color'}</label>
                    <input
                      type="color"
                      value={design.borderColor}
                      onChange={(e) => updateDesign('borderColor', e.target.value)}
                      className="w-full h-8 rounded border border-slate-300 cursor-pointer"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">{isBn ? 'টেবিল বর্ডার রঙ' : 'Table Border Color'}</label>
                    <input
                      type="color"
                      value={design.tableBorderColor}
                      onChange={(e) => updateDesign('tableBorderColor', e.target.value)}
                      className="w-full h-8 rounded border border-slate-300 cursor-pointer"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">
                      {isBn ? `ফ্রেম পুরুত্ব (${design.borderWidthPx}px)` : `Frame Width (${design.borderWidthPx}px)`}
                    </label>
                    <input
                      type="range"
                      min={1}
                      max={2.5}
                      step={0.5}
                      value={design.borderWidthPx}
                      onChange={(e) => updateDesign('borderWidthPx', Number(e.target.value))}
                      className="w-full"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">
                      {isBn ? `টেবিল পুরুত্ব (${design.tableBorderWidthPx}px)` : `Table Width (${design.tableBorderWidthPx}px)`}
                    </label>
                    <input
                      type="range"
                      min={0.5}
                      max={2}
                      step={0.5}
                      value={design.tableBorderWidthPx}
                      onChange={(e) => updateDesign('tableBorderWidthPx', Number(e.target.value))}
                      className="w-full"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">
                      {isBn ? `কোণার ব্যাসার্ধ (${design.cornerRadiusPx}px)` : `Corner Radius (${design.cornerRadiusPx}px)`}
                    </label>
                    <input
                      type="range"
                      min={0}
                      max={6}
                      step={1}
                      value={design.cornerRadiusPx}
                      onChange={(e) => updateDesign('cornerRadiusPx', Number(e.target.value))}
                      className="w-full"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">{isBn ? 'ডিভাইডার লাইন' : 'Divider Style'}</label>
                    <select
                      value={design.dividerStyle}
                      onChange={(e) => updateDesign('dividerStyle', e.target.value as AdmissionFormDividerStyle)}
                      className="w-full px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                    >
                      <option value="solid">{isBn ? 'সলিড' : 'Solid'}</option>
                      <option value="dashed">{isBn ? 'ড্যাশড' : 'Dashed'}</option>
                      <option value="double">{isBn ? 'ডাবল' : 'Double'}</option>
                    </select>
                  </div>
                </div>
                <div className="flex flex-wrap gap-3 pt-1">
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={design.showTableBorder}
                      onChange={(e) => updateDesign('showTableBorder', e.target.checked)}
                    />
                    <span>{isBn ? 'টেবিল বর্ডার দেখান' : 'Table Borders'}</span>
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={design.showSectionBorder}
                      onChange={(e) => updateDesign('showSectionBorder', e.target.checked)}
                    />
                    <span>{isBn ? 'সেকশন বর্ডার দেখান' : 'Section Borders'}</span>
                  </label>
                </div>
              </div>

              {/* 2. Section Style, Spacing & Table Geometry */}
              <div className="space-y-2.5 pb-3 border-b border-slate-200 dark:border-slate-800">
                <div className="font-bold text-slate-800 dark:text-slate-200">
                  {isBn ? '২. সেকশন, স্পেসিং ও টেবিল মাপ' : '2. Section Style & Table Dimensions'}
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">{isBn ? 'শিরোনাম রঙ' : 'Accent'}</label>
                    <input
                      type="color"
                      value={design.headerAccentColor}
                      onChange={(e) => updateDesign('headerAccentColor', e.target.value)}
                      className="w-full h-8 rounded border border-slate-300 cursor-pointer"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">{isBn ? 'শিরোনাম টেক্সট' : 'Header Text'}</label>
                    <input
                      type="color"
                      value={design.headerTextColor}
                      onChange={(e) => updateDesign('headerTextColor', e.target.value)}
                      className="w-full h-8 rounded border border-slate-300 cursor-pointer"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">{isBn ? 'টেবিল ব্যাকগ্রাউন্ড' : 'Header BG'}</label>
                    <input
                      type="color"
                      value={design.sectionBgColor}
                      onChange={(e) => updateDesign('sectionBgColor', e.target.value)}
                      className="w-full h-8 rounded border border-slate-300 cursor-pointer"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">
                      {isBn ? `সেকশন ফাঁকা (${design.sectionSpacingPx}px)` : `Section Gap (${design.sectionSpacingPx}px)`}
                    </label>
                    <input
                      type="range"
                      min={2}
                      max={12}
                      step={1}
                      value={design.sectionSpacingPx}
                      onChange={(e) => updateDesign('sectionSpacingPx', Number(e.target.value))}
                      className="w-full"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">
                      {isBn ? `সেল প্যাডিং (${design.cellPaddingPx}px)` : `Cell Padding (${design.cellPaddingPx}px)`}
                    </label>
                    <input
                      type="range"
                      min={2}
                      max={6}
                      step={0.5}
                      value={design.cellPaddingPx}
                      onChange={(e) => updateDesign('cellPaddingPx', Number(e.target.value))}
                      className="w-full"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">
                      {isBn ? `ফিল্ড উচ্চতা (${design.rowHeightPx}px)` : `Row Height (${design.rowHeightPx}px)`}
                    </label>
                    <input
                      type="range"
                      min={18}
                      max={30}
                      step={1}
                      value={design.rowHeightPx}
                      onChange={(e) => updateDesign('rowHeightPx', Number(e.target.value))}
                      className="w-full"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">
                      {isBn ? `লেবেল কলাম প্রস্থ (${design.labelColWidthPct}%)` : `Label Col (${design.labelColWidthPct}%)`}
                    </label>
                    <input
                      type="range"
                      min={18}
                      max={28}
                      step={1}
                      value={design.labelColWidthPct}
                      onChange={(e) => updateDesign('labelColWidthPct', Number(e.target.value))}
                      className="w-full"
                    />
                  </div>
                </div>
              </div>

              {/* 3. Independent Label Typography */}
              <div className="space-y-2 pb-3 border-b border-slate-200 dark:border-slate-800">
                <div className="font-bold text-slate-800 dark:text-slate-200">
                  {isBn ? '৩. ফরম লেবেল টাইপোগ্রাফি' : '3. Label Typography'}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">{isBn ? 'লেবেল ফন্ট' : 'Label Font'}</label>
                    <select
                      value={design.labelFontFamily}
                      onChange={(e) => updateDesign('labelFontFamily', e.target.value as AdmissionFormFontFamily)}
                      className="w-full px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                    >
                      <option value="noto_serif_bengali">Noto Serif Bengali</option>
                      <option value="hind_siliguri">Hind Siliguri</option>
                      <option value="system">System UI</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">
                      {isBn ? `লেবেল সাইজ (${design.labelFontSizePx}px)` : `Label Size (${design.labelFontSizePx}px)`}
                    </label>
                    <input
                      type="range"
                      min={8}
                      max={11.5}
                      step={0.5}
                      value={design.labelFontSizePx}
                      onChange={(e) => updateDesign('labelFontSizePx', Number(e.target.value))}
                      className="w-full"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">{isBn ? 'লেবেল ওয়েট' : 'Label Weight'}</label>
                    <select
                      value={design.labelFontWeight}
                      onChange={(e) => updateDesign('labelFontWeight', e.target.value as '400' | '600' | '700')}
                      className="w-full px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                    >
                      <option value="400">{isBn ? 'সাধারণ (400)' : 'Regular'}</option>
                      <option value="600">{isBn ? 'সেমি-বোল্ড (600)' : 'SemiBold'}</option>
                      <option value="700">{isBn ? 'বোল্ড (700)' : 'Bold'}</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">{isBn ? 'লেবেল অ্যালাইন' : 'Label Align'}</label>
                    <select
                      value={design.labelAlign}
                      onChange={(e) => updateDesign('labelAlign', e.target.value as AdmissionFormTextAlign)}
                      className="w-full px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                    >
                      <option value="left">{isBn ? 'বাম (মূল)' : 'Left'}</option>
                      <option value="center">{isBn ? 'মাঝখানে' : 'Center'}</option>
                      <option value="right">{isBn ? 'ডান' : 'Right'}</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">{isBn ? 'লেবেল রঙ' : 'Label Color'}</label>
                    <input
                      type="color"
                      value={design.labelColor}
                      onChange={(e) => updateDesign('labelColor', e.target.value)}
                      className="w-full h-8 rounded border border-slate-300 cursor-pointer"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">
                      {isBn ? `লাইন স্পেসিং (${design.labelLineHeight})` : `Line Height (${design.labelLineHeight})`}
                    </label>
                    <input
                      type="range"
                      min={1.15}
                      max={1.6}
                      step={0.05}
                      value={design.labelLineHeight}
                      onChange={(e) => updateDesign('labelLineHeight', Number(e.target.value))}
                      className="w-full"
                    />
                  </div>
                </div>
              </div>

              {/* 4. Independent Filled-Value Typography */}
              <div className="space-y-2 pb-3 border-b border-slate-200 dark:border-slate-800">
                <div className="font-bold text-slate-800 dark:text-slate-200">
                  {isBn ? '৪. পূরণকৃত তথ্যের টাইপোগ্রাফি' : '4. Filled-Value Typography'}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">{isBn ? 'তথ্যের ফন্ট' : 'Value Font'}</label>
                    <select
                      value={design.valueFontFamily}
                      onChange={(e) => updateDesign('valueFontFamily', e.target.value as AdmissionFormFontFamily)}
                      className="w-full px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                    >
                      <option value="noto_serif_bengali">Noto Serif Bengali</option>
                      <option value="hind_siliguri">Hind Siliguri</option>
                      <option value="system">System UI</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">
                      {isBn ? `তথ্যের সাইজ (${design.valueFontSizePx}px)` : `Value Size (${design.valueFontSizePx}px)`}
                    </label>
                    <input
                      type="range"
                      min={9.5}
                      max={14.5}
                      step={0.5}
                      value={design.valueFontSizePx}
                      onChange={(e) => updateDesign('valueFontSizePx', Number(e.target.value))}
                      className="w-full"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">{isBn ? 'তথ্যের বোল্ড' : 'Value Weight'}</label>
                    <select
                      value={design.valueFontWeight}
                      onChange={(e) => updateDesign('valueFontWeight', e.target.value as '500' | '600' | '700')}
                      className="w-full px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                    >
                      <option value="500">{isBn ? 'মাঝারি (500)' : 'Medium'}</option>
                      <option value="600">{isBn ? 'সেমি-বোল্ড (600)' : 'SemiBold'}</option>
                      <option value="700">{isBn ? 'বোল্ড (700)' : 'Bold'}</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">{isBn ? 'তথ্যের অ্যালাইন' : 'Value Align'}</label>
                    <select
                      value={design.valueAlign}
                      onChange={(e) => updateDesign('valueAlign', e.target.value as AdmissionFormTextAlign)}
                      className="w-full px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                    >
                      <option value="left">{isBn ? 'বাম (মূল)' : 'Left'}</option>
                      <option value="center">{isBn ? 'মাঝখানে' : 'Center'}</option>
                      <option value="right">{isBn ? 'ডান' : 'Right'}</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">{isBn ? 'তথ্যের রঙ' : 'Value Color'}</label>
                    <input
                      type="color"
                      value={design.valueColor}
                      onChange={(e) => updateDesign('valueColor', e.target.value)}
                      className="w-full h-8 rounded border border-slate-300 cursor-pointer"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">
                      {isBn ? `লাইন স্পেসিং (${design.valueLineHeight})` : `Line Height (${design.valueLineHeight})`}
                    </label>
                    <input
                      type="range"
                      min={1.1}
                      max={1.5}
                      step={0.05}
                      value={design.valueLineHeight}
                      onChange={(e) => updateDesign('valueLineHeight', Number(e.target.value))}
                      className="w-full"
                    />
                  </div>
                </div>
              </div>

              {/* 5. Header, Logo, Photo, Checkbox, Signature & A4 Margin */}
              <div className="space-y-2 pb-3 border-b border-slate-200 dark:border-slate-800">
                <div className="font-bold text-slate-800 dark:text-slate-200">
                  {isBn ? '৫. হেডার, ছবি, চেকবক্স ও স্বাক্ষর' : '5. Header, Photo, Checkbox & Signatures'}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">{isBn ? 'হেডার অ্যালাইন' : 'Header Align'}</label>
                    <select
                      value={design.headerAlign}
                      onChange={(e) => updateDesign('headerAlign', e.target.value as 'center' | 'left')}
                      className="w-full px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                    >
                      <option value="center">{isBn ? 'মাঝখানে (মূল)' : 'Center'}</option>
                      <option value="left">{isBn ? 'বাম দিকে' : 'Left'}</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">{isBn ? 'চেকবক্স ধরন' : 'Checkbox Style'}</label>
                    <select
                      value={design.checkboxStyle}
                      onChange={(e) => updateDesign('checkboxStyle', e.target.value as AdmissionFormCheckboxStyle)}
                      className="w-full px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                    >
                      <option value="square">{isBn ? 'বর্গাকার (মূল)' : 'Square'}</option>
                      <option value="rounded">{isBn ? 'গোলাকার' : 'Rounded'}</option>
                      <option value="filled">{isBn ? 'ভরাট টিক' : 'Filled'}</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">
                      {isBn ? `লোগো সাইজ (${design.logoSizePx}px)` : `Logo Size (${design.logoSizePx}px)`}
                    </label>
                    <input
                      type="range"
                      min={44}
                      max={76}
                      step={2}
                      value={design.logoSizePx}
                      onChange={(e) => updateDesign('logoSizePx', Number(e.target.value))}
                      className="w-full"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">{isBn ? 'ছবির বক্স' : 'Photo Box'}</label>
                    <select
                      value={design.photoSize}
                      onChange={(e) => updateDesign('photoSize', e.target.value as 'standard' | 'compact')}
                      className="w-full px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                    >
                      <option value="standard">{isBn ? 'স্ট্যান্ডার্ড (মূল)' : 'Standard'}</option>
                      <option value="compact">{isBn ? 'কম্প্যাক্ট' : 'Compact'}</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">{isBn ? 'স্বাক্ষর বিন্যাস' : 'Signature Layout'}</label>
                    <select
                      value={design.signatureLayout}
                      onChange={(e) => updateDesign('signatureLayout', e.target.value as AdmissionFormSignatureLayout)}
                      className="w-full px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                    >
                      <option value="standard">{isBn ? 'স্ট্যান্ডার্ড (মূল)' : 'Standard'}</option>
                      <option value="compact">{isBn ? 'কম্প্যাক্ট' : 'Compact'}</option>
                      <option value="spacious">{isBn ? 'প্রশস্ত' : 'Spacious'}</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">
                      {isBn ? `A4 মার্জিন (${design.pageMarginMm} মিমি)` : `A4 Margin (${design.pageMarginMm} mm)`}
                    </label>
                    <input
                      type="range"
                      min={6}
                      max={12}
                      step={1}
                      value={design.pageMarginMm}
                      onChange={(e) => updateDesign('pageMarginMm', Number(e.target.value))}
                      className="w-full"
                    />
                  </div>
                </div>
              </div>

              {/* 6. Safe Optional Section Visibility */}
              <div className="space-y-1.5">
                <div className="font-bold text-slate-800 dark:text-slate-200">
                  {isBn ? '৬. ঐচ্ছিক অংশ (আবশ্যিক অংশ সুরক্ষিত)' : '6. Optional Sections'}
                </div>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={design.showSiblingsSection}
                    onChange={(e) => updateDesign('showSiblingsSection', e.target.checked)}
                  />
                  <span>{isBn ? 'সহোদর তালিকা (সেকশন ৪)' : 'Siblings Table (Section 4)'}</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={design.showStipendSection}
                    onChange={(e) => updateDesign('showStipendSection', e.target.checked)}
                  />
                  <span>{isBn ? 'উপবৃত্তি ও আর্থিক সহায়তা (সেকশন ৫)' : 'Stipend / HSP-MIS (Section 5)'}</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={design.showFeeSection}
                    onChange={(e) => updateDesign('showFeeSection', e.target.checked)}
                  />
                  <span>{isBn ? 'ভর্তি ফি টেবিল (সেকশন ৬)' : 'Admission Fee Section (Section 6)'}</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={design.showOfficeUseSection}
                    onChange={(e) => updateDesign('showOfficeUseSection', e.target.checked)}
                  />
                  <span>{isBn ? 'দাপ্তরিক ব্যবহারের অংশ' : 'Office-Use Approval Section'}</span>
                </label>
              </div>
            </div>

            {canEditDesign && (
              <div className="p-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={savingDesign}
                  onClick={handleSaveDesign}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-semibold cursor-pointer disabled:opacity-50"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>{savingDesign ? (isBn ? 'সংরক্ষণ হচ্ছে...' : 'Saving...') : isBn ? 'ডিজাইন সংরক্ষণ করুন' : 'Save Design'}</span>
                </button>
              </div>
            )}
          </aside>
        )}
      </div>
    </div>
  );
};
