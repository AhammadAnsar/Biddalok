import React, { useEffect, useState } from 'react';
import { CreditCard, ExternalLink, Printer, RotateCcw } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Student } from '../../types';
import { canonicalDb as db } from '../../db/canonicalClient';
import { useAppStore } from '../../store/useAppStore';
import { Format1StudentCard } from '../idcard/Format1StudentCard';
import { checkPermission } from '../../security/guard';

export interface IssuedStudentIdCardRecord {
  id: string;
  studentId: string;
  institutionId: string;
  cardNumber: string;
  status: 'active' | 'revoked' | 'reissued';
  issuedAt: string;
  revision: number;
  studentSnapshot?: Student;
  settingsSnapshot?: any;
}

interface Props {
  student: Student;
  isBn: boolean;
  onNavigateClose?: () => void;
}

export const StudentProfileIdCardTab: React.FC<Props> = ({ student, isBn, onNavigateClose }) => {
  const { institution, studentIdCardSettings } = useAppStore();
  const [loading, setLoading] = useState(true);
  const [issuedCard, setIssuedCard] = useState<IssuedStudentIdCardRecord | null>(null);
  const [side, setSide] = useState<'front' | 'back'>('front');
  const canCreateCard = checkPermission('students:edit') || checkPermission('students:create');

  useEffect(() => {
    let active = true;
    setLoading(true);
    if (typeof indexedDB === 'undefined') {
      setIssuedCard(null);
      setLoading(false);
      return;
    }
    db.studentIdCardRecords
      .where('studentId')
      .equals(student.id)
      .toArray()
      .then((rows: IssuedStudentIdCardRecord[]) => {
        if (!active) return;
        const activeCards = (rows || [])
          .filter((r) => r && r.status === 'active')
          .sort((a, b) => Date.parse(b.issuedAt || '') - Date.parse(a.issuedAt || ''));
        setIssuedCard(activeCards[0] || null);
      })
      .catch(() => {
        if (active) setIssuedCard(null);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [student.id]);

  if (loading) {
    return (
      <div className="bg-white p-8 rounded-xl border border-slate-200 text-center text-sm text-slate-500">
        {isBn ? 'আইডি কার্ডের তথ্য লোড হচ্ছে...' : 'Loading ID card record...'}
      </div>
    );
  }

  // §13.5: Never auto-issue or fabricate a card on tab open. Show honest empty state & link to existing generator.
  if (!issuedCard) {
    return (
      <div className="bg-white p-8 rounded-xl border border-slate-200 text-center space-y-4">
        <div className="w-14 h-14 rounded-full bg-slate-100 text-slate-500 flex items-center justify-center mx-auto">
          <CreditCard className="w-7 h-7" />
        </div>
        <div className="space-y-1">
          <h3 className="text-base font-bold text-slate-800">
            {isBn ? 'এখনও আইডি কার্ড তৈরি হয়নি' : 'ID Card Not Generated Yet'}
          </h3>
          <p className="text-xs sm:text-sm text-slate-500 max-w-md mx-auto">
            {isBn
              ? 'এই শিক্ষার্থীর জন্য এখনও কোনো অনুমোদিত আইডি কার্ড ইস্যু করা হয়নি।'
              : 'No issued ID card record exists for this student yet.'}
          </p>
        </div>
        {canCreateCard && (
          <Link
            to="/students/id-card"
            onClick={() => onNavigateClose?.()}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs sm:text-sm font-semibold transition"
          >
            <ExternalLink className="w-4 h-4" />
            <span>{isBn ? 'আইডি কার্ড তৈরি পাতায় যান' : 'Go to ID Card Generator'}</span>
          </Link>
        )}
      </div>
    );
  }

  const effectiveSettings = issuedCard.settingsSnapshot || studentIdCardSettings;

  return (
    <div className="bg-white p-5 rounded-xl border border-slate-200 shadow-xs space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
        <div>
          <h3 className="text-sm font-bold text-slate-800 flex items-center gap-2">
            <CreditCard className="w-4 h-4 text-indigo-600" />
            <span>{isBn ? 'ইস্যুকৃত শিক্ষার্থী আইডি কার্ড' : 'Issued Student ID Card'}</span>
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            {isBn ? 'কার্ড নম্বর:' : 'Card No:'} <strong>{issuedCard.cardNumber}</strong> |{' '}
            {isBn ? 'সংস্করণ:' : 'Revision:'} v{issuedCard.revision} |{' '}
            {isBn ? 'ইস্যুর তারিখ:' : 'Issued:'} {new Date(issuedCard.issuedAt).toLocaleDateString(isBn ? 'bn-BD' : 'en-GB')}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setSide((s) => (s === 'front' ? 'back' : 'front'))}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>{side === 'front' ? (isBn ? 'পিছনের দিক দেখুন' : 'Show Back') : (isBn ? 'সামনের দিক দেখুন' : 'Show Front')}</span>
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold cursor-pointer"
          >
            <Printer className="w-3.5 h-3.5" />
            <span>{isBn ? 'প্রিন্ট' : 'Print'}</span>
          </button>
        </div>
      </div>

      <div className="flex flex-col sm:flex-row items-center justify-center gap-6 py-4 bg-slate-50 rounded-xl border border-slate-200/80">
        <div className="shadow-md rounded-lg overflow-hidden">
          <Format1StudentCard
            student={issuedCard.studentSnapshot || student}
            institution={institution}
            settings={effectiveSettings}
            side={side}
          />
        </div>
      </div>
    </div>
  );
};
