import React, { memo, useEffect, useState } from 'react';
import { Clock, Wifi, WifiOff } from 'lucide-react';

interface GlobalHeaderClockProps {
  isBn: boolean;
  timeZone?: string;
}

export function formatHeaderDateTime(
  date: Date,
  isBn: boolean,
  timeZone = 'Asia/Dhaka'
): { dateLabel: string; timeLabel: string; iso: string } {
  const locale = isBn ? 'bn-BD' : 'en-GB';
  const dateLabel = new Intl.DateTimeFormat(locale, {
    timeZone,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(date);

  const timeLabel = new Intl.DateTimeFormat(locale, {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(date);

  return { dateLabel, timeLabel, iso: date.toISOString() };
}

/**
 * Isolated, memoized global header clock + real network/local status indicator.
 * Prevents whole-app re-renders while staying accurate across midnight in Asia/Dhaka.
 */
export const GlobalHeaderClock: React.FC<GlobalHeaderClockProps> = memo(
  ({ isBn, timeZone = 'Asia/Dhaka' }) => {
    const [now, setNow] = useState<Date>(() => new Date());
    const [online, setOnline] = useState<boolean>(() =>
      typeof navigator !== 'undefined' ? navigator.onLine : true
    );

    useEffect(() => {
      const timer = setInterval(() => setNow(new Date()), 15_000);
      return () => clearInterval(timer);
    }, []);

    useEffect(() => {
      const onOnline = () => setOnline(true);
      const onOffline = () => setOnline(false);
      window.addEventListener('online', onOnline);
      window.addEventListener('offline', onOffline);
      return () => {
        window.removeEventListener('online', onOnline);
        window.removeEventListener('offline', onOffline);
      };
    }, []);

    const { dateLabel, timeLabel, iso } = formatHeaderDateTime(now, isBn, timeZone);
    const isDesktop =
      typeof window !== 'undefined' && Boolean((window as any).desktopApi?.db);

    return (
      <div className="hidden lg:flex items-center gap-2 shrink-0">
        <time
          dateTime={iso}
          aria-label={`${dateLabel}, ${timeLabel}`}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-50 dark:bg-slate-800/80 border border-slate-200/80 dark:border-slate-700 text-[11px] font-medium text-slate-700 dark:text-slate-200 tabular-nums"
        >
          <Clock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
          <span className="truncate max-w-[175px]">{dateLabel}</span>
          <span className="text-slate-300 dark:text-slate-600">•</span>
          <span className="font-semibold text-slate-900 dark:text-white">{timeLabel}</span>
        </time>

        <span
          title={
            online
              ? isDesktop
                ? isBn ? 'লোকাল SQLite ডাটাবেজ (অনলাইন)' : 'Local SQLite Database (Online)'
                : isBn ? 'অফলাইন-ফার্স্ট PWA (অনলাইন)' : 'Offline-First PWA (Online)'
              : isBn ? 'অফলাইন মোড — লোকাল ডাটাবেজ সক্রিয়' : 'Offline Mode — Local DB Active'
          }
          className={`hidden xl:inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold border ${
            online
              ? 'bg-emerald-50/80 dark:bg-emerald-950/50 border-emerald-200/80 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300'
              : 'bg-amber-50 dark:bg-amber-950/50 border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300'
          }`}
        >
          {online ? <Wifi className="w-3 h-3" /> : <WifiOff className="w-3 h-3" />}
          <span>
            {online
              ? isDesktop
                ? isBn ? 'লোকাল' : 'Local'
                : isBn ? 'অনলাইন' : 'Online'
              : isBn ? 'অফলাইন' : 'Offline'}
          </span>
        </span>
      </div>
    );
  }
);

GlobalHeaderClock.displayName = 'GlobalHeaderClock';
