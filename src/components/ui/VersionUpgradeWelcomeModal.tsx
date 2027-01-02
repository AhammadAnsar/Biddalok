import React, { useEffect, useState } from 'react';
import { CheckCircle2, Sparkles, ShieldCheck, ArrowRight, X } from 'lucide-react';
import { APP_VERSION } from '../../version';
import { useAppStore } from '../../store/useAppStore';

export const LAST_SEEN_VERSION_STORAGE_KEY = 'biddalok_last_seen_app_version';

export interface UpgradeCheckResult {
  shouldShow: boolean;
  previousVersion: string | null;
}

/**
 * Pure helper to determine whether the version upgrade celebration modal should display.
 * - Shows when an existing user upgrades from an older version (e.g. 1.1.0 -> 1.1.1).
 * - Shows once when upgrading from a pre-tracking installation that already has workspace data.
 * - Never interrupts a brand-new fresh installation.
 */
export function evaluateVersionUpgradeState(params: {
  storedVersion: string | null;
  currentVersion: string;
  hasExistingWorkspaceData: boolean;
}): UpgradeCheckResult {
  const { storedVersion, currentVersion, hasExistingWorkspaceData } = params;
  if (storedVersion === currentVersion) {
    return { shouldShow: false, previousVersion: null };
  }
  if (storedVersion && storedVersion !== currentVersion) {
    return { shouldShow: true, previousVersion: storedVersion };
  }
  if (!storedVersion && hasExistingWorkspaceData) {
    return { shouldShow: true, previousVersion: '1.1.0' };
  }
  return { shouldShow: false, previousVersion: null };
}

export const VersionUpgradeWelcomeModal: React.FC = () => {
  const { language, institution, students } = useAppStore();
  const isBn = language === 'bn';

  const [isOpen, setIsOpen] = useState(false);
  const [previousVersion, setPreviousVersion] = useState<string | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.localStorage) return;
    try {
      const storedVersion = window.localStorage.getItem(LAST_SEEN_VERSION_STORAGE_KEY);
      const hasExistingWorkspaceData = Boolean(
        window.localStorage.getItem('biddalok-storage') ||
          (institution?.name && institution.name.trim().length > 0) ||
          (students && students.length > 0)
      );

      const check = evaluateVersionUpgradeState({
        storedVersion,
        currentVersion: APP_VERSION,
        hasExistingWorkspaceData
      });

      if (check.shouldShow) {
        setPreviousVersion(check.previousVersion);
        setIsOpen(true);
      } else if (!storedVersion) {
        window.localStorage.setItem(LAST_SEEN_VERSION_STORAGE_KEY, APP_VERSION);
      }
    } catch {
      // Ignore storage access errors in restricted contexts
    }
  }, [institution?.name, students]);

  const handleDismiss = () => {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(LAST_SEEN_VERSION_STORAGE_KEY, APP_VERSION);
      }
    } catch {
      // ignore
    }
    setIsOpen(false);
  };

  if (!isOpen) return null;

  const highlights = isBn
    ? [
        'প্রতিষ্ঠানের ধরন ও উপধরন নিশ্চিতকরণ ব্যানার প্রতিবার চালুতে ফিরে আসার সমস্যা স্থায়ীভাবে সমাধান করা হয়েছে — একবার নিশ্চিত করলেই তা স্থায়ীভাবে সংরক্ষিত থাকবে।',
        'Attendance Studio (ZKTeco TCP ডিভাইস কানেক্টর, লাইভ নোটিফিকেশন ফিড, মাসিক রিপোর্ট ও PDF/Excel প্যারিটি, SQLite v13 / Dexie v23) যুক্ত হয়েছে।',
        'সহজ সরাসরি ভর্তি (নতুন ভর্তি), ঐচ্ছিক ভর্তি নির্বাচন (ভর্তি পরীক্ষা ও ৪-অ্যাভাটার লাইভ লটারি স্টুডিও), ২-পৃষ্ঠার ভর্তি ফরম ও ফরম ডিজাইন স্টুডিও যুক্ত হয়েছে।',
        'একক-কর্তৃত্ব ডাটাবেজ আর্কিটেকচার, আইসোলেটেড কনকারেন্ট ট্রানজ্যাকশন এবং FK-সেফ শিক্ষার্থী ডিলিট ও একাডেমিক অর্ডারিং যুক্ত হয়েছে।'
      ]
    : [
        'Permanently fixed the one-time Institution Type & Subtype confirmation banner reappearing on every desktop launch — confirmed profiles now persist durably.',
        'Integrated Attendance Studio with ZKTeco TCP connector, hardened DeviceSupervisor, live notification feed, and monthly report/PDF/Excel parity (SQLite v13 / Dexie v23).',
        'Delivered simplified direct enrollment, optional Admission Selection (Exam & 4-Avatar Live Lottery Studio), merit-roll finalization, and 2-page Admission Form Design Studio.',
        'Hardened single-authority database architecture with isolated concurrent transactions, OCC conflict detection, FK-safe student deletion, and canonical academic ordering.'
      ];

  return (
    <div className="fixed inset-0 z-[100] bg-slate-950/60 backdrop-blur-[2px] flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-lg overflow-hidden">
        {/* Clean Institutional Celebration Header */}
        <div className="px-6 py-5 bg-gradient-to-r from-emerald-700 to-teal-700 text-white relative">
          <button
            type="button"
            onClick={handleDismiss}
            aria-label={isBn ? 'বন্ধ করুন' : 'Close'}
            className="absolute top-3.5 right-3.5 p-1.5 rounded-lg text-white/80 hover:text-white hover:bg-white/15 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>

          <div className="flex items-center gap-2 text-emerald-100 text-xs font-semibold mb-1.5">
            <Sparkles className="w-4 h-4 text-amber-300 shrink-0" />
            <span>
              {previousVersion
                ? isBn
                  ? `সফল আপগ্রেড: v${previousVersion} → v${APP_VERSION}`
                  : `Successfully Upgraded: v${previousVersion} → v${APP_VERSION}`
                : isBn
                ? `নতুন সংস্করণ v${APP_VERSION}`
                : `New Version v${APP_VERSION}`}
            </span>
          </div>

          <h2 className="text-lg font-bold tracking-tight">
            {isBn
              ? `বিদ্যালোক v${APP_VERSION}-এ স্বাগতম!`
              : `Welcome to Biddalok v${APP_VERSION}!`}
          </h2>
          <p className="text-xs text-emerald-50/90 mt-1 leading-relaxed">
            {isBn
              ? 'আপনার সফটওয়্যারটি সর্বশেষ সংস্করণে হালনাগাদ হয়েছে। এখন আরও নির্ভুল ও দ্রুত কাজ করতে পারবেন।'
              : 'Your workspace has been updated smoothly to the latest release with improved accuracy and speed.'}
          </p>
        </div>

        {/* Highlights Body */}
        <div className="p-6 space-y-4">
          <div className="space-y-2.5">
            <div className="text-xs font-bold text-slate-500 uppercase tracking-wide">
              {isBn ? 'এই সংস্করণে নতুন কী যুক্ত হয়েছে' : "What's Improved in This Release"}
            </div>
            <ul className="space-y-2">
              {highlights.map((item, idx) => (
                <li key={idx} className="flex items-start gap-2.5 text-xs text-slate-700 leading-relaxed">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="px-3.5 py-2.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center gap-2.5 text-[11px] text-slate-600">
            <ShieldCheck className="w-4 h-4 text-teal-600 shrink-0" />
            <span>
              {isBn
                ? 'আপনার প্রতিষ্ঠানের সকল শিক্ষার্থী, পরীক্ষা ও হিসাবের ডাটাবেজ সম্পূর্ণ নিরাপদ ও অক্ষুণ্ণ রয়েছে।'
                : 'All institutional records, exam marks, and databases have been safely preserved.'}
            </span>
          </div>
        </div>

        {/* Footer Action */}
        <div className="px-6 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-end">
          <button
            type="button"
            onClick={handleDismiss}
            className="inline-flex items-center gap-1.5 px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-2xs transition-colors cursor-pointer"
          >
            <span>{isBn ? 'কাজ শুরু করুন' : 'Continue to Workspace'}</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
};
