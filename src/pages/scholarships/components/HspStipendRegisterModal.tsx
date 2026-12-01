import React, { useState } from 'react';
import { X, FileDown, Printer, ZoomIn, ZoomOut, Loader2, Eye, EyeOff } from 'lucide-react';
import { Institution } from '../../../types';
import { HspStipendApplication } from '../hsp/hspTypes';
import { toBengaliDigitsPreserveLeadingZeros } from '../hsp/hspValidation';
import { HspStipendRegisterDocument } from './HspStipendRegisterDocument';
import { downloadHspStipendRegisterPdf } from '../utils/hspStipendPdfExporter';
import { toast } from 'react-hot-toast';

interface HspStipendRegisterModalProps {
  isOpen: boolean;
  onClose: () => void;
  applications: HspStipendApplication[];
  institution: Institution;
  canViewSensitive: boolean;
}

export const HspStipendRegisterModal: React.FC<HspStipendRegisterModalProps> = ({
  isOpen,
  onClose,
  applications,
  institution,
  canViewSensitive,
}) => {
  const [zoom, setZoom] = useState(0.85);
  const [isExporting, setIsExporting] = useState(false);
  const [showUnmasked, setShowUnmasked] = useState(false);

  if (!isOpen) return null;

  const handleDownloadPdf = async () => {
    if (applications.length === 0) {
      toast.error('ডাউনলোড করার মতো কোনো আবেদন নেই');
      return;
    }
    try {
      setIsExporting(true);
      toast.loading('তালিকা পিডিএফ তৈরি হচ্ছে...', { id: 'hsp-reg-pdf' });
      await downloadHspStipendRegisterPdf(applications, institution);
      toast.success('তালিকা পিডিএফ ডাউনলোড হয়েছে', { id: 'hsp-reg-pdf' });
    } catch (err: any) {
      toast.error(err?.message || 'পিডিএফ তৈরি ব্যর্থ হয়েছে', { id: 'hsp-reg-pdf' });
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/70 backdrop-blur-xs p-3 overflow-y-auto">
      <div className="bg-slate-100 w-full max-w-7xl rounded-2xl shadow-2xl border border-slate-300 overflow-hidden flex flex-col h-[92vh]">
        <div className="px-5 py-3 bg-white border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 shrink-0 print:hidden">
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              সমন্বিত উপবৃত্তি আবেদন তালিকা (A4 ল্যান্ডস্কেপ)
            </h3>
            <p className="text-[11px] text-slate-500">
              মোট আবেদন: {toBengaliDigitsPreserveLeadingZeros(applications.length)} জন
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {canViewSensitive && (
              <button
                type="button"
                onClick={() => setShowUnmasked((v) => !v)}
                className="px-3 py-1.5 rounded-lg border border-slate-300 text-slate-700 hover:bg-slate-50 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                {showUnmasked ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                <span>{showUnmasked ? 'নম্বর আড়াল করুন' : 'পূর্ণ নম্বর দেখুন'}</span>
              </button>
            )}

            <div className="flex items-center bg-slate-100 rounded-lg p-0.5 border border-slate-200">
              <button
                type="button"
                onClick={() => setZoom((z) => Math.max(0.55, +(z - 0.1).toFixed(2)))}
                className="p-1 text-slate-600 hover:text-slate-900 rounded cursor-pointer"
                aria-label="জুম কমান"
              >
                <ZoomOut className="w-3.5 h-3.5" />
              </button>
              <span className="text-[11px] font-semibold px-2 text-slate-700">
                {toBengaliDigitsPreserveLeadingZeros(Math.round(zoom * 100))}%
              </span>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(1.25, +(z + 0.1).toFixed(2)))}
                className="p-1 text-slate-600 hover:text-slate-900 rounded cursor-pointer"
                aria-label="জুম বাড়ান"
              >
                <ZoomIn className="w-3.5 h-3.5" />
              </button>
            </div>

            <button
              type="button"
              onClick={() => window.print()}
              className="px-3.5 py-1.5 rounded-lg border border-slate-300 text-slate-700 hover:bg-slate-50 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>প্রিন্ট</span>
            </button>

            <button
              type="button"
              disabled={isExporting || applications.length === 0}
              onClick={handleDownloadPdf}
              className="px-3.5 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {isExporting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileDown className="w-3.5 h-3.5" />}
              <span>পিডিএফ</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg hover:bg-slate-100 cursor-pointer"
              aria-label="বন্ধ করুন"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-auto p-6 flex justify-center bg-slate-200/60 print:p-0 print:bg-white">
          <div style={{ transform: `scale(${zoom})`, transformOrigin: 'top center' }}>
            <div className="bg-white shadow-xl print:shadow-none">
              <HspStipendRegisterDocument
                applications={applications}
                institution={institution}
                showUnmaskedNumbers={canViewSensitive && showUnmasked}
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
