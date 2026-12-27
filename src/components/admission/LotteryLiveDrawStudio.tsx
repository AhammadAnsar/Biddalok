import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
  Volume2,
  VolumeX,
  Eye,
  EyeOff,
  RotateCcw,
  ArrowRight,
  Sparkles,
} from 'lucide-react';
import { AdmissionCampaign, AdmissionSelectionEntry, AdmissionSelectionRun, Institution } from '../../types';
import { toBengaliNumber } from '../../utils/bengaliUtils';

interface LotteryLiveDrawStudioProps {
  isOpen: boolean;
  onClose: () => void;
  onOpenResults?: () => void;
  institution?: Institution | null;
  campaign: AdmissionCampaign;
  run: AdmissionSelectionRun;
  isBn: boolean;
}

type RevealPhase = 'ready' | 'reaching' | 'stirring' | 'picking' | 'unfolding' | 'revealed';
type PaceMode = 'slow' | 'normal' | 'fast';

const PACE_DURATIONS: Record<
  PaceMode,
  { reach: number; stir: number; pick: number; unfold: number; hold: number }
> = {
  slow: { reach: 560, stir: 760, pick: 560, unfold: 680, hold: 2200 },
  normal: { reach: 420, stir: 560, pick: 420, unfold: 520, hold: 1500 },
  fast: { reach: 260, stir: 320, pick: 260, unfold: 340, hold: 900 },
};

const MAX_VISIBLE_FLOATING_ROWS = 8;

/**
 * Optional public-projection name masker — keeps applicationNo crisp while masking
 * personal surname letters when strict public privacy mode is toggled on.
 */
function formatProjectedDisplayName(rawName: string, maskNames: boolean): string {
  const trimmed = (rawName || '').trim();
  if (!maskNames || trimmed.length <= 3) return trimmed;
  const parts = trimmed.split(/\s+/);
  return parts
    .map((part, idx) => {
      if (idx === 0) return part;
      const chars = Array.from(part);
      if (chars.length <= 2) return `${chars[0]}*`;
      return `${chars[0]}${'•'.repeat(Math.min(4, chars.length - 1))}`;
    })
    .join(' ');
}

/**
 * Gentle, optional Web Audio ceremony chime (OFF by default; zero external audio files).
 */
function playCeremonyChime() {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const freqs = [523.25, 659.25, 783.99];
    freqs.forEach((f, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(f, now + idx * 0.08);
      gain.gain.setValueAtTime(0.001, now + idx * 0.08);
      gain.gain.exponentialRampToValueAtTime(0.06, now + idx * 0.08 + 0.04);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.08 + 0.45);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.08);
      osc.stop(now + idx * 0.08 + 0.48);
    });
    window.setTimeout(() => {
      ctx.close().catch(() => {});
    }, 900);
  } catch {
    // Audio optional
  }
}

/**
 * Precomputed decorative paper slip positions inside the transparent glass lottery jar.
 */
const JAR_SLIPS = [
  { x: 24, y: 112, rot: -18, tone: '#fef3c7' },
  { x: 52, y: 118, rot: 14, tone: '#ffffff' },
  { x: 84, y: 114, rot: -8, tone: '#fde68a' },
  { x: 114, y: 119, rot: 22, tone: '#f8fafc' },
  { x: 36, y: 98, rot: 28, tone: '#ffffff' },
  { x: 68, y: 102, rot: -24, tone: '#fef9c3' },
  { x: 100, y: 100, rot: 12, tone: '#ffffff' },
  { x: 28, y: 84, rot: -12, tone: '#fde68a' },
  { x: 58, y: 88, rot: 18, tone: '#f1f5f9' },
  { x: 88, y: 85, rot: -20, tone: '#fef3c7' },
  { x: 116, y: 90, rot: 9, tone: '#ffffff' },
  { x: 44, y: 74, rot: -6, tone: '#ffffff' },
  { x: 76, y: 76, rot: 24, tone: '#fef3c7' },
  { x: 104, y: 75, rot: -15, tone: '#f8fafc' },
  { x: 62, y: 66, rot: 6, tone: '#fde68a' },
  { x: 86, y: 66, rot: -11, tone: '#ffffff' },
];

/**
 * Premium Live Lottery Studio — Auditorium Ceremony Presentation for an already-committed SelectionRun.
 *
 * CRITICAL INTEGRITY INVARIANT:
 * - Animation ONLY reveals `run.entries` sequentially in committed `drawOrder`.
 * - NEVER invokes RNG, NEVER modifies admission state, NEVER creates Student/Enrollment/Finance records.
 * - Persists viewing cursor only (`sessionStorage`) so refresh/interruption resumes the same committed draw.
 */
export const LotteryLiveDrawStudio: React.FC<LotteryLiveDrawStudioProps> = ({
  isOpen,
  onClose,
  onOpenResults,
  institution,
  campaign,
  run,
  isBn,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const timersRef = useRef<number[]>([]);
  const isAnimatingRef = useRef<boolean>(false);

  const prefersReducedMotion =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const storageKey = `biddalok_lottery_view_${run.id}_${run.resultHash.slice(0, 12)}`;

  const selectedEntries = useMemo<AdmissionSelectionEntry[]>(
    () =>
      run.entries
        .filter((e) => e.outcome === 'selected')
        .sort((a, b) => (a.drawOrder || a.rank) - (b.drawOrder || b.rank)),
    [run.entries]
  );
  const waitlistedEntries = useMemo<AdmissionSelectionEntry[]>(
    () =>
      run.entries
        .filter((e) => e.outcome === 'waitlisted')
        .sort((a, b) => (a.waitlistPosition || a.rank) - (b.waitlistPosition || b.rank)),
    [run.entries]
  );

  const totalSeats = useMemo(
    () => run.frozenSeatPoolsSnapshot.reduce((sum, p) => sum + p.availableAtFreeze, 0),
    [run.frozenSeatPoolsSnapshot]
  );

  // Restore exact viewing position on refresh/reopen without ever redrawing
  const readSavedCursor = useCallback((): number => {
    if (typeof window === 'undefined') return 0;
    try {
      const raw = window.sessionStorage.getItem(storageKey);
      const parsed = raw ? parseInt(raw, 10) : 0;
      if (Number.isFinite(parsed) && parsed >= 0 && parsed <= selectedEntries.length) {
        return parsed;
      }
    } catch {
      // ignore storage restrictions
    }
    return 0;
  }, [storageKey, selectedEntries.length]);

  const [revealedCount, setRevealedCount] = useState<number>(() => readSavedCursor());
  const [pendingEntry, setPendingEntry] = useState<AdmissionSelectionEntry | null>(null);
  const [phase, setPhase] = useState<RevealPhase>('ready');
  const [autoMode, setAutoMode] = useState<boolean>(false);
  const [pace, setPace] = useState<PaceMode>('normal');
  const [reducedMotion, setReducedMotion] = useState<boolean>(prefersReducedMotion);
  const [soundEnabled, setSoundEnabled] = useState<boolean>(false);
  const [maskNames, setMaskNames] = useState<boolean>(false);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);

  const clearAllTimers = useCallback(() => {
    for (const id of timersRef.current) {
      window.clearTimeout(id);
    }
    timersRef.current = [];
  }, []);

  const schedule = useCallback((fn: () => void, ms: number) => {
    const id = window.setTimeout(fn, ms);
    timersRef.current.push(id);
  }, []);

  // Sync viewing cursor to sessionStorage
  useEffect(() => {
    if (!isOpen) return;
    try {
      window.sessionStorage.setItem(storageKey, String(revealedCount));
    } catch {
      // ignore
    }
  }, [isOpen, revealedCount, storageKey]);

  // Restore saved cursor when opening
  useEffect(() => {
    if (!isOpen) {
      clearAllTimers();
      isAnimatingRef.current = false;
      setAutoMode(false);
      setPhase('ready');
      setPendingEntry(null);
      return;
    }
    const restored = readSavedCursor();
    setRevealedCount(restored);
    setPhase('ready');
    setPendingEntry(null);
    isAnimatingRef.current = false;
  }, [isOpen, run.id, readSavedCursor, clearAllTimers]);

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  // Cleanup timers on unmount
  useEffect(() => () => clearAllTimers(), [clearAllTimers]);

  /**
   * Executes ONE complete choreographed reveal for `selectedEntries[revealedCount]`.
   * Strictly guards against double-clicks and overlapping timers via `isAnimatingRef`.
   */
  const revealNextOne = useCallback(() => {
    if (isAnimatingRef.current) return;
    if (revealedCount >= selectedEntries.length) {
      setAutoMode(false);
      return;
    }

    const nextWinner = selectedEntries[revealedCount];
    if (!nextWinner) return;

    if (reducedMotion) {
      setPendingEntry(nextWinner);
      setPhase('revealed');
      setRevealedCount((c) => Math.min(selectedEntries.length, c + 1));
      if (soundEnabled) playCeremonyChime();
      schedule(() => {
        setPhase('ready');
      }, 250);
      return;
    }

    isAnimatingRef.current = true;
    clearAllTimers();
    setPendingEntry(nextWinner);

    const d = PACE_DURATIONS[pace];
    setPhase('reaching');

    schedule(() => {
      setPhase('stirring');
      schedule(() => {
        setPhase('picking');
        schedule(() => {
          setPhase('unfolding');
          schedule(() => {
            setPhase('revealed');
            if (soundEnabled) playCeremonyChime();
            // Commit winner into right-hand floating list as soon as the card unfolds
            setRevealedCount((c) => Math.min(selectedEntries.length, c + 1));
            schedule(() => {
              setPhase('ready');
              isAnimatingRef.current = false;
            }, d.hold);
          }, d.unfold);
        }, d.pick);
      }, d.stir);
    }, d.reach);
  }, [revealedCount, selectedEntries, reducedMotion, pace, soundEnabled, clearAllTimers, schedule]);

  // Skip current in-flight animation cleanly without skipping any winner
  const handleSkipCurrentAnimation = useCallback(() => {
    if (!isAnimatingRef.current || !pendingEntry) return;
    clearAllTimers();
    const expectedIndex = selectedEntries.findIndex((e) => e.applicationId === pendingEntry.applicationId);
    if (expectedIndex >= 0 && revealedCount <= expectedIndex) {
      setRevealedCount(expectedIndex + 1);
    }
    setPhase('ready');
    isAnimatingRef.current = false;
  }, [clearAllTimers, pendingEntry, selectedEntries, revealedCount]);

  // Auto mode driver — triggers next reveal ONLY after the previous animation has fully finished!
  useEffect(() => {
    if (!isOpen || !autoMode) return;
    if (phase !== 'ready' || isAnimatingRef.current) return;
    if (revealedCount >= selectedEntries.length) {
      setAutoMode(false);
      return;
    }
    const gapMs = reducedMotion ? 700 : pace === 'fast' ? 280 : pace === 'slow' ? 650 : 420;
    const t = window.setTimeout(() => {
      revealNextOne();
    }, gapMs);
    return () => window.clearTimeout(t);
  }, [isOpen, autoMode, phase, revealedCount, selectedEntries.length, reducedMotion, pace, revealNextOne]);

  // Keyboard accessibility: Space / Enter triggers next draw in manual mode, Esc closes
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      } else if (e.key === ' ' && !autoMode && document.activeElement?.tagName !== 'BUTTON') {
        e.preventDefault();
        revealNextOne();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, autoMode, onClose, revealNextOne]);

  if (!isOpen) return null;

  const isComplete = revealedCount >= selectedEntries.length && selectedEntries.length > 0 && phase === 'ready';
  const latestRevealed = revealedCount > 0 ? selectedEntries[revealedCount - 1] : null;
  const activeDisplayEntry = phase === 'unfolding' || phase === 'revealed' ? pendingEntry : latestRevealed;

  // Chronological floating window: oldest exits top, newest enters bottom!
  const windowStart = Math.max(0, revealedCount - MAX_VISIBLE_FLOATING_ROWS);
  const visibleFloatingEntries = selectedEntries.slice(windowStart, revealedCount);
  const hiddenAboveCount = windowStart;

  const remainingSlipsRatio =
    selectedEntries.length > 0 ? Math.max(0.25, 1 - revealedCount / Math.max(selectedEntries.length, 1)) : 1;
  const visibleJarSlips = JAR_SLIPS.slice(0, Math.max(5, Math.round(JAR_SLIPS.length * remainingSlipsRatio)));

  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement && containerRef.current) {
        await containerRef.current.requestFullscreen();
      } else if (document.fullscreenElement) {
        await document.exitFullscreen();
      }
    } catch {
      // Fullscreen optional
    }
  };

  const instName = isBn
    ? institution?.nameBn || institution?.name || 'বিদ্যালোক শিক্ষা প্রতিষ্ঠান'
    : institution?.name || institution?.nameBn || 'Biddalok Institution';

  // Articulated arm transform per reveal phase
  const armTransform =
    phase === 'reaching'
      ? 'rotate(-46deg) translate(22px, -6px)'
      : phase === 'stirring'
        ? 'rotate(-54deg) translate(28px, 6px)'
        : phase === 'picking'
          ? 'rotate(-16deg) translate(12px, -32px)'
          : phase === 'unfolding' || phase === 'revealed'
            ? 'rotate(-8deg) translate(8px, -18px)'
            : 'rotate(6deg) translate(0px, 0px)';

  return (
    <div
      ref={containerRef}
      role="dialog"
      aria-modal="true"
      aria-label={isBn ? 'লাইভ লটারি ড্র স্টুডিও' : 'Live Lottery Draw Studio'}
      className="fixed inset-0 z-[100] bg-[#0b1220] text-slate-50 flex flex-col overflow-hidden select-none"
      style={{
        backgroundImage:
          'radial-gradient(ellipse 70% 55% at 38% 28%, rgba(30, 64, 175, 0.24), transparent 70%), radial-gradient(ellipse 50% 40% at 50% 90%, rgba(16, 185, 129, 0.10), transparent 70%)',
      }}
    >
      {/* Inline scoped keyframes for slip stirring, 3D paper unfold, celebratory light burst & floating list glide */}
      <style>{`
        @keyframes bdlkStir {
          0%, 100% { transform: translate(0px, 0px) rotate(0deg); }
          25% { transform: translate(5px, -5px) rotate(12deg); }
          50% { transform: translate(-5px, -2px) rotate(-14deg); }
          75% { transform: translate(3px, 4px) rotate(8deg); }
        }
        @keyframes bdlkUnfold {
          0% { opacity: 0.2; transform: perspective(900px) rotateX(68deg) scale(0.72) translateY(28px); }
          100% { opacity: 1; transform: perspective(900px) rotateX(0deg) scale(1) translateY(0px); }
        }
        @keyframes bdlkBurst {
          0% { opacity: 0; transform: scale(0.4); }
          30% { opacity: 0.95; }
          100% { opacity: 0; transform: scale(1.45); }
        }
        @keyframes bdlkRowEnter {
          0% { opacity: 0; transform: translateY(16px); }
          100% { opacity: 1; transform: translateY(0); }
        }
        .bdlk-stir-slip { animation: bdlkStir 0.42s ease-in-out infinite; }
        .bdlk-unfold-card { animation: bdlkUnfold 0.52s cubic-bezier(0.22, 1, 0.36, 1) forwards; }
        .bdlk-burst { animation: bdlkBurst 1.05s cubic-bezier(0.16, 1, 0.3, 1) forwards; }
        .bdlk-row-enter { animation: bdlkRowEnter 0.4s cubic-bezier(0.22, 1, 0.36, 1) forwards; }
      `}</style>

      {/* Auditorium Header — Institution Identity + Key Ceremony Figures */}
      <header className="px-5 lg:px-8 py-3.5 border-b border-slate-800/90 bg-slate-950/80 backdrop-blur-sm flex flex-wrap items-center justify-between gap-4 shrink-0">
        <div className="flex items-center gap-3.5 min-w-0">
          {institution?.logoUrl && (
            <img
              src={institution.logoUrl}
              alt={instName}
              className="w-11 h-11 object-contain rounded-xl bg-white p-1 shadow-sm shrink-0"
            />
          )}
          <div className="min-w-0">
            <h1 className="text-lg sm:text-xl lg:text-2xl font-bold tracking-tight text-white truncate">
              {instName}
            </h1>
            <div className="flex flex-wrap items-center gap-2 text-xs sm:text-sm text-slate-300">
              <span>{isBn ? campaign.classLabelBn || campaign.classLabel : campaign.classLabel}</span>
              <span className="text-slate-600">&middot;</span>
              <span>{isBn ? `শিক্ষাবর্ষ ${toBengaliNumber(campaign.admissionYearLabel)}` : `Year ${campaign.admissionYearLabel}`}</span>
              <span className="text-slate-600">&middot;</span>
              <span className="text-emerald-300 font-semibold tabular-nums">
                {isBn
                  ? `নির্বাচিত: ${toBengaliNumber(revealedCount)} / ${toBengaliNumber(selectedEntries.length)} (মোট আসন: ${toBengaliNumber(totalSeats)})`
                  : `Selected: ${revealedCount} / ${selectedEntries.length} (Total Seats: ${totalSeats})`}
              </span>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setMaskNames((m) => !m)}
            title={isBn ? 'প্রজেক্টর নাম গোপনীয়তা' : 'Toggle public name masking'}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold border border-slate-700 bg-slate-900 hover:bg-slate-800 text-slate-200 cursor-pointer"
          >
            {maskNames ? <EyeOff className="w-3.5 h-3.5 text-amber-300" /> : <Eye className="w-3.5 h-3.5" />}
            <span className="hidden sm:inline">{maskNames ? (isBn ? 'আংশিক নাম' : 'Masked') : isBn ? 'পূর্ণ নাম' : 'Full Name'}</span>
          </button>

          <button
            type="button"
            onClick={() => setSoundEnabled((s) => !s)}
            title={isBn ? 'শব্দ চালু/বন্ধ' : 'Toggle ceremony chime'}
            className="p-2 rounded-lg border border-slate-700 bg-slate-900 hover:bg-slate-800 text-slate-200 cursor-pointer"
          >
            {soundEnabled ? <Volume2 className="w-4 h-4 text-emerald-400" /> : <VolumeX className="w-4 h-4 text-slate-400" />}
          </button>

          <button
            type="button"
            onClick={() => {
              const next = !reducedMotion;
              setReducedMotion(next);
              if (next && isAnimatingRef.current) {
                handleSkipCurrentAnimation();
              }
            }}
            className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold border cursor-pointer ${
              reducedMotion
                ? 'border-emerald-500/60 bg-emerald-950/60 text-emerald-200'
                : 'border-slate-700 bg-slate-900 hover:bg-slate-800 text-slate-300'
            }`}
          >
            {isBn ? 'কম অ্যানিমেশন' : 'Reduced Motion'}
          </button>

          <button
            type="button"
            onClick={toggleFullscreen}
            title={isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
            className="p-2 rounded-lg border border-slate-700 bg-slate-900 hover:bg-slate-800 text-slate-200 cursor-pointer"
          >
            {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
          </button>

          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-semibold text-slate-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
            <span>{isBn ? 'বন্ধ' : 'Close'}</span>
          </button>
        </div>
      </header>

      {/* Main Auditorium Composition: Center Stage + Right Floating Chronological Result List */}
      <main className="flex-1 min-h-0 flex flex-col lg:flex-row gap-5 px-5 lg:px-8 py-5 overflow-y-auto lg:overflow-hidden">
        {/* LEFT / CENTER: Ceremonial Stage with Stylized Child, Glass Jar & Unfolded Result Card */}
        <section className="flex-1 min-w-0 flex flex-col justify-between gap-4">
          {/* Truthful Discreet Digital Integrity Notice */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
            <span className="inline-flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
              <span>
                {isBn
                  ? 'ডিজিটাল লটারির সংরক্ষিত ফলাফল প্রদর্শন করা হচ্ছে।'
                  : 'Displaying the locked digital lottery result in committed order.'}
              </span>
            </span>
            <span className="font-mono text-[11px] text-slate-500">
              {run.runNo} &middot; SHA-256: {run.resultHash.slice(0, 14)}
            </span>
          </div>

          {/* Interactive 2.5D Ceremony Stage */}
          <div className="relative flex-1 min-h-[340px] lg:min-h-0 rounded-2xl border border-slate-800/90 bg-slate-900/55 flex flex-col items-center justify-center p-4 sm:p-6 overflow-hidden">
            {/* Subtle Auditorium Spotlight Cone */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 top-0 h-56 opacity-40"
              style={{
                background:
                  'radial-gradient(ellipse 46% 80% at 50% 0%, rgba(251, 191, 36, 0.22), transparent 75%)',
              }}
            />

            {/* Completion View OR Live Stage */}
            {isComplete ? (
              <div className="relative z-10 text-center max-w-lg space-y-5 py-6">
                <div className="inline-flex items-center justify-center w-14 h-14 rounded-2xl bg-emerald-500/15 border border-emerald-400/40 text-emerald-300 mx-auto">
                  <CheckCircle2 className="w-8 h-8" />
                </div>
                <div className="space-y-1.5">
                  <h2 className="text-2xl sm:text-3xl font-bold text-white">
                    {isBn ? 'লটারি প্রদর্শন সম্পন্ন হয়েছে' : 'Lottery Ceremony Complete'}
                  </h2>
                  <p className="text-sm text-slate-300">
                    {isBn
                      ? `মোট নির্বাচিত: ${toBengaliNumber(selectedEntries.length)} জন · অপেক্ষমাণ তালিকা: ${toBengaliNumber(waitlistedEntries.length)} জন`
                      : `Total Selected: ${selectedEntries.length} · Waiting List: ${waitlistedEntries.length}`}
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
                  {onOpenResults && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenResults();
                      }}
                      className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-bold cursor-pointer shadow-lg"
                    >
                      <span>{isBn ? 'ফলাফল ও ভর্তি তালিকায় যান' : 'Open Results & Admission List'}</span>
                      <ArrowRight className="w-4 h-4" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setAutoMode(false);
                      setRevealedCount(0);
                      setPendingEntry(null);
                      setPhase('ready');
                    }}
                    className="inline-flex items-center gap-1.5 px-4 py-3 rounded-xl border border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold cursor-pointer"
                  >
                    <RotateCcw className="w-4 h-4" />
                    <span>{isBn ? 'শুরু থেকে পুনরায় দেখুন' : 'Replay from Start'}</span>
                  </button>
                </div>
              </div>
            ) : (
              <div className="relative z-10 w-full max-w-2xl flex flex-col items-center gap-4">
                {/* Unfolded Ceremonial Winner Card (appears cleanly over stage during unfolding/revealed or shows latest) */}
                <div className="w-full min-h-[136px] flex items-center justify-center relative">
                  {/* Tasteful Celebratory Light Particles (ONLY during revealed phase & not reduced motion) */}
                  {phase === 'revealed' && !reducedMotion && (
                    <svg
                      aria-hidden="true"
                      viewBox="0 0 360 140"
                      className="pointer-events-none absolute inset-0 w-full h-full bdlk-burst"
                    >
                      {[
                        { cx: 56, cy: 36, r: 4, c: '#fbbf24' },
                        { cx: 92, cy: 20, r: 3, c: '#34d399' },
                        { cx: 145, cy: 14, r: 3.5, c: '#fde68a' },
                        { cx: 215, cy: 16, r: 3.5, c: '#60a5fa' },
                        { cx: 268, cy: 22, r: 3, c: '#34d399' },
                        { cx: 306, cy: 38, r: 4, c: '#fbbf24' },
                        { cx: 42, cy: 96, r: 3, c: '#fde68a' },
                        { cx: 318, cy: 96, r: 3, c: '#34d399' },
                      ].map((p, i) => (
                        <circle key={i} cx={p.cx} cy={p.cy} r={p.r} fill={p.c} />
                      ))}
                    </svg>
                  )}

                  {activeDisplayEntry && (phase === 'unfolding' || phase === 'revealed' || revealedCount > 0) ? (
                    <div
                      key={`${activeDisplayEntry.applicationId}-${phase === 'unfolding' ? 'u' : 'r'}`}
                      className={`w-full max-w-xl rounded-2xl border px-6 py-5 text-center shadow-2xl transition-all duration-300 ${
                        phase === 'unfolding' || phase === 'revealed'
                          ? 'bdlk-unfold-card bg-gradient-to-b from-amber-50 to-white border-amber-300 text-slate-950'
                          : 'bg-slate-900/90 border-slate-700/80 text-white'
                      }`}
                    >
                      <div className="flex items-center justify-center gap-2 text-xs font-bold tracking-wide">
                        <Sparkles
                          className={`w-3.5 h-3.5 ${
                            phase === 'unfolding' || phase === 'revealed' ? 'text-amber-600' : 'text-emerald-400'
                          }`}
                        />
                        <span
                          className={
                            phase === 'unfolding' || phase === 'revealed' ? 'text-amber-800' : 'text-emerald-300'
                          }
                        >
                          {isBn
                            ? `নির্বাচিত ক্রম #${toBengaliNumber(activeDisplayEntry.drawOrder || activeDisplayEntry.rank)}`
                            : `Selected #${activeDisplayEntry.drawOrder || activeDisplayEntry.rank}`}
                        </span>
                        <span className="opacity-40">&middot;</span>
                        <span
                          className={
                            phase === 'unfolding' || phase === 'revealed' ? 'text-slate-600' : 'text-slate-400'
                          }
                        >
                          {activeDisplayEntry.quotaCode}
                        </span>
                      </div>

                      <div
                        className={`mt-2 text-3xl sm:text-5xl font-extrabold font-mono tracking-wider tabular-nums ${
                          phase === 'unfolding' || phase === 'revealed' ? 'text-slate-950' : 'text-white'
                        }`}
                      >
                        {activeDisplayEntry.applicationNo}
                      </div>

                      <div
                        className={`mt-1.5 text-xl sm:text-2xl font-bold leading-snug break-words ${
                          phase === 'unfolding' || phase === 'revealed' ? 'text-emerald-900' : 'text-slate-100'
                        }`}
                      >
                        {formatProjectedDisplayName(activeDisplayEntry.publicDisplayName, maskNames)}
                      </div>
                    </div>
                  ) : (
                    <div className="text-center space-y-1.5 px-4">
                      <p className="text-base sm:text-lg font-semibold text-slate-200">
                        {isBn
                          ? 'লটারি প্রদর্শনের জন্য প্রস্তুত'
                          : 'Ready to Begin Lottery Presentation'}
                      </p>
                      <p className="text-xs sm:text-sm text-slate-400">
                        {isBn
                          ? 'নিচের “পরবর্তী নাম তুলুন” অথবা “স্বয়ংক্রিয়” বাটনে ক্লিক করে প্রথম নির্বাচিত আবেদনকারীর নাম প্রদর্শন করুন।'
                          : 'Click "Draw Next Name" or enable Auto Mode below to reveal the committed winners one by one.'}
                      </p>
                    </div>
                  )}
                </div>

                {/* Original 2.5D Articulated SVG Ceremony Stage: Stylized Schoolchild + Table + Transparent Glass Jar */}
                <svg
                  viewBox="0 0 640 270"
                  className="w-full max-w-[600px] h-auto drop-shadow-2xl"
                  role="img"
                  aria-label={
                    isBn
                      ? 'লটারি মঞ্চ: টেবিলের ওপর স্বচ্ছ কাঁচের জারে ভাঁজ করা কাগজ ও পাশে দাঁড়ানো শিক্ষার্থী'
                      : 'Ceremony table with transparent glass lottery jar and stylized schoolchild'
                  }
                >
                  <defs>
                    <linearGradient id="stageFloor" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#1e293b" stopOpacity="0.65" />
                      <stop offset="100%" stopColor="#0f172a" stopOpacity="0.1" />
                    </linearGradient>
                    <linearGradient id="tableTop" x1="0" y1="0" x2="1" y2="0">
                      <stop offset="0%" stopColor="#334155" />
                      <stop offset="50%" stopColor="#475569" />
                      <stop offset="100%" stopColor="#1e293b" />
                    </linearGradient>
                    <linearGradient id="tableCloth" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#0f4c3a" />
                      <stop offset="100%" stopColor="#062c22" />
                    </linearGradient>
                    <linearGradient id="glassBody" x1="0" y1="0" x2="1" y2="0">
                      <stop offset="0%" stopColor="#e0f2fe" stopOpacity="0.32" />
                      <stop offset="22%" stopColor="#ffffff" stopOpacity="0.45" />
                      <stop offset="55%" stopColor="#bae6fd" stopOpacity="0.12" />
                      <stop offset="88%" stopColor="#ffffff" stopOpacity="0.30" />
                      <stop offset="100%" stopColor="#7dd3fc" stopOpacity="0.22" />
                    </linearGradient>
                    <linearGradient id="uniformShirt" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#f8fafc" />
                      <stop offset="100%" stopColor="#cbd5e1" />
                    </linearGradient>
                    <radialGradient id="jarGlow" cx="50%" cy="60%" r="55%">
                      <stop offset="0%" stopColor="#fde68a" stopOpacity="0.22" />
                      <stop offset="100%" stopColor="#fde68a" stopOpacity="0" />
                    </radialGradient>
                  </defs>

                  {/* Stage Floor Ellipse Shadow */}
                  <ellipse cx="320" cy="246" rx="250" ry="18" fill="url(#stageFloor)" />

                  {/* === STYLIZED BANGLADESHI SCHOOLCHILD CHARACTER (STANDING BESIDE TABLE) === */}
                  <g transform="translate(115, 42)">
                    {/* Soft Floor Shadow */}
                    <ellipse cx="62" cy="202" rx="44" ry="9" fill="#020617" opacity="0.55" />

                    {/* Legs / Trousers */}
                    <rect x="44" y="148" width="14" height="50" rx="6" fill="#1e293b" />
                    <rect x="66" y="148" width="14" height="50" rx="6" fill="#1e293b" />
                    {/* Shoes */}
                    <ellipse cx="51" cy="200" rx="11" ry="5" fill="#0f172a" />
                    <ellipse cx="73" cy="200" rx="11" ry="5" fill="#0f172a" />

                    {/* Torso — Crisp White School Uniform + Emerald Tie */}
                    <path d="M36 86 Q62 78 88 86 L92 152 L32 152 Z" fill="url(#uniformShirt)" />
                    {/* Collar & Emerald Tie */}
                    <polygon points="52,84 62,96 72,84" fill="#e2e8f0" />
                    <polygon points="62,92 57,104 62,134 67,104" fill="#059669" />
                    {/* Left Arm (resting naturally) */}
                    <path d="M38 92 Q24 118 30 144" stroke="#e2e8f0" strokeWidth="14" strokeLinecap="round" fill="none" />
                    <circle cx="30" cy="146" r="7" fill="#d6a17c" />

                    {/* Head & Hair (Warm, Friendly, Dignified) */}
                    <rect x="55" y="68" width="14" height="16" rx="6" fill="#c98f68" />
                    <circle cx="62" cy="48" r="24" fill="#d6a17c" />
                    {/* Hair */}
                    <path d="M38 44 C38 24, 52 18, 66 20 C80 22, 87 30, 86 45 C80 35, 68 32, 54 34 C46 35, 42 39, 38 44 Z" fill="#1e293b" />
                    {/* Eyes & Gentle Smile */}
                    <circle cx="55" cy="48" r="2.3" fill="#0f172a" />
                    <circle cx="71" cy="48" r="2.3" fill="#0f172a" />
                    <path d="M56 58 Q63 63 70 58" stroke="#7c2d12" strokeWidth="2" strokeLinecap="round" fill="none" />

                    {/* Articulated Right Arm Reaching Toward Glass Jar */}
                    <g
                      style={{
                        transformOrigin: '84px 92px',
                        transform: armTransform,
                        transition: reducedMotion ? 'none' : 'transform 0.42s cubic-bezier(0.22, 1, 0.36, 1)',
                      }}
                    >
                      <path d="M84 92 Q122 102 152 106" stroke="#f1f5f9" strokeWidth="14" strokeLinecap="round" fill="none" />
                      <circle cx="155" cy="106" r="8" fill="#d6a17c" />
                      {/* Folded Paper Slip Held in Hand During Picking */}
                      {phase === 'picking' && (
                        <g transform="translate(154, 88) rotate(-12)">
                          <rect x="-12" y="-7" width="24" height="14" rx="2" fill="#fef3c7" stroke="#d97706" strokeWidth="1.5" />
                          <line x1="-12" y1="0" x2="12" y2="0" stroke="#f59e0b" strokeWidth="1" />
                        </g>
                      )}
                    </g>
                  </g>

                  {/* === CENTRAL CEREMONY TABLE === */}
                  <g transform="translate(225, 174)">
                    {/* Table Cloth Front Drape */}
                    <path d="M16 14 L244 14 L238 72 L22 72 Z" fill="url(#tableCloth)" />
                    {/* Gold Ceremonial Trim */}
                    <line x1="20" y1="24" x2="240" y2="24" stroke="#f59e0b" strokeWidth="2" opacity="0.8" />
                    {/* Table Surface */}
                    <rect x="4" y="0" width="252" height="16" rx="6" fill="url(#tableTop)" />
                    <line x1="12" y1="3" x2="248" y2="3" stroke="#94a3b8" strokeWidth="1.2" opacity="0.5" />
                  </g>

                  {/* === TRANSPARENT GLASS LOTTERY JAR WITH FOLDED PAPER SLIPS === */}
                  <g transform="translate(285, 42)">
                    {/* Ambient Glow Inside Jar */}
                    <ellipse cx="70" cy="100" rx="58" ry="44" fill="url(#jarGlow)" />

                    {/* Back Glass Wall */}
                    <path
                      d="M28 24 C10 42, 6 92, 18 122 C24 134, 116 134, 122 122 C134 92, 130 42, 112 24 Z"
                      fill="#0f172a"
                      fillOpacity="0.45"
                    />

                    {/* Folded Paper Slips Inside Jar */}
                    <g>
                      {visibleJarSlips.map((slip, idx) => (
                        <g
                          key={idx}
                          className={phase === 'stirring' && !reducedMotion ? 'bdlk-stir-slip' : undefined}
                          style={{
                            transformOrigin: `${slip.x}px ${slip.y}px`,
                            animationDelay: `${(idx % 5) * 60}ms`,
                          }}
                        >
                          <rect
                            x={slip.x - 11}
                            y={slip.y - 6}
                            width="22"
                            height="11"
                            rx="2"
                            fill={slip.tone}
                            stroke="#cbd5e1"
                            strokeWidth="0.9"
                            transform={`rotate(${slip.rot} ${slip.x} ${slip.y})`}
                          />
                        </g>
                      ))}
                    </g>

                    {/* Front Curved Transparent Glass Body + Specular Highlights */}
                    <path
                      d="M28 24 C10 42, 6 92, 18 122 C24 134, 116 134, 122 122 C134 92, 130 42, 112 24 Z"
                      fill="url(#glassBody)"
                      stroke="#bae6fd"
                      strokeOpacity="0.55"
                      strokeWidth="2"
                    />
                    {/* Left Specular Glass Streak */}
                    <path
                      d="M32 36 C20 58, 19 88, 28 114"
                      stroke="#ffffff"
                      strokeOpacity="0.55"
                      strokeWidth="4"
                      strokeLinecap="round"
                      fill="none"
                    />
                    {/* Right Subtle Rim Reflection */}
                    <path
                      d="M110 40 C118 62, 118 88, 111 112"
                      stroke="#e0f2fe"
                      strokeOpacity="0.35"
                      strokeWidth="2.5"
                      strokeLinecap="round"
                      fill="none"
                    />
                    {/* Glass Jar Mouth Rim */}
                    <ellipse
                      cx="70"
                      cy="24"
                      rx="42"
                      ry="9"
                      fill="#0f172a"
                      fillOpacity="0.4"
                      stroke="#e0f2fe"
                      strokeOpacity="0.7"
                      strokeWidth="2"
                    />
                    {/* Jar Base Reflection on Table */}
                    <ellipse cx="70" cy="133" rx="48" ry="6" fill="#020617" opacity="0.45" />
                  </g>
                </svg>

                {/* Live Phase Status Text */}
                <div className="text-xs font-medium text-slate-400 h-4">
                  {phase === 'reaching' && (isBn ? 'জার থেকে একটি কাগজ তোলা হচ্ছে...' : 'Reaching into the glass jar...')}
                  {phase === 'stirring' && (isBn ? 'কাগজগুলো নেড়ে একটি চিরকুট বাছাই হচ্ছে...' : 'Picking one folded slip...')}
                  {phase === 'picking' && (isBn ? 'একটি চিরকুট তোলা হয়েছে...' : 'Slip picked from jar...')}
                  {phase === 'unfolding' && (isBn ? 'চিরকুট খোলা হচ্ছে...' : 'Unfolding paper slip...')}
                  {phase === 'revealed' && (isBn ? 'নির্বাচিত আবেদনকারীর নাম প্রকাশিত হয়েছে!' : 'Selected applicant revealed!')}
                </div>
              </div>
            )}
          </div>

          {/* Bottom Control Bar — Manual, Auto, Pace, Skip & Progress */}
          <div className="rounded-xl border border-slate-800 bg-slate-950/80 px-4 py-3 flex flex-wrap items-center justify-between gap-3 shrink-0">
            <div className="flex flex-wrap items-center gap-2">
              {!isComplete && (
                <>
                  {/* Primary Manual Action */}
                  <button
                    type="button"
                    disabled={phase !== 'ready' || autoMode}
                    onClick={revealNextOne}
                    className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-sm font-bold cursor-pointer transition-colors"
                  >
                    <SkipForward className="w-4 h-4" />
                    <span>{isBn ? 'পরবর্তী নাম তুলুন' : 'Draw Next Name'}</span>
                  </button>

                  {/* Auto Mode Toggle */}
                  <button
                    type="button"
                    onClick={() => setAutoMode((a) => !a)}
                    className={`inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl border text-xs font-semibold cursor-pointer ${
                      autoMode
                        ? 'bg-amber-500/20 border-amber-400/60 text-amber-200'
                        : 'bg-slate-900 border-slate-700 hover:bg-slate-800 text-slate-200'
                    }`}
                  >
                    {autoMode ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                    <span>{autoMode ? (isBn ? 'স্বয়ংক্রিয় বিরতি' : 'Pause Auto') : isBn ? 'স্বয়ংক্রিয় চালু' : 'Auto Mode'}</span>
                  </button>

                  {/* Pace Selector */}
                  <div className="inline-flex items-center rounded-lg border border-slate-700 bg-slate-900 p-0.5 text-xs">
                    {(
                      [
                        { id: 'slow' as const, bn: 'ধীর', en: 'Slow' },
                        { id: 'normal' as const, bn: 'স্বাভাবিক', en: 'Normal' },
                        { id: 'fast' as const, bn: 'দ্রুত', en: 'Fast' },
                      ]
                    ).map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => setPace(p.id)}
                        className={`px-2.5 py-1 rounded-md font-semibold cursor-pointer ${
                          pace === p.id ? 'bg-slate-700 text-white' : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {isBn ? p.bn : p.en}
                      </button>
                    ))}
                  </div>

                  {/* Skip Current Animation */}
                  {phase !== 'ready' && (
                    <button
                      type="button"
                      onClick={handleSkipCurrentAnimation}
                      className="inline-flex items-center gap-1 px-3 py-2 rounded-lg border border-slate-700 bg-slate-900 hover:bg-slate-800 text-slate-300 text-xs font-semibold cursor-pointer"
                    >
                      <FastForward className="w-3.5 h-3.5" />
                      <span>{isBn ? 'ধাপ স্কিপ' : 'Skip Step'}</span>
                    </button>
                  )}
                </>
              )}
            </div>

            {/* Compact Progress Indicator */}
            <div className="flex items-center gap-3 text-xs text-slate-400 tabular-nums">
              <div className="w-28 h-2 bg-slate-800 rounded-full overflow-hidden">
                <div
                  className="h-full bg-emerald-500 transition-all duration-300"
                  style={{
                    width: `${selectedEntries.length > 0 ? Math.round((revealedCount / selectedEntries.length) * 100) : 100}%`,
                  }}
                />
              </div>
              <span>
                {isBn
                  ? `${toBengaliNumber(revealedCount)} / ${toBengaliNumber(selectedEntries.length)}`
                  : `${revealedCount} / ${selectedEntries.length}`}
              </span>
            </div>
          </div>
        </section>

        {/* RIGHT: Fixed Floating Chronological Selected List (Oldest Exits Top, Newest Enters Bottom!) */}
        <aside className="w-full lg:w-[380px] xl:w-[420px] shrink-0 rounded-2xl border border-slate-800/90 bg-slate-900/85 backdrop-blur-md flex flex-col overflow-hidden max-h-[380px] lg:max-h-full">
          <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between gap-2 shrink-0">
            <h2 className="text-sm font-bold text-white">
              {isBn ? 'নির্বাচিত আবেদনকারীদের তালিকা' : 'Selected Applicants'}
            </h2>
            <span className="px-2 py-0.5 rounded-md bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs font-bold tabular-nums">
              {isBn ? `${toBengaliNumber(revealedCount)} জন` : `${revealedCount}`}
            </span>
          </div>

          <div className="flex-1 overflow-hidden p-3 flex flex-col justify-end gap-2">
            {hiddenAboveCount > 0 && (
              <div className="text-center text-[11px] text-slate-500 pb-1">
                {isBn
                  ? `পূর্বের ${toBengaliNumber(hiddenAboveCount)} জন নির্বাচিত (সম্পূর্ণ তালিকা ফলাফল ও PDF-এ)`
                  : `${hiddenAboveCount} earlier selected (full list in Results & PDF)`}
              </div>
            )}

            {visibleFloatingEntries.length === 0 ? (
              <div className="my-auto text-center text-xs text-slate-500 py-10">
                {isBn
                  ? 'প্রতিটি চিরকুট খোলার সাথে সাথে নির্বাচিত নাম এখানে ক্রমানুসারে যুক্ত হবে।'
                  : 'Each revealed winner will glide into this list in chronological order.'}
              </div>
            ) : (
              visibleFloatingEntries.map((item, idx) => {
                const isNewest = idx === visibleFloatingEntries.length - 1;
                const isOldestExpiring = idx === 0 && visibleFloatingEntries.length === MAX_VISIBLE_FLOATING_ROWS;
                return (
                  <div
                    key={item.applicationId}
                    className={`bdlk-row-enter flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl border transition-all duration-300 ${
                      isNewest
                        ? 'bg-emerald-950/80 border-emerald-400/70 shadow-md'
                        : isOldestExpiring
                          ? 'bg-slate-800/40 border-slate-800 opacity-65'
                          : 'bg-slate-800/70 border-slate-700/70'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span
                        className={`text-xs font-bold font-mono w-8 shrink-0 tabular-nums ${
                          isNewest ? 'text-amber-300' : 'text-emerald-300'
                        }`}
                      >
                        #{isBn ? toBengaliNumber(item.drawOrder || item.rank) : item.drawOrder || item.rank}
                      </span>
                      <div className="min-w-0">
                        <div className="font-mono font-bold text-sm sm:text-base text-white tracking-wide leading-tight">
                          {item.applicationNo}
                        </div>
                        <div className="text-sm sm:text-base font-semibold text-slate-200 truncate">
                          {formatProjectedDisplayName(item.publicDisplayName, maskNames)}
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </aside>
      </main>
    </div>
  );
};
