import React, { useEffect, useState, useCallback } from 'react';
import { RefreshCw, CheckCircle2 } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import {
  detectLegacyLayoutOrStructureDrift,
  executeSeamlessUpdateAndLayoutMerge,
} from '../../services/layoutAndSchemaMergeService';
import { toast } from '../../utils/toast';

export const LegacyLayoutMergeBanner: React.FC<{ compactButtonOnly?: boolean }> = ({
  compactButtonOnly = false,
}) => {
  const language = useAppStore((s) => s.language);
  const studentsLen = useAppStore((s) => (s.students || []).length);
  const classesLen = useAppStore((s) => (s.academicClasses || []).length);
  const isBn = language === 'bn';

  const [hasDrift, setHasDrift] = useState(false);
  const [reasons, setReasons] = useState<string[]>([]);
  const [isMerging, setIsMerging] = useState(false);

  const recheck = useCallback(() => {
    const report = detectLegacyLayoutOrStructureDrift();
    setHasDrift(report.hasDrift);
    setReasons(isBn ? report.reasonsBn : report.reasonsEn);
  }, [isBn]);

  // Run silent non-destructive data/default merge automatically once on mount
  useEffect(() => {
    let mounted = true;
    const report = detectLegacyLayoutOrStructureDrift();
    if (report.hasDrift) {
      executeSeamlessUpdateAndLayoutMerge({ clearServiceWorkerCache: false, reloadPage: false })
        .then(() => {
          if (mounted) recheck();
        })
        .catch(() => {
          if (mounted) recheck();
        });
    } else {
      recheck();
    }
    return () => {
      mounted = false;
    };
  }, [studentsLen, classesLen, recheck]);

  const handleManualMerge = async () => {
    setIsMerging(true);
    try {
      const res = await executeSeamlessUpdateAndLayoutMerge({
        clearServiceWorkerCache: true,
        reloadPage: false,
      });
      toast.success(
        isBn
          ? `নতুন লেআউট ও ডাটা স্ট্রাকচার সফলভাবে মার্জ হয়েছে (${res.updatedStudents} টি রেকর্ড সমন্বিত)। পেজ রিফ্রেশ হচ্ছে...`
          : `Latest layout & data structure merged (${res.updatedStudents} records normalized). Reloading...`
      );
      setTimeout(() => {
        if (typeof window !== 'undefined') {
          window.location.reload();
        }
      }, 650);
    } catch (err: any) {
      toast.error(err?.message || (isBn ? 'মার্জ করতে সমস্যা হয়েছে।' : 'Failed to merge layout.'));
      setIsMerging(false);
    }
  };

  if (compactButtonOnly) {
    return (
      <button
        type="button"
        onClick={handleManualMerge}
        disabled={isMerging}
        title={
          isBn
            ? 'পুরাতন ক্যাশ/স্ট্রাকচার পরিষ্কার করে নতুন লেআউট ও আপডেট মার্জ করুন (কোনো ডাটা মুছবে না)'
            : 'Merge latest layout, defaults & structure without losing any data'
        }
        className="inline-flex items-center gap-1.5 px-2.5 h-9 sm:h-8 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 hover:bg-emerald-100 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 text-xs font-semibold transition-colors cursor-pointer shrink-0"
      >
        <RefreshCw className={`w-3.5 h-3.5 ${isMerging ? 'animate-spin' : ''}`} />
        <span className="hidden xl:inline">
          {isBn ? 'লেআউট মার্জ' : 'Sync Layout'}
        </span>
      </button>
    );
  }

  if (!hasDrift) return null;

  return (
    <div className="bg-emerald-950 text-emerald-50 px-3.5 sm:px-5 py-2 flex flex-wrap items-center justify-between gap-2 text-xs border-b border-emerald-800 shrink-0 print:hidden">
      <div className="flex items-center gap-2 min-w-0">
        <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
        <span className="truncate">
          {isBn
            ? `পুরাতন ইনস্টলেশনের স্ট্রাকচার শনাক্ত হয়েছে (${reasons.join(' • ')}) — ডাটা অক্ষুণ্ন রেখে নতুন লেআউটে মার্জ করুন।`
            : `Legacy installation structure detected (${reasons.join(' • ')}) — merge cleanly into the latest layout.`}
        </span>
      </div>
      <button
        type="button"
        onClick={handleManualMerge}
        disabled={isMerging}
        className="inline-flex items-center gap-1.5 px-3 py-1 rounded-md bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs transition-colors cursor-pointer shrink-0"
      >
        <RefreshCw className={`w-3.5 h-3.5 ${isMerging ? 'animate-spin' : ''}`} />
        <span>{isBn ? 'নতুন লেআউট ও আপডেট মার্জ করুন' : 'Merge Latest Layout & Update'}</span>
      </button>
    </div>
  );
};
