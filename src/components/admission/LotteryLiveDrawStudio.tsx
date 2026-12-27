import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Maximize2,
  Minimize2,
  Pause,
  Play,
  SkipForward,
  ShieldCheck,
  X,
  CheckCircle2,
  FastForward,
} from 'lucide-react';
import { AdmissionCampaign, AdmissionSelectionRun, Institution } from '../../types';
import { toBengaliNumber } from '../../utils/bengaliUtils';

interface LotteryLiveDrawStudioProps {
  isOpen: boolean;
  onClose: () => void;
  institution?: Institution | null;
  campaign: AdmissionCampaign;
  run: AdmissionSelectionRun;
  isBn: boolean;
}

/**
 * Live Draw Studio — Read-only projector presentation for an already-committed Lottery SelectionRun.
 *
 * CRITICAL INVARIANT:
 * - Animation ONLY reveals `run.entries` sequentially.
 * - Switching modes, pausing, skipping, refreshing, or closing NEVER redraws or invokes RNG.
 * - Privacy-minimized: never displays NID, DOB, guardian mobile, or residential address.
 */
export const LotteryLiveDrawStudio: React.FC<LotteryLiveDrawStudioProps> = ({
  isOpen,
  onClose,
  institution,
  campaign,
  run,
  isBn,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const prefersReducedMotion =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const selectedEntries = useMemo(
    () =>
      run.entries
        .filter((e) => e.outcome === 'selected')
        .sort((a, b) => (a.drawOrder || a.rank) - (b.drawOrder || b.rank)),
    [run.entries]
  );
  const waitlistedEntries = useMemo(
    () =>
      run.entries
        .filter((e) => e.outcome === 'waitlisted')
        .sort((a, b) => (a.waitlistPosition || a.rank) - (b.waitlistPosition || b.rank)),
    [run.entries]
  );

  const [revealedCount, setRevealedCount] = useState<number>(() =>
    prefersReducedMotion ? selectedEntries.length : 0
  );
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [reducedMotion, setReducedMotion] = useState<boolean>(prefersReducedMotion);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const [showWaitlist, setShowWaitlist] = useState<boolean>(false);

  const totalSeats = useMemo(
    () => run.frozenSeatPoolsSnapshot.reduce((sum, p) => sum + p.availableAtFreeze, 0),
    [run.frozenSeatPoolsSnapshot]
  );

  useEffect(() => {
    if (!isOpen) return;
    setRevealedCount(reducedMotion ? selectedEntries.length : 0);
    setIsPlaying(false);
    setShowWaitlist(false);
  }, [isOpen, run.id, reducedMotion, selectedEntries.length]);

  useEffect(() => {
    if (!isOpen || !isPlaying || reducedMotion) return;
    if (revealedCount >= selectedEntries.length) {
      setIsPlaying(false);
      return;
    }
    const timer = window.setTimeout(() => {
      setRevealedCount((prev) => Math.min(selectedEntries.length, prev + 1));
    }, 950);
    return () => window.clearTimeout(timer);
  }, [isOpen, isPlaying, reducedMotion, revealedCount, selectedEntries.length]);

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  if (!isOpen) return null;

  const currentEntry = revealedCount > 0 ? selectedEntries[revealedCount - 1] : null;
  const recentRevealed = selectedEntries.slice(Math.max(0, revealedCount - 6), revealedCount).reverse();
  const progressPct = selectedEntries.length > 0 ? Math.round((revealedCount / selectedEntries.length) * 100) : 100;

  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement && containerRef.current) {
        await containerRef.current.requestFullscreen();
      } else if (document.fullscreenElement) {
        await document.exitFullscreen();
      }
    } catch {
      // Fullscreen optional on restricted displays
    }
  };

  const instName = isBn
    ? institution?.nameBn || institution?.name || 'বিদ্যালোক'
    : institution?.name || institution?.nameBn || 'Biddalok';

  return (
    <div
      ref={containerRef}
      role="dialog"
      aria-modal="true"
      aria-label={isBn ? 'লাইভ লটারি ড্র স্টুডিও' : 'Live Lottery Draw Studio'}
      className="fixed inset-0 z-[100] bg-slate-950 text-slate-50 flex flex-col overflow-hidden"
    >
      {/* Top Bar */}
      <header className="px-6 py-4 border-b border-slate-800 flex items-center justify-between gap-4 bg-slate-900">
        <div className="flex items-center gap-3 min-w-0">
          {institution?.logoUrl && (
            <img
              src={institution.logoUrl}
              alt="Logo"
              className="w-10 h-10 object-contain rounded-lg bg-white p-1 shrink-0"
            />
          )}
          <div className="min-w-0">
            <h2 className="text-lg sm:text-xl font-bold tracking-tight truncate">{instName}</h2>
            <p className="text-xs sm:text-sm text-slate-300 truncate">
              {isBn ? campaign.titleBn : campaign.titleEn} &middot;{' '}
              {isBn ? campaign.classLabelBn || campaign.classLabel : campaign.classLabel} &middot;{' '}
              {isBn ? toBengaliNumber(campaign.sessionLabel) : campaign.sessionLabel}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => {
              const next = !reducedMotion;
              setReducedMotion(next);
              if (next) {
                setIsPlaying(false);
                setRevealedCount(selectedEntries.length);
              }
            }}
            className="px-3 py-1.5 rounded-lg text-xs font-semibold border border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-200 transition-colors cursor-pointer"
          >
            {reducedMotion
              ? isBn
                ? 'তাৎক্ষণিক মোড চালু'
                : 'Instant Mode On'
              : isBn
                ? 'Reduced Motion'
                : 'Reduced Motion'}
          </button>
          <button
            type="button"
            onClick={toggleFullscreen}
            className="p-2 rounded-lg border border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-200 transition-colors cursor-pointer"
            title={isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
          >
            {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-sm font-semibold text-slate-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
            <span>{isBn ? 'বন্ধ করুন' : 'Close'}</span>
          </button>
        </div>
      </header>

      {/* Counters Strip */}
      <div className="px-6 py-4 grid grid-cols-3 gap-4 border-b border-slate-800 bg-slate-900/60">
        <div className="rounded-xl border border-slate-800 bg-slate-900 px-5 py-3">
          <div className="text-xs font-medium text-slate-400">
            {isBn ? 'যোগ্য আবেদনকারী' : 'Eligible Applicants'}
          </div>
          <div className="text-2xl sm:text-4xl font-bold tabular-nums text-slate-100 mt-1">
            {isBn ? toBengaliNumber(run.frozenEligibleIds.length) : run.frozenEligibleIds.length}
          </div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-900 px-5 py-3">
          <div className="text-xs font-medium text-slate-400">
            {isBn ? 'অনুমোদিত খালি আসন' : 'Available Seats'}
          </div>
          <div className="text-2xl sm:text-4xl font-bold tabular-nums text-emerald-400 mt-1">
            {isBn ? toBengaliNumber(totalSeats) : totalSeats}
          </div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-900 px-5 py-3">
          <div className="text-xs font-medium text-slate-400">
            {isBn ? 'প্রকাশিত নির্বাচিত' : 'Revealed Selected'}
          </div>
          <div className="text-2xl sm:text-4xl font-bold tabular-nums text-amber-300 mt-1">
            {isBn
              ? `${toBengaliNumber(revealedCount)} / ${toBengaliNumber(selectedEntries.length)}`
              : `${revealedCount} / ${selectedEntries.length}`}
          </div>
        </div>
      </div>

      {/* Main Presentation Area */}
      <main className="flex-1 overflow-y-auto px-6 py-6 grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Primary Selected Application Number Stage */}
        <section className="lg:col-span-7 flex flex-col gap-5">
          <div className="rounded-2xl border border-slate-700 bg-slate-900 p-8 sm:p-10 text-center">
            <div className="text-sm font-semibold text-slate-300">
              {isBn ? 'নির্বাচিত আবেদন নম্বর' : 'Selected Application Number'}
            </div>

            {currentEntry ? (
              <div className="mt-5 space-y-3">
                <div className="inline-flex items-center justify-center px-6 py-3 rounded-xl bg-slate-800 border border-slate-700">
                  <span className="text-4xl sm:text-6xl font-extrabold tracking-wide font-mono text-white tabular-nums">
                    {currentEntry.applicationNo}
                  </span>
                </div>
                <div className="text-xl sm:text-2xl font-bold text-slate-100">
                  {currentEntry.publicDisplayName}
                </div>
                <div className="flex items-center justify-center gap-3 text-sm text-slate-300">
                  <span>
                    {isBn ? `ক্রম: #${toBengaliNumber(currentEntry.drawOrder || currentEntry.rank)}` : `Draw #${currentEntry.drawOrder || currentEntry.rank}`}
                  </span>
                  <span>&middot;</span>
                  <span>{currentEntry.quotaCode}</span>
                </div>
              </div>
            ) : (
              <div className="mt-6 py-8 text-slate-400 text-base">
                {selectedEntries.length === 0
                  ? isBn
                    ? 'এই ড্র-তে কোনো নির্বাচিত ফলাফল নেই।'
                    : 'No selected entries in this draw.'
                  : isBn
                    ? 'সংরক্ষিত ফলাফল পর্যায়ক্রমে প্রদর্শনের জন্য নিচের "শুরু করুন" বাটনে ক্লিক করুন।'
                    : 'Press "Start Reveal" below to display the committed draw outcomes sequentially.'}
              </div>
            )}

            {/* Progress Bar */}
            <div className="mt-8">
              <div className="h-2.5 w-full bg-slate-800 rounded-full overflow-hidden">
                <div
                  className="h-full bg-emerald-500 transition-all duration-300"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
              <div className="mt-2 flex items-center justify-between text-xs text-slate-400">
                <span>{isBn ? `অগ্রগতি: ${toBengaliNumber(progressPct)}%` : `Progress: ${progressPct}%`}</span>
                <span className="font-mono">
                  {run.runNo} &middot; SHA-256: {run.resultHash.slice(0, 12)}
                </span>
              </div>
            </div>
          </div>

          {/* Controls */}
          <div className="flex flex-wrap items-center justify-center gap-3">
            {revealedCount < selectedEntries.length && (
              <>
                <button
                  type="button"
                  onClick={() => setIsPlaying((p) => !p)}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-semibold text-sm transition-colors cursor-pointer"
                >
                  {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                  <span>
                    {isPlaying
                      ? isBn
                        ? 'বিরতি দিন'
                        : 'Pause'
                      : revealedCount === 0
                        ? isBn
                          ? 'প্রদর্শন শুরু করুন'
                          : 'Start Reveal'
                        : isBn
                          ? 'পুনরায় চালু করুন'
                          : 'Resume'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setIsPlaying(false);
                    setRevealedCount((prev) => Math.min(selectedEntries.length, prev + 1));
                  }}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100 font-semibold text-sm cursor-pointer"
                >
                  <SkipForward className="w-4 h-4" />
                  <span>{isBn ? 'পরবর্তী ১টি' : 'Next 1'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setIsPlaying(false);
                    setRevealedCount(selectedEntries.length);
                  }}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100 font-semibold text-sm cursor-pointer"
                >
                  <FastForward className="w-4 h-4" />
                  <span>{isBn ? 'সব একসাথে দেখুন' : 'Reveal All'}</span>
                </button>
              </>
            )}

            {revealedCount === selectedEntries.length && selectedEntries.length > 0 && (
              <div className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-950 border border-emerald-700 text-emerald-200 text-sm font-semibold">
                <CheckCircle2 className="w-4 h-4" />
                <span>{isBn ? 'সকল নির্বাচিত আবেদন নম্বর প্রদর্শিত হয়েছে' : 'All selected application numbers revealed'}</span>
              </div>
            )}

            {waitlistedEntries.length > 0 && (
              <button
                type="button"
                onClick={() => setShowWaitlist((w) => !w)}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-amber-200 font-semibold text-sm cursor-pointer"
              >
                <span>
                  {showWaitlist
                    ? isBn
                      ? 'নির্বাচিত তালিকা দেখুন'
                      : 'Show Selected List'
                    : isBn
                      ? `অপেক্ষমাণ তালিকা (${toBengaliNumber(waitlistedEntries.length)})`
                      : `Waiting List (${waitlistedEntries.length})`}
                </span>
              </button>
            )}
          </div>
        </section>

        {/* Right: Recent Revealed / Waitlist Panel */}
        <aside className="lg:col-span-5 rounded-2xl border border-slate-800 bg-slate-900 p-5">
          <h3 className="text-sm font-bold text-slate-200 pb-3 border-b border-slate-800">
            {showWaitlist
              ? isBn
                ? `অপেক্ষমাণ তালিকা (${toBengaliNumber(waitlistedEntries.length)} জন)`
                : `Waiting List (${waitlistedEntries.length})`
              : isBn
                ? 'সর্বশেষ প্রকাশিত নির্বাচিত তালিকা'
                : 'Recently Revealed Selected Numbers'}
          </h3>

          <div className="mt-3 space-y-2 max-h-[420px] overflow-y-auto pr-1">
            {showWaitlist ? (
              waitlistedEntries.map((item) => (
                <div
                  key={item.applicationId}
                  className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-lg bg-slate-800/80 border border-slate-700/80"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="text-xs font-bold font-mono text-amber-300 w-9 shrink-0">
                      W-{isBn ? toBengaliNumber(item.waitlistPosition || item.rank) : item.waitlistPosition || item.rank}
                    </span>
                    <span className="font-mono font-bold text-slate-100 text-sm shrink-0">
                      {item.applicationNo}
                    </span>
                    <span className="text-sm text-slate-300 truncate">{item.publicDisplayName}</span>
                  </div>
                  <span className="text-xs text-slate-400 shrink-0">{item.quotaCode}</span>
                </div>
              ))
            ) : recentRevealed.length > 0 ? (
              recentRevealed.map((item, idx) => (
                <div
                  key={item.applicationId}
                  className={`flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-lg border ${
                    idx === 0
                      ? 'bg-emerald-950/70 border-emerald-600'
                      : 'bg-slate-800/70 border-slate-700/70'
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="text-xs font-bold font-mono text-emerald-300 w-9 shrink-0">
                      #{isBn ? toBengaliNumber(item.drawOrder || item.rank) : item.drawOrder || item.rank}
                    </span>
                    <span className="font-mono font-bold text-white text-base shrink-0">
                      {item.applicationNo}
                    </span>
                    <span className="text-sm text-slate-200 truncate">{item.publicDisplayName}</span>
                  </div>
                  <span className="text-xs text-slate-400 shrink-0">{item.quotaCode}</span>
                </div>
              ))
            ) : (
              <p className="text-sm text-slate-400 py-6 text-center">
                {isBn ? 'এখনও কোনো ফলাফল প্রদর্শিত হয়নি।' : 'No selections revealed yet.'}
              </p>
            )}
          </div>

          {/* Cryptographic Audit Footer */}
          <div className="mt-4 pt-3 border-t border-slate-800 flex items-start gap-2 text-xs text-slate-400">
            <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              <div className="text-slate-300 font-medium">
                {isBn
                  ? 'সংরক্ষিত ফলাফল প্রদর্শন — এই স্ক্রিন নতুন কোনো লটারি ড্র করে না।'
                  : 'Committed Outcome Playback — This view never redraws or runs RNG.'}
              </div>
              <div className="font-mono text-[11px] break-all">
                Input: {run.inputHash.slice(0, 16)} &middot; Result: {run.resultHash.slice(0, 16)}
              </div>
            </div>
          </div>
        </aside>
      </main>
    </div>
  );
};
