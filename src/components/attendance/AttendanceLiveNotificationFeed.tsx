import React, { useEffect, useRef, useState } from 'react';
import { Bell, BellOff, LogIn, LogOut, UserCheck, X } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import { useAuthStore } from '../../store/useAuthStore';
import { hasRolePermission } from '../../security/permissions';
import type { AcademicClass, AcademicSection, StaffMember, Student } from '../../types';
import { toBengaliNumber } from '../../utils/bengaliUtils';

export interface LiveNotificationEvent {
  eventId: string;
  idempotencyKey: string;
  personType: 'student' | 'staff';
  personId: string;
  date: string;
  punchedAt: string;
  verifiedAction: 'in' | 'out' | 'punch';
  status?: string;
  inTime?: string;
  outTime?: string;
}

export interface FormattedAttendanceNotification {
  id: string;
  action: 'in' | 'out' | 'punch' | 'burst';
  message: string;
  timestamp: string;
  count?: number;
}

const MUTE_KEY = 'biddalok_attendance_live_notif_muted';

export function formatNaturalTime(isoOrHHmm: string, isBn: boolean): string {
  const m = String(isoOrHHmm || '').match(/(\d{1,2}):(\d{2})/);
  if (!m) return '';
  const hour24 = Number(m[1]);
  const min = m[2];
  if (Number.isNaN(hour24)) return '';

  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
  const hhStr = String(hour12).padStart(2, '0');

  if (!isBn) {
    const ampm = hour24 >= 12 ? 'PM' : 'AM';
    return `${hour12}:${min} ${ampm}`;
  }

  let periodBn = 'সকাল';
  if (hour24 >= 12 && hour24 < 15) periodBn = 'দুপুর';
  else if (hour24 >= 15 && hour24 < 18) periodBn = 'বিকাল';
  else if (hour24 >= 18 && hour24 < 20) periodBn = 'সন্ধ্যা';
  else if (hour24 >= 20 || hour24 < 5) periodBn = 'রাত';

  return `${periodBn} ${toBengaliNumber(`${hhStr}:${min}`)} টায়`;
}

export function formatLiveAttendanceNotification(
  ev: LiveNotificationEvent,
  context: {
    isBn: boolean;
    students: Student[];
    staff: StaffMember[];
    classes: AcademicClass[];
    sections: AcademicSection[];
  }
): FormattedAttendanceNotification {
  const { isBn, students, staff, classes, sections } = context;
  const timeLabel = formatNaturalTime(ev.punchedAt, isBn);

  let identity = '';
  if (ev.personType === 'staff') {
    const stf = staff.find((s) => s.id === ev.personId);
    const name = stf ? (isBn ? stf.nameBn || stf.name : stf.name || stf.nameBn) : ev.personId;
    const desig = stf ? (isBn ? stf.designationBn || stf.designation : stf.designation || stf.designationBn) : '';
    const subj = stf && (stf as any).subject ? ` (${(stf as any).subject})` : '';
    identity = desig ? `${name}, ${desig}${subj}` : name;
  } else {
    const stu = students.find((s) => s.id === ev.personId);
    const name = stu ? (isBn ? stu.nameBn || stu.name : stu.name || stu.nameBn) : ev.personId;
    const cls = stu ? classes.find((c) => c.id === stu.classId) : null;
    const sec = stu ? sections.find((s) => s.id === stu.sectionId) : null;
    const clsName = cls ? (isBn ? cls.nameBn || cls.name : cls.name) : '';
    const secName = sec ? (isBn ? sec.nameBn || sec.name : sec.name) : '';
    const rollStr = stu?.roll ? (isBn ? `রোল ${toBengaliNumber(stu.roll)}` : `Roll ${stu.roll}`) : '';
    const parts = [clsName, secName, rollStr].filter(Boolean).join(', ');
    identity = parts ? `${name} (${parts})` : name;
  }

  let message: string;
  if (isBn) {
    if (ev.verifiedAction === 'out') {
      message = `${identity}, ${timeLabel} বিদ্যালয় থেকে বের হলেন।`;
    } else if (ev.verifiedAction === 'in') {
      message = `${identity}, ${timeLabel} বিদ্যালয়ে প্রবেশ করলেন।`;
    } else {
      // Ambiguous punch NEVER falsely claims departure
      message = `${identity}, ${timeLabel} হাজিরা নিবন্ধিত হয়েছে।`;
    }
  } else {
    if (ev.verifiedAction === 'out') {
      message = `${identity} checked out at ${timeLabel}.`;
    } else if (ev.verifiedAction === 'in') {
      message = `${identity} arrived at ${timeLabel}.`;
    } else {
      message = `${identity} — attendance recorded at ${timeLabel}.`;
    }
  }

  return {
    id: ev.eventId || ev.idempotencyKey,
    action: ev.verifiedAction,
    message,
    timestamp: ev.punchedAt,
  };
}

export const AttendanceLiveNotificationFeed: React.FC = () => {
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const activeRole = useAuthStore((s) => s.activeRole);
  const currentUser = useAuthStore((s) => s.currentUser);

  const language = useAppStore((s) => s.language);
  const students = useAppStore((s) => s.students) || [];
  const staff = useAppStore((s) => s.staff) || [];
  const classes = useAppStore((s) => s.academicClasses) || [];
  const sections = useAppStore((s) => s.academicSections) || [];

  const isBn = language === 'bn';

  const canViewAttendance =
    isAuthenticated &&
    Boolean(activeRole) &&
    (hasRolePermission(activeRole, 'attendance:view' as any, currentUser?.allowedModules) ||
      hasRolePermission(activeRole, 'attendance:manage', currentUser?.allowedModules));

  const [muted, setMuted] = useState<boolean>(() => {
    try {
      return localStorage.getItem(MUTE_KEY) === '1';
    } catch {
      return false;
    }
  });
  const [items, setItems] = useState<FormattedAttendanceNotification[]>([]);

  const seenKeysRef = useRef<Set<string>>(new Set());
  const burstBufferRef = useRef<LiveNotificationEvent[]>([]);
  const burstTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const contextRef = useRef({ isBn, students, staff, classes, sections, muted });
  contextRef.current = { isBn, students, staff, classes, sections, muted };

  const toggleMute = () => {
    setMuted((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(MUTE_KEY, next ? '1' : '0');
      } catch {}
      return next;
    });
  };

  useEffect(() => {
    if (!canViewAttendance) return;
    const api = (window as any)?.desktopApi?.attendance;
    if (!api || typeof api.onLiveEvent !== 'function') return;

    const flushBurst = () => {
      burstTimerRef.current = null;
      const batch = burstBufferRef.current.splice(0);
      if (batch.length === 0 || contextRef.current.muted) return;

      const ctx = contextRef.current;
      let toAdd: FormattedAttendanceNotification[];
      if (batch.length >= 3) {
        const inCount = batch.filter((b) => b.verifiedAction === 'in').length;
        const outCount = batch.filter((b) => b.verifiedAction === 'out').length;
        const msg = ctx.isBn
          ? `${toBengaliNumber(batch.length)} জনের লাইভ হাজিরা নিবন্ধিত হয়েছে (প্রবেশ: ${toBengaliNumber(inCount)}, প্রস্থান: ${toBengaliNumber(outCount)})।`
          : `${batch.length} live attendance events recorded (IN: ${inCount}, OUT: ${outCount}).`;
        toAdd = [
          {
            id: `burst_${Date.now()}_${batch.length}`,
            action: 'burst',
            message: msg,
            timestamp: batch[batch.length - 1].punchedAt,
            count: batch.length,
          },
        ];
      } else {
        toAdd = batch.map((ev) => formatLiveAttendanceNotification(ev, ctx));
      }

      setItems((prev) => [...toAdd, ...prev].slice(0, 4));
      for (const notif of toAdd) {
        setTimeout(() => {
          setItems((prev) => prev.filter((x) => x.id !== notif.id));
        }, 7000);
      }
    };

    const unsub = api.onLiveEvent((payload: any) => {
      // Strictly suppress historical/catch-up sync popups
      if (!payload || payload.isCatchUp) return;
      const notifs: LiveNotificationEvent[] = Array.isArray(payload.notifications) ? payload.notifications : [];
      if (notifs.length === 0) return;

      for (const n of notifs) {
        const dedupKey = n.idempotencyKey || n.eventId;
        if (!dedupKey || seenKeysRef.current.has(dedupKey)) continue;
        seenKeysRef.current.add(dedupKey);
        if (seenKeysRef.current.size > 500) {
          const first = seenKeysRef.current.values().next().value;
          if (first) seenKeysRef.current.delete(first);
        }
        burstBufferRef.current.push(n);
      }

      if (burstBufferRef.current.length > 0 && !burstTimerRef.current) {
        burstTimerRef.current = setTimeout(flushBurst, 1200);
      }
    });

    return () => {
      if (burstTimerRef.current) clearTimeout(burstTimerRef.current);
      if (typeof unsub === 'function') unsub();
    };
  }, [canViewAttendance]);

  if (!canViewAttendance || items.length === 0) return null;

  return (
    <div
      aria-live="polite"
      className="fixed bottom-4 right-4 z-40 flex flex-col gap-2 max-w-sm w-full pointer-events-none"
    >
      {items.map((item) => {
        const Icon =
          item.action === 'in'
            ? LogIn
            : item.action === 'out'
            ? LogOut
            : UserCheck;
        const accent =
          item.action === 'in'
            ? 'border-l-emerald-600 text-emerald-700'
            : item.action === 'out'
            ? 'border-l-indigo-600 text-indigo-700'
            : 'border-l-slate-600 text-slate-700';

        return (
          <div
            key={item.id}
            className={`pointer-events-auto bg-white border border-slate-200 border-l-4 ${accent} rounded-lg shadow-lg px-3.5 py-2.5 flex items-start gap-2.5`}
          >
            <Icon className="w-4 h-4 mt-0.5 shrink-0" />
            <div className="flex-1 min-w-0">
              <p className="text-xs font-medium text-slate-900 leading-snug">{item.message}</p>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={toggleMute}
                title={muted ? (isBn ? 'নোটিফিকেশন চালু করুন' : 'Unmute live alerts') : isBn ? 'নীরব করুন' : 'Mute live alerts'}
                className="p-1 text-slate-400 hover:text-slate-600 rounded"
              >
                {muted ? <BellOff className="w-3.5 h-3.5" /> : <Bell className="w-3.5 h-3.5" />}
              </button>
              <button
                type="button"
                onClick={() => setItems((prev) => prev.filter((x) => x.id !== item.id))}
                aria-label="Dismiss"
                className="p-1 text-slate-400 hover:text-slate-600 rounded"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
};
