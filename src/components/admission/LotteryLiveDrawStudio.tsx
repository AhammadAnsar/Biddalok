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
  UserCheck,
  Upload,
} from 'lucide-react';
import { AdmissionCampaign, AdmissionSelectionEntry, AdmissionSelectionRun, Institution } from '../../types';
import { toBengaliNumber } from '../../utils/bengaliUtils';
import schoolBoyAvatarImg from './lotteryAvatars/school-boy.webp';
import schoolGirlAvatarImg from './lotteryAvatars/school-girl.webp';
import madrasaBoyAvatarImg from './lotteryAvatars/madrasa-boy.webp';
import madrasaGirlAvatarImg from './lotteryAvatars/madrasa-girl.webp';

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
export type LotteryAvatarId = 'school_boy' | 'school_girl' | 'madrasa_boy' | 'madrasa_girl' | 'custom';

interface AvatarOptionMeta {
  id: Exclude<LotteryAvatarId, 'custom'>;
  labelBn: string;
  labelEn: string;
  imageSrc: string;
  skinBase: string;
  skinShadow: string;
  outfitPrimary: string;
  outfitShadow: string;
  outfitAccent: string;
}

const AVATAR_PRESETS: AvatarOptionMeta[] = [
  {
    id: 'school_boy',
    labelBn: 'স্কুল ছাত্র',
    labelEn: 'School Boy',
    imageSrc: schoolBoyAvatarImg,
    skinBase: '#ffcca5',
    skinShadow: '#e0996c',
    outfitPrimary: '#3b82f6',
    outfitShadow: '#1d4ed8',
    outfitAccent: '#f8fafc',
  },
  {
    id: 'school_girl',
    labelBn: 'স্কুল ছাত্রী',
    labelEn: 'School Girl',
    imageSrc: schoolGirlAvatarImg,
    skinBase: '#f7c2a2',
    skinShadow: '#d6906d',
    outfitPrimary: '#e879a0',
    outfitShadow: '#be185d',
    outfitAccent: '#ffffff',
  },
  {
    id: 'madrasa_boy',
    labelBn: 'মাদ্রাসা ছাত্র',
    labelEn: 'Madrasa Boy',
    imageSrc: madrasaBoyAvatarImg,
    skinBase: '#efb491',
    skinShadow: '#c7805b',
    outfitPrimary: '#ece7dc',
    outfitShadow: '#c7b8a3',
    outfitAccent: '#ffffff',
  },
  {
    id: 'madrasa_girl',
    labelBn: 'মাদ্রাসা ছাত্রী',
    labelEn: 'Madrasa Girl',
    imageSrc: madrasaGirlAvatarImg,
    skinBase: '#f7c4aa',
    skinShadow: '#d28b6f',
    outfitPrimary: '#7d5a52',
    outfitShadow: '#543832',
    outfitAccent: '#eb8c8c',
  },
];

const PACE_DURATIONS: Record<
  PaceMode,
  { reach: number; stir: number; pick: number; unfold: number; hold: number }
> = {
  slow: { reach: 620, stir: 880, pick: 620, unfold: 860, hold: 2300 },
  normal: { reach: 460, stir: 640, pick: 460, unfold: 680, hold: 1600 },
  fast: { reach: 280, stir: 360, pick: 280, unfold: 440, hold: 950 },
};

const FLOATING_ROW_SLOT_HEIGHT_PX = 68;
const DEFAULT_VISIBLE_FLOATING_ROWS = 8;
const AVATAR_PREF_SLOT = 'biddalok_lottery_avatar_v2';
const CUSTOM_AVATAR_PREF_SLOT = 'biddalok_lottery_custom_avatar_v2';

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

function playCeremonyChime() {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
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
 * 3D-folded paper slips inside the transparent glass lottery box directly in front of the avatar.
 */
const GLASS_BOX_SLIPS = [
  { x: 242, y: 238, rot: -16, tone: '#fef3c7' },
  { x: 268, y: 243, rot: 14, tone: '#ffffff' },
  { x: 296, y: 239, rot: -9, tone: '#fde68a' },
  { x: 324, y: 244, rot: 19, tone: '#f8fafc' },
  { x: 352, y: 240, rot: -14, tone: '#ffffff' },
  { x: 376, y: 242, rot: 11, tone: '#fef9c3' },
  { x: 252, y: 224, rot: 24, tone: '#ffffff' },
  { x: 282, y: 227, rot: -21, tone: '#fef3c7' },
  { x: 310, y: 225, rot: 8, tone: '#ffffff' },
  { x: 338, y: 228, rot: -17, tone: '#fde68a' },
  { x: 366, y: 224, rot: 15, tone: '#f1f5f9' },
  { x: 246, y: 210, rot: -11, tone: '#fde68a' },
  { x: 274, y: 213, rot: 17, tone: '#ffffff' },
  { x: 302, y: 209, rot: -22, tone: '#fef9c3' },
  { x: 330, y: 212, rot: 12, tone: '#ffffff' },
  { x: 358, y: 209, rot: -8, tone: '#fef3c7' },
  { x: 262, y: 197, rot: 9, tone: '#ffffff' },
  { x: 292, y: 198, rot: -14, tone: '#f8fafc' },
  { x: 320, y: 196, rot: 20, tone: '#fde68a' },
  { x: 348, y: 198, rot: -12, tone: '#ffffff' },
];

/**
 * Premium Live Lottery Studio — Auditorium Ceremony Presentation for an already-committed SelectionRun.
 *
 * CRITICAL INTEGRITY INVARIANT:
 * - Animation ONLY reveals `run.entries` sequentially in committed `drawOrder`.
 * - Switching avatars, animation pace, fullscreen, or reloading NEVER redraws or alters results.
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
  const fileInputRef = useRef<HTMLInputElement>(null);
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

  const [avatarId, setAvatarId] = useState<LotteryAvatarId>(() => {
    if (typeof window === 'undefined') return 'school_boy';
    try {
      const saved = window.localStorage.getItem(AVATAR_PREF_SLOT) as LotteryAvatarId | null;
      if (
        saved &&
        (['school_boy', 'school_girl', 'madrasa_boy', 'madrasa_girl', 'custom'] as string[]).includes(saved)
      ) {
        return saved;
      }
    } catch {
      // ignore
    }
    return 'school_boy';
  });

  const [customAvatarSrc, setCustomAvatarSrc] = useState<string>(() => {
    if (typeof window === 'undefined') return '';
    try {
      return window.localStorage.getItem(CUSTOM_AVATAR_PREF_SLOT) || '';
    } catch {
      return '';
    }
  });

  const [isBlinking, setIsBlinking] = useState(false);
  const [revealedCount, setRevealedCount] = useState<number>(() => readSavedCursor());
  const [pendingEntry, setPendingEntry] = useState<AdmissionSelectionEntry | null>(null);
  const [phase, setPhase] = useState<RevealPhase>('ready');
  const [autoMode, setAutoMode] = useState<boolean>(false);
  const [pace, setPace] = useState<PaceMode>('normal');
  const [reducedMotion, setReducedMotion] = useState<boolean>(prefersReducedMotion);
  const [soundEnabled, setSoundEnabled] = useState<boolean>(false);
  const [maskNames, setMaskNames] = useState<boolean>(false);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);

  const selectAvatar = (nextId: LotteryAvatarId) => {
    setAvatarId(nextId);
    try {
      window.localStorage.setItem(AVATAR_PREF_SLOT, nextId);
    } catch {
      // ignore
    }
  };

  const handleCustomAvatarUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === 'string' ? reader.result : '';
      if (!dataUrl) return;
      setCustomAvatarSrc(dataUrl);
      setAvatarId('custom');
      try {
        window.localStorage.setItem(CUSTOM_AVATAR_PREF_SLOT, dataUrl);
        window.localStorage.setItem(AVATAR_PREF_SLOT, 'custom');
      } catch {
        // ignore quota limits
      }
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  // Lifelike periodic natural eye blink
  useEffect(() => {
    if (!isOpen || reducedMotion) return;
    const interval = window.setInterval(() => {
      setIsBlinking(true);
      window.setTimeout(() => setIsBlinking(false), 150);
    }, 3400);
    return () => window.clearInterval(interval);
  }, [isOpen, reducedMotion]);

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

  useEffect(() => {
    if (!isOpen) return;
    try {
      window.sessionStorage.setItem(storageKey, String(revealedCount));
    } catch {
      // ignore
    }
  }, [isOpen, revealedCount, storageKey]);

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

  useEffect(() => () => clearAllTimers(), [clearAllTimers]);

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

  const floatingListRef = useRef<HTMLDivElement | null>(null);
  const [measuredVisibleRows, setMeasuredVisibleRows] = useState<number>(DEFAULT_VISIBLE_FLOATING_ROWS);

  useEffect(() => {
    if (!isOpen) return;
    const node = floatingListRef.current;
    if (!node) return;
    const updateCapacity = () => {
      const h = node.clientHeight;
      if (h > 80) {
        setMeasuredVisibleRows(Math.max(3, Math.floor((h - 32) / FLOATING_ROW_SLOT_HEIGHT_PX)));
      }
    };
    updateCapacity();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(updateCapacity);
    observer.observe(node);
    return () => observer.disconnect();
  }, [isOpen]);

  if (!isOpen) return null;

  const isComplete = revealedCount >= selectedEntries.length && selectedEntries.length > 0 && phase === 'ready';
  const latestRevealed = revealedCount > 0 ? selectedEntries[revealedCount - 1] : null;
  // IMPORTANT: Name is revealed ONLY when the paper unfolds (`unfolding` / `revealed`) or from already revealed winner!
  const activeDisplayEntry = phase === 'unfolding' || phase === 'revealed' ? pendingEntry : latestRevealed;
  const showPaperUnfoldOverlay = Boolean(pendingEntry && (phase === 'unfolding' || phase === 'revealed'));

  const windowStart = Math.max(0, revealedCount - measuredVisibleRows);
  const visibleFloatingEntries = selectedEntries.slice(windowStart, revealedCount);
  const hiddenAboveCount = windowStart;

  const remainingSlipsRatio =
    selectedEntries.length > 0 ? Math.max(0.25, 1 - revealedCount / Math.max(selectedEntries.length, 1)) : 1;
  const visibleBoxSlips = GLASS_BOX_SLIPS.slice(
    0,
    Math.max(6, Math.round(GLASS_BOX_SLIPS.length * remainingSlipsRatio))
  );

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

  const activePreset =
    AVATAR_PRESETS.find((a) => a.id === avatarId) || AVATAR_PRESETS[0];

  const activeStageAvatarSrc =
    avatarId === 'custom' && customAvatarSrc ? customAvatarSrc : activePreset.imageSrc;

  // Natural 2.5D 3D-Character Body & Expression Kinematics Behind the Front Glass Box
  const avatarBodyTransform =
    phase === 'reaching'
      ? 'translate(0px, 7px) scale(1.032) rotate(2.2deg)'
      : phase === 'stirring'
        ? 'translate(0px, 8px) scale(1.036) rotate(-1.8deg)'
        : phase === 'picking'
          ? 'translate(0px, -2px) scale(1.04) rotate(0.8deg)'
          : phase === 'unfolding'
            ? 'translate(0px, -4px) scale(1.045) rotate(0deg)'
            : phase === 'revealed'
              ? 'translate(0px, -8px) scale(1.055) rotate(0deg)'
              : isBlinking && !reducedMotion
                ? 'translate(0px, 1.5px) scale(1.002) rotate(0deg)'
                : 'translate(0px, 0px) scale(1) rotate(0deg)';

  const isHandActive = phase !== 'ready';

  // Multi-Joint Realistic Right Hand Target Coordinates (relative to stage 620x310)
  // Shoulder anchor: (356, 136). Transparent Glass Box Top Slot Center: (310, 165).
  const rightHandPose =
    phase === 'reaching'
      ? { elbowX: 368, elbowY: 152, handX: 314, handY: 176, insideBox: true }
      : phase === 'stirring'
        ? { elbowX: 366, elbowY: 160, handX: 306, handY: 214, insideBox: true }
        : phase === 'picking'
          ? { elbowX: 360, elbowY: 146, handX: 312, handY: 132, insideBox: false }
          : phase === 'unfolding' || phase === 'revealed'
            ? { elbowX: 356, elbowY: 150, handX: 328, handY: 135, insideBox: false }
            : { elbowX: 368, elbowY: 166, handX: 372, handY: 196, insideBox: false };

  // Left Hand Target Coordinates — Shoulder anchor: (264, 136)
  const leftHandPose =
    phase === 'unfolding' || phase === 'revealed'
      ? { elbowX: 264, elbowY: 150, handX: 292, handY: 135, active: true }
      : phase === 'picking'
        ? { elbowX: 256, elbowY: 160, handX: 280, handY: 154, active: true }
        : { elbowX: 252, elbowY: 168, handX: 248, handY: 196, active: false };

  const renderRightArmAndHand = () => {
    if (!isHandActive) return null;
    return (
      <g className={phase === 'stirring' && !reducedMotion ? 'bdlk-hand-stir' : undefined}>
        {/* 3D Cylindrical Shaded Forearm Sleeve Matching Avatar's 3D Attire */}
        <path
          d={`M 356 136 Q ${rightHandPose.elbowX} ${rightHandPose.elbowY} ${rightHandPose.handX} ${rightHandPose.handY}`}
          stroke="url(#sleeveGrad3D)"
          strokeWidth="21"
          strokeLinecap="round"
          fill="none"
          style={{ transition: reducedMotion ? 'none' : 'all 0.42s cubic-bezier(0.22, 1, 0.36, 1)' }}
        />
        {/* 3D Sleeve Rim Highlight */}
        <path
          d={`M 356 136 Q ${rightHandPose.elbowX} ${rightHandPose.elbowY} ${rightHandPose.handX} ${rightHandPose.handY}`}
          stroke="#ffffff"
          strokeOpacity="0.22"
          strokeWidth="7"
          strokeLinecap="round"
          fill="none"
          style={{ transition: reducedMotion ? 'none' : 'all 0.42s cubic-bezier(0.22, 1, 0.36, 1)' }}
        />
        {/* Sleeve Cuff */}
        <circle
          cx={rightHandPose.handX}
          cy={rightHandPose.handY - 3}
          r="9.5"
          fill={activePreset.outfitAccent}
          opacity="0.88"
        />
        {/* 3D Sculpted Realistic Hand + Thumb & Pinching Fingers */}
        <g
          transform={`translate(${rightHandPose.handX}, ${rightHandPose.handY})`}
          style={{ transition: reducedMotion ? 'none' : 'transform 0.42s cubic-bezier(0.22, 1, 0.36, 1)' }}
        >
          <ellipse
            cx="0"
            cy="2.5"
            rx="9.5"
            ry="8.5"
            fill="url(#skinGrad3D)"
            stroke={activePreset.skinShadow}
            strokeWidth="1"
          />
          {/* Sculpted 3D Thumb & 4 Articulated Fingers */}
          <ellipse
            cx="-7.5"
            cy="3.5"
            rx="3.6"
            ry="2.5"
            transform="rotate(-24 -7.5 3.5)"
            fill="url(#skinGrad3D)"
            stroke={activePreset.skinShadow}
            strokeWidth="0.8"
          />
          <rect x="-5.5" y="6.5" width="3.2" height="7.5" rx="1.6" fill="url(#skinGrad3D)" stroke={activePreset.skinShadow} strokeWidth="0.7" />
          <rect x="-1.6" y="7" width="3.3" height="8.2" rx="1.6" fill="url(#skinGrad3D)" stroke={activePreset.skinShadow} strokeWidth="0.7" />
          <rect x="2.3" y="6.5" width="3.2" height="7.5" rx="1.6" fill="url(#skinGrad3D)" stroke={activePreset.skinShadow} strokeWidth="0.7" />
          <rect x="5.8" y="5.5" width="2.8" height="6.2" rx="1.4" fill="url(#skinGrad3D)" stroke={activePreset.skinShadow} strokeWidth="0.7" />

          {/* Folded Creased Paper Slip Pinched Between Fingers While Lifting Out of Glass Box */}
          {phase === 'picking' && (
            <g transform="translate(-16, -8) rotate(-10)">
              <rect x="0" y="0" width="32" height="18" rx="2.2" fill="#fef3c7" stroke="#d97706" strokeWidth="1.5" />
              <line x1="0" y1="9" x2="32" y2="9" stroke="#f59e0b" strokeWidth="1" strokeDasharray="3 2" />
              <line x1="16" y1="0" x2="16" y2="18" stroke="#fbbf24" strokeWidth="0.9" />
            </g>
          )}
        </g>
      </g>
    );
  };

  return (
    <div
      ref={containerRef}
      role="dialog"
      aria-modal="true"
      aria-label={isBn ? 'লাইভ লটারি ড্র স্টুডিও' : 'Live Lottery Draw Studio'}
      className="fixed inset-0 z-[100] bg-[#09111f] text-slate-50 flex flex-col overflow-hidden select-none"
      style={{
        backgroundImage:
          'radial-gradient(ellipse 68% 54% at 42% 26%, rgba(30, 64, 175, 0.24), transparent 72%), radial-gradient(ellipse 52% 42% at 45% 92%, rgba(16, 185, 129, 0.12), transparent 72%)',
      }}
    >
      <style>{`
        @keyframes bdlkAvatarBreathe {
          0%, 100% { transform: translateY(0px) scale(1); }
          50% { transform: translateY(-2.5px) scale(1.008); }
        }
        @keyframes bdlkAvatarStirSway {
          0%, 100% { transform: translate(0px, 7px) scale(1.035) rotate(-2deg); }
          50% { transform: translate(0px, 8px) scale(1.038) rotate(2.2deg); }
        }
        @keyframes bdlkStirSlip {
          0%, 100% { transform: translate(0px, 0px) rotate(0deg); }
          25% { transform: translate(7px, -8px) rotate(16deg); }
          50% { transform: translate(-8px, -4px) rotate(-18deg); }
          75% { transform: translate(5px, 5px) rotate(11deg); }
        }
        @keyframes bdlkHandStir {
          0%, 100% { transform: translateX(0px) translateY(0px); }
          25% { transform: translateX(-16px) translateY(5px); }
          50% { transform: translateX(16px) translateY(-3px); }
          75% { transform: translateX(-9px) translateY(3px); }
        }
        @keyframes bdlkPaperRealUnfold {
          0% {
            opacity: 0.35;
            transform: perspective(1100px) translateY(68px) scale(0.26) rotateX(78deg) rotateZ(-6deg);
          }
          45% {
            opacity: 1;
            transform: perspective(1100px) translateY(18px) scale(0.68) rotateX(34deg) rotateZ(-1deg);
          }
          100% {
            opacity: 1;
            transform: perspective(1100px) translateY(0px) scale(1) rotateX(0deg) rotateZ(0deg);
          }
        }
        @keyframes bdlkTopFlapOpen {
          0% {
            opacity: 0.95;
            transform: perspective(900px) rotateX(-165deg);
          }
          65% {
            opacity: 0.45;
            transform: perspective(900px) rotateX(-35deg);
          }
          100% {
            opacity: 0;
            transform: perspective(900px) rotateX(0deg);
          }
        }
        @keyframes bdlkTextAppearAfterUnfold {
          0%, 36% { opacity: 0; transform: scale(0.92); }
          100% { opacity: 1; transform: scale(1); }
        }
        @keyframes bdlkBurst {
          0% { opacity: 0; transform: scale(0.45); }
          35% { opacity: 0.95; }
          100% { opacity: 0; transform: scale(1.42); }
        }
        @keyframes bdlkRowEnter {
          0% { opacity: 0; transform: translateY(16px); }
          100% { opacity: 1; transform: translateY(0); }
        }
        .bdlk-avatar-idle { animation: bdlkAvatarBreathe 3.4s ease-in-out infinite; }
        .bdlk-avatar-stirring { animation: bdlkAvatarStirSway 0.62s ease-in-out infinite; }
        .bdlk-stir-slip { animation: bdlkStirSlip 0.44s ease-in-out infinite; }
        .bdlk-hand-stir { animation: bdlkHandStir 0.54s ease-in-out infinite; }
        .bdlk-paper-sheet-unfold {
          animation: bdlkPaperRealUnfold 0.66s cubic-bezier(0.22, 1, 0.36, 1) forwards;
          transform-origin: center bottom;
        }
        .bdlk-paper-top-flap {
          animation: bdlkTopFlapOpen 0.56s cubic-bezier(0.22, 1, 0.36, 1) forwards;
          transform-origin: top center;
        }
        .bdlk-paper-text-reveal {
          animation: bdlkTextAppearAfterUnfold 0.66s cubic-bezier(0.22, 1, 0.36, 1) forwards;
        }
        .bdlk-burst { animation: bdlkBurst 1.05s cubic-bezier(0.16, 1, 0.3, 1) forwards; }
        .bdlk-row-enter { animation: bdlkRowEnter 0.4s cubic-bezier(0.22, 1, 0.36, 1) forwards; }
      `}</style>

      {/* Auditorium Header — Institution Identity + 4-Avatar Switcher + Studio Controls */}
      <header className="px-5 lg:px-8 py-3 border-b border-slate-800/90 bg-slate-950/85 backdrop-blur-sm flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3.5 min-w-0">
          {institution?.logoUrl && (
            <img
              src={institution.logoUrl}
              alt={instName}
              className="w-11 h-11 object-contain rounded-xl bg-white p-1 shadow-sm shrink-0"
            />
          )}
          <div className="min-w-0">
            <h1 className="text-lg sm:text-xl font-bold tracking-tight text-white truncate">
              {instName}
            </h1>
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-300">
              <span>{isBn ? campaign.classLabelBn || campaign.classLabel : campaign.classLabel}</span>
              <span className="text-slate-600">&middot;</span>
              <span>
                {isBn
                  ? `শিক্ষাবর্ষ ${toBengaliNumber(campaign.admissionYearLabel)}`
                  : `Year ${campaign.admissionYearLabel}`}
              </span>
              <span className="text-slate-600">&middot;</span>
              <span className="text-emerald-300 font-semibold tabular-nums">
                {isBn
                  ? `নির্বাচিত: ${toBengaliNumber(revealedCount)} / ${toBengaliNumber(selectedEntries.length)} (আসন: ${toBengaliNumber(totalSeats)})`
                  : `Selected: ${revealedCount} / ${selectedEntries.length} (Seats: ${totalSeats})`}
              </span>
            </div>
          </div>
        </div>

        {/* 4-Avatar Switcher with Real 3D Thumbnails + Custom Avatar Upload + Studio Controls */}
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div
            role="group"
            aria-label={isBn ? 'এভাটার নির্বাচন' : 'Select Avatar'}
            className="inline-flex items-center gap-1 rounded-xl border border-slate-700/90 bg-slate-900/90 p-1 text-xs"
          >
            <span className="px-2 text-[11px] font-semibold text-slate-400 hidden xl:inline-flex items-center gap-1">
              <UserCheck className="w-3.5 h-3.5 text-emerald-400" />
              <span>{isBn ? 'এভাটার:' : 'Avatar:'}</span>
            </span>
            {AVATAR_PRESETS.map((av) => (
              <button
                key={av.id}
                type="button"
                onClick={() => selectAvatar(av.id)}
                className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-lg font-semibold transition-all cursor-pointer ${
                  avatarId === av.id
                    ? 'bg-emerald-600 text-white shadow-sm ring-1 ring-emerald-400/60'
                    : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                }`}
              >
                <img
                  src={av.imageSrc}
                  alt={isBn ? av.labelBn : av.labelEn}
                  className="w-5 h-5 rounded-full object-cover object-top bg-slate-800 ring-1 ring-white/25 shrink-0"
                />
                <span>{isBn ? av.labelBn : av.labelEn}</span>
              </button>
            ))}
            {customAvatarSrc && (
              <button
                type="button"
                onClick={() => selectAvatar('custom')}
                className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-lg font-semibold transition-colors cursor-pointer ${
                  avatarId === 'custom'
                    ? 'bg-emerald-600 text-white shadow-xs'
                    : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                }`}
              >
                <img
                  src={customAvatarSrc}
                  alt="Custom Avatar"
                  className="w-5 h-5 rounded-full object-cover object-top bg-slate-800 ring-1 ring-white/25 shrink-0"
                />
                <span>{isBn ? 'কাস্টম' : 'Custom'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              title={isBn ? 'নিজস্ব এভাটার ছবি যুক্ত করুন' : 'Upload custom avatar image'}
              className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-800 hover:text-white cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              onChange={handleCustomAvatarUpload}
              className="hidden"
            />
          </div>

          <button
            type="button"
            onClick={() => setMaskNames((m) => !m)}
            title={isBn ? 'প্রজেক্টর নাম গোপনীয়তা' : 'Toggle public name masking'}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold border border-slate-700 bg-slate-900 hover:bg-slate-800 text-slate-200 cursor-pointer"
          >
            {maskNames ? <EyeOff className="w-3.5 h-3.5 text-amber-300" /> : <Eye className="w-3.5 h-3.5" />}
            <span className="hidden sm:inline">
              {maskNames ? (isBn ? 'আংশিক নাম' : 'Masked') : isBn ? 'পূর্ণ নাম' : 'Full Name'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setSoundEnabled((s) => !s)}
            title={isBn ? 'শব্দ চালু/বন্ধ' : 'Toggle ceremony chime'}
            className="p-2 rounded-lg border border-slate-700 bg-slate-900 hover:bg-slate-800 text-slate-200 cursor-pointer"
          >
            {soundEnabled ? (
              <Volume2 className="w-4 h-4 text-emerald-400" />
            ) : (
              <VolumeX className="w-4 h-4 text-slate-400" />
            )}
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

      {/* Main Auditorium Composition */}
      <main className="flex-1 min-h-0 flex flex-col lg:flex-row gap-5 px-5 lg:px-8 py-4 overflow-y-auto lg:overflow-hidden">
        {/* LEFT / CENTER: Realistic 3D Avatar Behind Front Transparent Glass Box + Unfolding Paper */}
        <section className="flex-1 min-w-0 flex flex-col justify-between gap-3">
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

          <div className="relative flex-1 min-h-[380px] lg:min-h-0 rounded-2xl border border-slate-800/90 bg-slate-900/55 flex flex-col items-center justify-center p-4 sm:p-5 overflow-hidden">
            {/* Warm Stage Spotlight */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 top-0 h-64 opacity-50"
              style={{
                background:
                  'radial-gradient(ellipse 48% 82% at 50% 0%, rgba(251, 191, 36, 0.24), transparent 76%)',
              }}
            />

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
              <div className="relative z-10 w-full max-w-2xl flex flex-col items-center justify-between gap-1.5">
                {/* TOP UNFOLDED PAPER DISPLAY ZONE — True Paper Crease Fold-to-Unfold Animation */}
                <div className="w-full min-h-[138px] flex items-center justify-center relative">
                  {phase === 'revealed' && !reducedMotion && (
                    <svg
                      aria-hidden="true"
                      viewBox="0 0 360 140"
                      className="pointer-events-none absolute inset-0 w-full h-full bdlk-burst"
                    >
                      {[
                        { cx: 52, cy: 36, r: 4, c: '#fbbf24' },
                        { cx: 92, cy: 18, r: 3, c: '#34d399' },
                        { cx: 148, cy: 12, r: 3.5, c: '#fde68a' },
                        { cx: 214, cy: 14, r: 3.5, c: '#60a5fa' },
                        { cx: 270, cy: 20, r: 3, c: '#34d399' },
                        { cx: 308, cy: 36, r: 4, c: '#fbbf24' },
                        { cx: 40, cy: 98, r: 3, c: '#fde68a' },
                        { cx: 320, cy: 98, r: 3, c: '#34d399' },
                      ].map((p, i) => (
                        <circle key={i} cx={p.cx} cy={p.cy} r={p.r} fill={p.c} />
                      ))}
                    </svg>
                  )}

                  {activeDisplayEntry &&
                  (showPaperUnfoldOverlay || (phase === 'ready' && revealedCount > 0)) ? (
                    <div
                      key={`${activeDisplayEntry.applicationId}-${showPaperUnfoldOverlay ? 'unfold' : 'idle'}`}
                      className={`relative w-full max-w-xl rounded-xl border px-6 py-3.5 text-center shadow-2xl overflow-hidden ${
                        showPaperUnfoldOverlay
                          ? 'bdlk-paper-sheet-unfold bg-gradient-to-b from-[#fffbeb] via-[#ffffff] to-[#fef9c3] border-amber-300 text-slate-950'
                          : 'bg-slate-900/90 border-slate-700/80 text-white'
                      }`}
                    >
                      {/* Realistic Paper Fold Crease Lines (Vertical & Horizontal Fold Marks) */}
                      {showPaperUnfoldOverlay && (
                        <>
                          <div
                            aria-hidden="true"
                            className="pointer-events-none absolute inset-y-0 left-1/2 w-px bg-amber-900/10"
                          />
                          <div
                            aria-hidden="true"
                            className="pointer-events-none absolute inset-x-0 top-1/2 h-px bg-amber-900/12"
                          />
                          {!reducedMotion && (
                            <div
                              aria-hidden="true"
                              className="bdlk-paper-top-flap pointer-events-none absolute inset-x-0 top-0 h-1/2 bg-gradient-to-b from-amber-200/85 to-amber-100/40 border-b border-amber-300/60"
                            />
                          )}
                        </>
                      )}

                      <div className={showPaperUnfoldOverlay && !reducedMotion ? 'bdlk-paper-text-reveal' : undefined}>
                        <div className="flex items-center justify-center gap-2 text-xs font-bold tracking-wide">
                          <Sparkles
                            className={`w-3.5 h-3.5 ${
                              showPaperUnfoldOverlay ? 'text-amber-600' : 'text-emerald-400'
                            }`}
                          />
                          <span className={showPaperUnfoldOverlay ? 'text-amber-800' : 'text-emerald-300'}>
                            {isBn
                              ? `নির্বাচিত ক্রম #${toBengaliNumber(activeDisplayEntry.drawOrder || activeDisplayEntry.rank)}`
                              : `Selected #${activeDisplayEntry.drawOrder || activeDisplayEntry.rank}`}
                          </span>
                        </div>

                        {/* Large Prominent Selected Student Name & Form/ID Number */}
                        <div
                          className={`mt-1 text-2xl sm:text-4xl font-extrabold leading-snug break-words ${
                            showPaperUnfoldOverlay ? 'text-emerald-950' : 'text-white'
                          }`}
                        >
                          {formatProjectedDisplayName(activeDisplayEntry.publicDisplayName, maskNames)}
                        </div>

                        <div
                          className={`mt-1 text-base sm:text-xl font-bold font-mono tracking-wider tabular-nums ${
                            showPaperUnfoldOverlay ? 'text-slate-700' : 'text-emerald-300'
                          }`}
                        >
                          {isBn ? 'ফরম / আইডি: ' : 'Form / ID: '}
                          {activeDisplayEntry.applicationNo}
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="text-center space-y-1 px-4">
                      <p className="text-base sm:text-lg font-semibold text-slate-200">
                        {isBn
                          ? phase === 'reaching' || phase === 'stirring' || phase === 'picking'
                            ? 'স্বচ্ছ কাচের বক্স থেকে ভাঁজ করা কাগজ তোলা হচ্ছে...'
                            : 'লটারি প্রদর্শনের জন্য প্রস্তুত'
                          : phase === 'reaching' || phase === 'stirring' || phase === 'picking'
                            ? 'Drawing a folded paper slip from the transparent glass box...'
                            : 'Ready to Begin Lottery Presentation'}
                      </p>
                      <p className="text-xs text-slate-400">
                        {isBn
                          ? 'কাগজটির ভাঁজ খুললেই নির্বাচিত শিক্ষার্থীর নাম বড় করে প্রদর্শিত হবে।'
                          : 'The selected student name will appear as soon as the paper slip unfolds.'}
                      </p>
                    </div>
                  )}
                </div>

                {/* FRONT-FACING 3D AVATAR + TRANSPARENT GLASS BOX DIRECTLY IN FRONT */}
                <svg
                  viewBox="0 0 620 310"
                  className="w-full max-w-[600px] h-auto drop-shadow-2xl"
                  role="img"
                  aria-label={
                    isBn
                      ? 'এভাটারের সামনে স্বচ্ছ কাচের বক্স ও ভাঁজ করা লটারির কাগজ'
                      : '3D Student Avatar behind transparent glass lottery box containing folded paper slips'
                  }
                >
                  <defs>
                    <linearGradient id="podiumWood" x1="0" y1="0" x2="1" y2="0">
                      <stop offset="0%" stopColor="#1e293b" />
                      <stop offset="50%" stopColor="#334155" />
                      <stop offset="100%" stopColor="#0f172a" />
                    </linearGradient>
                    <linearGradient id="podiumCloth" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#065f46" />
                      <stop offset="100%" stopColor="#022c22" />
                    </linearGradient>
                    <linearGradient id="glassPaneFront" x1="0" y1="0" x2="1" y2="1">
                      <stop offset="0%" stopColor="#e0f2fe" stopOpacity="0.34" />
                      <stop offset="30%" stopColor="#ffffff" stopOpacity="0.18" />
                      <stop offset="70%" stopColor="#7dd3fc" stopOpacity="0.12" />
                      <stop offset="100%" stopColor="#e0f2fe" stopOpacity="0.32" />
                    </linearGradient>
                    <linearGradient id="sleeveGrad3D" x1="0" y1="0" x2="1" y2="1">
                      <stop offset="0%" stopColor={activePreset.outfitPrimary} />
                      <stop offset="100%" stopColor={activePreset.outfitShadow} />
                    </linearGradient>
                    <radialGradient id="skinGrad3D" cx="35%" cy="30%" r="70%">
                      <stop offset="0%" stopColor="#ffe4cc" />
                      <stop offset="55%" stopColor={activePreset.skinBase} />
                      <stop offset="100%" stopColor={activePreset.skinShadow} />
                    </radialGradient>
                    <radialGradient id="avatarCelebrationGlow" cx="50%" cy="45%" r="50%">
                      <stop
                        offset="0%"
                        stopColor={phase === 'revealed' ? '#fbbf24' : '#38bdf8'}
                        stopOpacity={phase === 'revealed' ? '0.32' : '0.14'}
                      />
                      <stop offset="100%" stopColor="#0f172a" stopOpacity="0" />
                    </radialGradient>
                    <clipPath id="avatarAbovePodiumClip">
                      <rect x="140" y="0" width="340" height="226" />
                    </clipPath>
                    <clipPath id="schoolGirlActiveArmsClip">
                      <rect x="196" y="0" width="228" height="130" />
                      <rect x="258" y="124" width="104" height="104" rx="16" />
                    </clipPath>
                  </defs>

                  {/* Floor Ambient Shadow */}
                  <ellipse cx="310" cy="296" rx="235" ry="12" fill="#020617" opacity="0.65" />

                  {/* Subtle Back Rim Aura Behind 3D Avatar */}
                  <circle cx="310" cy="112" r="118" fill="url(#avatarCelebrationGlow)" />

                  {/* ================= LAYER 0: REAL 3D STUDENT AVATAR STANDING DIRECTLY BEHIND GLASS BOX ================= */}
                  <g clipPath="url(#avatarAbovePodiumClip)">
                    <g
                      className={
                        !reducedMotion && phase === 'ready'
                          ? 'bdlk-avatar-idle'
                          : !reducedMotion && phase === 'stirring'
                            ? 'bdlk-avatar-stirring'
                            : undefined
                      }
                      style={{
                        transformOrigin: '310px 218px',
                        transform:
                          phase === 'ready' || phase === 'stirring' ? undefined : avatarBodyTransform,
                        transition: reducedMotion ? 'none' : 'transform 0.38s cubic-bezier(0.22, 1, 0.36, 1)',
                        filter:
                          phase === 'revealed'
                            ? 'brightness(1.07) saturate(1.08)'
                            : phase === 'reaching' || phase === 'stirring'
                              ? 'brightness(1.02)'
                              : 'none',
                      }}
                    >
                      <image
                        href={activeStageAvatarSrc}
                        x="196"
                        y="2"
                        width="228"
                        height="226"
                        preserveAspectRatio="xMidYMax meet"
                        clipPath={
                          avatarId === 'school_girl' && isHandActive
                            ? 'url(#schoolGirlActiveArmsClip)'
                            : undefined
                        }
                      />
                    </g>
                  </g>

                  {/* ================= CEREMONIAL PODIUM / TABLE IN FRONT OF AVATAR ================= */}
                  <g transform="translate(135, 224)">
                    <path d="M 16 14 L 334 14 L 326 76 L 24 76 Z" fill="url(#podiumCloth)" />
                    <line x1="22" y1="24" x2="328" y2="24" stroke="#f59e0b" strokeWidth="2.2" opacity="0.85" />
                    <rect x="0" y="0" width="350" height="16" rx="6" fill="url(#podiumWood)" />
                    <line x1="10" y1="3" x2="340" y2="3" stroke="#94a3b8" strokeWidth="1.2" opacity="0.45" />
                  </g>

                  {/* ================= 3D TRANSPARENT GLASS BOX DIRECTLY IN FRONT OF AVATAR ================= */}
                  {/* LAYER 1: Back Glass Wall of Transparent Box */}
                  <g>
                    <polygon
                      points="232,162 388,162 396,246 224,246"
                      fill="#0f172a"
                      fillOpacity="0.38"
                      stroke="#7dd3fc"
                      strokeOpacity="0.38"
                      strokeWidth="1.2"
                    />
                    <line x1="232" y1="162" x2="224" y2="246" stroke="#bae6fd" strokeOpacity="0.5" strokeWidth="1.5" />
                    <line x1="388" y1="162" x2="396" y2="246" stroke="#bae6fd" strokeOpacity="0.5" strokeWidth="1.5" />
                  </g>

                  {/* LAYER 2: 3D-Shaded Right Hand INSIDE the Glass Box (seen through refractive front glass!) */}
                  {rightHandPose.insideBox && renderRightArmAndHand()}

                  {/* LAYER 3: Folded Paper Slips Inside the Transparent Glass Box */}
                  <g>
                    {visibleBoxSlips.map((slip, idx) => (
                      <g
                        key={idx}
                        className={phase === 'stirring' && !reducedMotion ? 'bdlk-stir-slip' : undefined}
                        style={{
                          transformOrigin: `${slip.x}px ${slip.y}px`,
                          animationDelay: `${(idx % 6) * 55}ms`,
                        }}
                      >
                        <rect
                          x={slip.x - 12}
                          y={slip.y - 6}
                          width="24"
                          height="12"
                          rx="2"
                          fill={slip.tone}
                          stroke="#cbd5e1"
                          strokeWidth="0.9"
                          transform={`rotate(${slip.rot} ${slip.x} ${slip.y})`}
                        />
                        <line
                          x1={slip.x - 10}
                          y1={slip.y}
                          x2={slip.x + 10}
                          y2={slip.y}
                          stroke="#e2e8f0"
                          strokeWidth="0.7"
                          transform={`rotate(${slip.rot} ${slip.x} ${slip.y})`}
                        />
                      </g>
                    ))}
                  </g>

                  {/* LAYER 4: Front Transparent Glass Pane, Bevel Reflections & Top Hand-Entry Slot */}
                  <g>
                    <polygon
                      points="226,170 394,170 398,250 222,250"
                      fill="url(#glassPaneFront)"
                      stroke="#bae6fd"
                      strokeOpacity="0.78"
                      strokeWidth="2"
                    />
                    {/* Top Glass Lid Plane */}
                    <polygon
                      points="232,160 388,160 394,170 226,170"
                      fill="#e0f2fe"
                      fillOpacity="0.24"
                      stroke="#e0f2fe"
                      strokeOpacity="0.72"
                      strokeWidth="1.5"
                    />
                    {/* Top Oval Hand-Entry Slot Opening */}
                    <ellipse
                      cx="310"
                      cy="165"
                      rx="44"
                      ry="6.8"
                      fill="#09111f"
                      fillOpacity="0.62"
                      stroke="#ffffff"
                      strokeOpacity="0.88"
                      strokeWidth="1.8"
                    />
                    {/* Realistic Specular Glass Highlights */}
                    <line
                      x1="242"
                      y1="178"
                      x2="232"
                      y2="240"
                      stroke="#ffffff"
                      strokeOpacity="0.54"
                      strokeWidth="3.5"
                      strokeLinecap="round"
                    />
                    <line
                      x1="252"
                      y1="184"
                      x2="245"
                      y2="226"
                      stroke="#ffffff"
                      strokeOpacity="0.28"
                      strokeWidth="1.8"
                      strokeLinecap="round"
                    />
                    <line
                      x1="380"
                      y1="178"
                      x2="386"
                      y2="240"
                      stroke="#bae6fd"
                      strokeOpacity="0.42"
                      strokeWidth="2.4"
                      strokeLinecap="round"
                    />
                  </g>

                  {/* LAYER 5: 3D-Shaded Hands Lifting & Unfolding the Creased Paper Slip Above the Glass Box */}
                  <g>
                    {leftHandPose.active && (
                      <>
                        <path
                          d={`M 264 136 Q ${leftHandPose.elbowX} ${leftHandPose.elbowY} ${leftHandPose.handX} ${leftHandPose.handY}`}
                          stroke="url(#sleeveGrad3D)"
                          strokeWidth="21"
                          strokeLinecap="round"
                          fill="none"
                          style={{ transition: reducedMotion ? 'none' : 'all 0.42s cubic-bezier(0.22, 1, 0.36, 1)' }}
                        />
                        <circle
                          cx={leftHandPose.handX}
                          cy={leftHandPose.handY - 3}
                          r="9.5"
                          fill={activePreset.outfitAccent}
                          opacity="0.88"
                        />
                        <g
                          transform={`translate(${leftHandPose.handX}, ${leftHandPose.handY})`}
                          style={{ transition: reducedMotion ? 'none' : 'transform 0.42s cubic-bezier(0.22, 1, 0.36, 1)' }}
                        >
                          <ellipse
                            cx="0"
                            cy="2.5"
                            rx="9.5"
                            ry="8.5"
                            fill="url(#skinGrad3D)"
                            stroke={activePreset.skinShadow}
                            strokeWidth="1"
                          />
                          <ellipse
                            cx="7.5"
                            cy="3.5"
                            rx="3.6"
                            ry="2.5"
                            transform="rotate(24 7.5 3.5)"
                            fill="url(#skinGrad3D)"
                            stroke={activePreset.skinShadow}
                            strokeWidth="0.8"
                          />
                          <rect x="-8.4" y="5.5" width="2.8" height="6.2" rx="1.4" fill="url(#skinGrad3D)" stroke={activePreset.skinShadow} strokeWidth="0.7" />
                          <rect x="-5.4" y="6.5" width="3.2" height="7.5" rx="1.6" fill="url(#skinGrad3D)" stroke={activePreset.skinShadow} strokeWidth="0.7" />
                          <rect x="-1.6" y="7" width="3.3" height="8.2" rx="1.6" fill="url(#skinGrad3D)" stroke={activePreset.skinShadow} strokeWidth="0.7" />
                          <rect x="2.3" y="6.5" width="3.2" height="7.5" rx="1.6" fill="url(#skinGrad3D)" stroke={activePreset.skinShadow} strokeWidth="0.7" />
                        </g>
                      </>
                    )}

                    {/* Right Arm & Hand when lifted out above the glass box */}
                    {!rightHandPose.insideBox && renderRightArmAndHand()}

                    {/* Creased Paper Slip Held Open Between Both 3D Hands During Unfolding & Reveal */}
                    {(phase === 'unfolding' || phase === 'revealed') && (
                      <g transform="translate(290, 122)">
                        <rect x="0" y="0" width="40" height="24" rx="2.5" fill="#fffbeb" stroke="#d97706" strokeWidth="1.5" />
                        <line x1="20" y1="0" x2="20" y2="24" stroke="#fde68a" strokeWidth="1" />
                        <line x1="0" y1="12" x2="40" y2="12" stroke="#fef3c7" strokeWidth="0.9" />
                        <line x1="6" y1="8.5" x2="34" y2="8.5" stroke="#94a3b8" strokeWidth="1.4" strokeLinecap="round" />
                        <line x1="9" y1="15.5" x2="31" y2="15.5" stroke="#059669" strokeWidth="1.8" strokeLinecap="round" />
                      </g>
                    )}
                  </g>
                </svg>

                {/* Live Phase Status Text */}
                <div className="text-xs font-medium text-slate-400 h-4">
                  {phase === 'reaching' &&
                    (isBn ? 'সামনের স্বচ্ছ কাচের বক্সে হাত দেওয়া হচ্ছে...' : 'Reaching into the glass box...')}
                  {phase === 'stirring' &&
                    (isBn ? 'বক্সের ভেতর কাগজগুলো নেড়ে একটি কাগজ বাছাই হচ্ছে...' : 'Mixing and picking one folded slip...')}
                  {phase === 'picking' &&
                    (isBn ? 'কাচের বক্স থেকে একটি ভাঁজ করা কাগজ তোলা হয়েছে...' : 'Lifting folded paper slip from box...')}
                  {phase === 'unfolding' &&
                    (isBn ? 'কাগজের ভাঁজ খোলা হচ্ছে...' : 'Unfolding the paper slip...')}
                  {phase === 'revealed' &&
                    (isBn ? 'নির্বাচিত শিক্ষার্থীর নাম প্রকাশিত হয়েছে!' : 'Selected student name revealed!')}
                </div>
              </div>
            )}
          </div>

          {/* Bottom Control Bar */}
          <div className="rounded-xl border border-slate-800 bg-slate-950/80 px-4 py-3 flex flex-wrap items-center justify-between gap-3 shrink-0">
            <div className="flex flex-wrap items-center gap-2">
              {!isComplete && (
                <>
                  <button
                    type="button"
                    disabled={phase !== 'ready' || autoMode}
                    onClick={revealNextOne}
                    className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-sm font-bold cursor-pointer transition-colors"
                  >
                    <SkipForward className="w-4 h-4" />
                    <span>{isBn ? 'পরবর্তী নাম তুলুন' : 'Draw Next Name'}</span>
                  </button>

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
                    <span>
                      {autoMode
                        ? isBn
                          ? 'স্বয়ংক্রিয় বিরতি'
                          : 'Pause Auto'
                        : isBn
                          ? 'স্বয়ংক্রিয় চালু'
                          : 'Auto Mode'}
                    </span>
                  </button>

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

            <div className="flex items-center gap-3 text-xs text-slate-400 tabular-nums">
              <div className="w-28 h-2 bg-slate-800 rounded-full overflow-hidden">
                <div
                  className="h-full bg-emerald-500 transition-all duration-300"
                  style={{
                    width: `${
                      selectedEntries.length > 0
                        ? Math.round((revealedCount / selectedEntries.length) * 100)
                        : 100
                    }%`,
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

        {/* RIGHT: Fixed Floating Chronological Selected List */}
        <aside className="w-full lg:w-[370px] xl:w-[410px] shrink-0 rounded-2xl border border-slate-800/90 bg-slate-900/85 backdrop-blur-md flex flex-col overflow-hidden max-h-[360px] lg:max-h-full">
          <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between gap-2 shrink-0">
            <h2 className="text-sm font-bold text-white">
              {isBn ? 'নির্বাচিত শিক্ষার্থীদের তালিকা' : 'Selected Students'}
            </h2>
            <span className="px-2 py-0.5 rounded-md bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs font-bold tabular-nums">
              {isBn ? `${toBengaliNumber(revealedCount)} জন` : `${revealedCount}`}
            </span>
          </div>

          <div ref={floatingListRef} className="flex-1 overflow-hidden p-3 flex flex-col justify-end gap-2">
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
                  ? 'প্রতিটি কাগজের ভাঁজ খোলার সাথে সাথে নির্বাচিত নাম এখানে যুক্ত হবে।'
                  : 'Each unfolded winner will glide into this list in chronological order.'}
              </div>
            ) : (
              visibleFloatingEntries.map((item, idx) => {
                const isNewest = idx === visibleFloatingEntries.length - 1;
                const isOldestExpiring = idx === 0 && visibleFloatingEntries.length >= measuredVisibleRows;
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
                        <div className="text-sm sm:text-base font-bold text-white truncate">
                          {formatProjectedDisplayName(item.publicDisplayName, maskNames)}
                        </div>
                        <div className="font-mono text-xs text-slate-300 tracking-wide">
                          {item.applicationNo}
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
