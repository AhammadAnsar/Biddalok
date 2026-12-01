import React, { useState, useRef } from 'react';
import { 
  Calendar, 
  IdCard, 
  LayoutGrid, 
  Bookmark, 
  UserCheck, 
  Clock, 
  FileCheck2, 
  Package, 
  ArrowLeft,
  Users,
  CheckCircle2,
  FileDown,
  RefreshCw,
  Sparkles
} from 'lucide-react';
import { useAppStore } from '../../../store/useAppStore';
import { ExamRoutine } from '../../../pages/exam/ExamRoutine';
import { AdmitCard } from '../../../pages/exam/AdmitCard';
import { SeatPlanning } from '../../../pages/exam/SeatPlanning';
import { InternalExamineeAttendance } from './InternalExamineeAttendance';
import { toBengaliNumber } from '../../../utils/bengaliUtils';
import { downloadExamReportPDF } from '../../../utils/pdfGenerator';

interface InternalExamActivitiesProps {
  selectedSession: string;
  selectedExamId: string;
}

type ActivityId = 
  | 'none'
  | 'examinee-attendance'
  | 'routine'
  | 'admit-card'
  | 'hall-setup'
  | 'desk-label'
  | 'invigilator'
  | 'attendance-bill'
  | 'script-dispatch'
  | 'logistics';

export const InternalExamActivities: React.FC<InternalExamActivitiesProps> = ({
  selectedSession,
  selectedExamId
}) => {
  const { language, institution, examTerms, rooms, staff, students, academicClasses } = useAppStore();
  const isBn = language === 'bn';

  const [activeActivity, setActiveActivity] = useState<ActivityId>('none');
  const activitySheetRef = useRef<HTMLDivElement>(null);
  const [isDownloadingPdf, setIsDownloadingPdf] = useState(false);

  const currentExam = (examTerms || []).find(e => e.id === selectedExamId) || examTerms?.[0];

  const handleDownloadActivityPdf = async (docPrefix: string) => {
    if (!activitySheetRef.current || isDownloadingPdf) return;
    setIsDownloadingPdf(true);
    try {
      const fileName = `${docPrefix}_${selectedSession}.pdf`;
      await downloadExamReportPDF(activitySheetRef.current, fileName, {
        orientation: 'portrait',
        format: 'a4',
      });
    } catch (err) {
      console.error('Failed to download activity PDF:', err);
    } finally {
      setIsDownloadingPdf(false);
    }
  };

  // Activities card definition (Matches PDF Page 3)
  const activities = [
    {
      id: 'examinee-attendance' as ActivityId,
      nameBn: 'পরীক্ষার্থী হাজিরা',
      nameEn: 'Examinee Attendance',
      descBn: 'শ্রেণিভিত্তিক পরীক্ষার্থী নির্বাচন ও দৈনিক বিষয়ভিত্তিক হাজিরা',
      icon: UserCheck,
      accent: 'from-purple-600 to-indigo-600',
      badge: isBn ? 'নির্বাচন ও হাজিরা' : 'Attendance'
    },
    {
      id: 'routine' as ActivityId,
      nameBn: 'পরীক্ষার রুটিন',
      nameEn: 'Exam Routine',
      descBn: 'তারিখ, সময় ও বিষয় অনুযায়ী পূর্ণাঙ্গ পরীক্ষার সময়সূচি',
      icon: Calendar,
      accent: 'from-blue-500 to-indigo-600',
      badge: isBn ? 'সময়সূচি' : 'Schedule'
    },
    {
      id: 'admit-card' as ActivityId,
      nameBn: 'প্রবেশপত্র',
      nameEn: 'Admit Card',
      descBn: 'ছবি, কিউআর কোড ও বিষয় তালিকাসহ ডিজিটাল প্রবেশপত্র প্রস্তুত',
      icon: IdCard,
      accent: 'from-emerald-500 to-teal-600',
      badge: isBn ? 'এডমিট কার্ড' : 'Card'
    },
    {
      id: 'hall-setup' as ActivityId,
      nameBn: 'এক্সাম হল সেটআপ',
      nameEn: 'Hall Setup',
      descBn: 'পরীক্ষা কক্ষ, বেঞ্চ ও আসন ধারণক্ষমতা বিন্যাস',
      icon: LayoutGrid,
      accent: 'from-purple-500 to-violet-600',
      badge: isBn ? `${toBengaliNumber(rooms?.length || 0)} টি কক্ষ` : `${rooms?.length || 0} Rooms`
    },
    {
      id: 'desk-label' as ActivityId,
      nameBn: 'ডেস্ক লেবেল',
      nameEn: 'Desk Label',
      descBn: 'বেঞ্চে লাগানোর রোল, নাম ও ছবিযুক্ত আসন লেবেল স্টিকার প্রিন্ট',
      icon: Bookmark,
      accent: 'from-amber-500 to-orange-600',
      badge: isBn ? 'আসন স্টিকার' : 'Stickers'
    },
    {
      id: 'invigilator' as ActivityId,
      nameBn: 'ইনভিজিলেটর সেটআপ',
      nameEn: 'Invigilator Setup',
      descBn: 'কক্ষভিত্তিক পরিদর্শক শিক্ষক দায়িত্ব বণ্টন ও তালিকা',
      icon: UserCheck,
      accent: 'from-cyan-500 to-blue-600',
      badge: isBn ? `${toBengaliNumber(staff?.length || 0)} শিক্ষক` : `${staff?.length || 0} Staff`
    },
    {
      id: 'attendance-bill' as ActivityId,
      nameBn: 'প্রত্যবেক্ষক হাজিরা ও ভাতা',
      nameEn: 'Attendance & Bill',
      descBn: 'ডিউটিরত শিক্ষকদের পরীক্ষার হাজিরা শিট ও সম্মানী ভাতা ফরম',
      icon: Clock,
      accent: 'from-rose-500 to-pink-600',
      badge: isBn ? 'হাজিরা ও বিল' : 'Attendance'
    },
    {
      id: 'script-dispatch' as ActivityId,
      nameBn: 'উত্তরপত্র বিতরণ ও গ্রহণ',
      nameEn: 'Script Dispatch',
      descBn: 'মূল খাতা ও অতিরিক্ত খাতা বিতরণ এবং ফেরত গ্রহণের হিসাব',
      icon: FileCheck2,
      accent: 'from-indigo-500 to-blue-700',
      badge: isBn ? 'খাতা রেজিস্টার' : 'Scripts'
    },
    {
      id: 'logistics' as ActivityId,
      nameBn: 'লজিস্টিক',
      nameEn: 'Logistics',
      descBn: 'ওএমআর, প্রশ্নপত্র প্যাকেট, খাতা ও স্টেশনারি সামগ্রী ট্র্যাকিং',
      icon: Package,
      accent: 'from-slate-600 to-slate-800',
      badge: isBn ? 'সরঞ্জাম' : 'Supplies'
    }
  ];

  return (
    <div className="flex-1 min-h-0 flex flex-col gap-2 overflow-hidden print:block print:h-auto print:overflow-visible">
      {/* 1. Compact Contextual Activity Navigation Bar (Visible when a sub-activity is open) */}
      {activeActivity !== 'none' && (
        <div className="shrink-0 bg-white px-3 py-1.5 rounded-xl border border-slate-200 shadow-2xs flex items-center justify-between gap-2 print:hidden">
          <div className="flex items-center gap-2 overflow-x-auto no-scrollbar">
            <button
              type="button"
              onClick={() => setActiveActivity('none')}
              className="inline-flex items-center gap-1 text-xs font-bold px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 transition-colors shrink-0 cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>{isBn ? 'কার্যক্রম গ্রিড' : 'Back to Grid'}</span>
            </button>

            <div className="h-4 w-px bg-slate-200 shrink-0" />

            {/* Quick Activity Switcher Pills */}
            <div className="flex items-center gap-1 overflow-x-auto no-scrollbar">
              {activities.map((act) => {
                const Icon = act.icon;
                const isSelected = activeActivity === act.id;
                return (
                  <button
                    key={act.id}
                    type="button"
                    onClick={() => setActiveActivity(act.id)}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold whitespace-nowrap transition-all cursor-pointer ${
                      isSelected
                        ? 'bg-indigo-600 text-white shadow-2xs'
                        : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5 shrink-0" />
                    <span>{isBn ? act.nameBn : act.nameEn}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* 2. Active Sub-Workspace Region */}
      {activeActivity === 'examinee-attendance' && (
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden print:block print:h-auto print:overflow-visible">
          <InternalExamineeAttendance
            selectedSession={selectedSession}
            selectedExamId={selectedExamId}
          />
        </div>
      )}

      {activeActivity === 'routine' && (
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden print:block print:h-auto print:overflow-visible">
          <ExamRoutine
            initialExamId={selectedExamId}
            hideTopHeader={true}
          />
        </div>
      )}

      {activeActivity === 'admit-card' && (
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden print:block print:h-auto print:overflow-visible">
          <AdmitCard
            initialExamId={selectedExamId}
            hideTopHeader={true}
          />
        </div>
      )}

      {activeActivity === 'hall-setup' && (
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden print:block print:h-auto print:overflow-visible">
          <SeatPlanning
            initialExamId={selectedExamId}
            hideTopHeader={true}
          />
        </div>
      )}

      {activeActivity === 'desk-label' && (
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden print:block print:h-auto print:overflow-visible">
          <SeatPlanning
            initialExamId={selectedExamId}
            hideTopHeader={true}
          />
        </div>
      )}

      {activeActivity === 'invigilator' && (
        <div ref={activitySheetRef} className="flex-1 min-h-0 bg-white rounded-xl border border-slate-200 shadow-2xs flex flex-col overflow-hidden">
          <div className="hidden print:block text-center p-4 border-b-2 border-slate-800">
            <h1 className="text-lg font-bold text-slate-900">{institution?.nameBn || institution?.name}</h1>
            <p className="text-xs text-slate-600">{institution?.addressBn || institution?.address}</p>
            <div className="inline-block mt-1.5 px-4 py-0.5 bg-slate-100 rounded-full border border-slate-400 text-xs font-bold text-slate-900">
              {isBn ? `${currentExam?.nameBn || currentExam?.name} - ${toBengaliNumber(selectedSession)} | কক্ষ পরিদর্শক ডিউটি রোস্টার` : `${currentExam?.name} - ${selectedSession} | Invigilator Duty Roster`}
            </div>
          </div>
          <div className="shrink-0 px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between print:hidden">
            <div>
              <h4 className="text-xs sm:text-sm font-bold text-slate-900 flex items-center gap-2">
                <UserCheck className="w-4 h-4 text-indigo-600" />
                <span>{isBn ? 'ইনভিজিলেটর (কক্ষ পরিদর্শক) সেটআপ ও ডিউটি রোস্টার' : 'Invigilator Room Setup & Duty Roster'}</span>
              </h4>
            </div>
            <button
              onClick={() => handleDownloadActivityPdf('Invigilator_Duty_Roster')}
              disabled={isDownloadingPdf}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white rounded-lg text-xs font-bold cursor-pointer"
            >
              {isDownloadingPdf ? (
                <>
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  <span>{isBn ? 'পিডিএফ তৈরি হচ্ছে...' : 'Generating PDF...'}</span>
                </>
              ) : (
                <>
                  <FileDown className="w-3.5 h-3.5" />
                  <span>{isBn ? 'রোস্টার পিডিএফ' : 'Download PDF'}</span>
                </>
              )}
            </button>
          </div>

          <div className="flex-1 min-h-0 overflow-auto p-4">
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
              {(rooms || []).map((room, idx) => (
                <div key={room.id} className="p-3.5 rounded-xl border border-slate-200 bg-slate-50/50 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-slate-900 text-xs sm:text-sm">
                      {room.nameBn || room.name}
                    </span>
                    <span className="text-[11px] font-semibold text-slate-500 bg-white px-2 py-0.5 rounded-md border border-slate-200">
                      {isBn ? `ধারণক্ষমতা: ${toBengaliNumber(room.capacity)} জন` : `Cap: ${room.capacity}`}
                    </span>
                  </div>

                  <div>
                    <label className="text-[11px] font-bold text-slate-500 uppercase block mb-1">
                      {isBn ? 'নিযুক্ত পরিদর্শক শিক্ষক' : 'Assigned Invigilator'}
                    </label>
                    <select 
                      defaultValue={staff?.[idx % (staff.length || 1)]?.id || ''}
                      className="w-full text-xs font-semibold p-2 bg-white border border-slate-200 rounded-lg text-slate-800"
                    >
                      <option value="">{isBn ? '-- শিক্ষক নির্বাচন করুন --' : '-- Select Teacher --'}</option>
                      {(staff || []).map(s => (
                        <option key={s.id} value={s.id}>
                          {s.nameBn || s.name} ({s.designationBn || s.designation || 'শিক্ষক'})
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {activeActivity === 'attendance-bill' && (
        <div ref={activitySheetRef} className="flex-1 min-h-0 bg-white rounded-xl border border-slate-200 shadow-2xs flex flex-col overflow-hidden">
          <div className="hidden print:block text-center p-4 border-b-2 border-slate-800">
            <h1 className="text-lg font-bold text-slate-900">{institution?.nameBn || institution?.name}</h1>
            <p className="text-xs text-slate-600">{institution?.addressBn || institution?.address}</p>
            <div className="inline-block mt-1.5 px-4 py-0.5 bg-slate-100 rounded-full border border-slate-400 text-xs font-bold text-slate-900">
              {isBn ? `${currentExam?.nameBn || currentExam?.name} - ${toBengaliNumber(selectedSession)} | প্রত্যবেক্ষক হাজিরা ও সম্মানী ভাতা রেজিস্টার` : `${currentExam?.name} - ${selectedSession} | Invigilator Attendance & Honorarium`}
            </div>
          </div>
          <div className="shrink-0 px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between print:hidden">
            <h4 className="text-xs sm:text-sm font-bold text-slate-900 flex items-center gap-2">
              <Clock className="w-4 h-4 text-rose-600" />
              <span>{isBn ? 'প্রত্যবেক্ষক হাজিরা ও সম্মানী ভাতা রেজিস্টার' : 'Invigilator Attendance & Honorarium'}</span>
            </h4>
            <button
              onClick={() => handleDownloadActivityPdf('Invigilator_Attendance_Bill')}
              disabled={isDownloadingPdf}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white rounded-lg text-xs font-bold cursor-pointer"
            >
              {isDownloadingPdf ? (
                <>
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  <span>{isBn ? 'পিডিএফ তৈরি হচ্ছে...' : 'Generating PDF...'}</span>
                </>
              ) : (
                <>
                  <FileDown className="w-3.5 h-3.5" />
                  <span>{isBn ? 'বিল শিট পিডিএফ' : 'Download PDF'}</span>
                </>
              )}
            </button>
          </div>

          <div className="flex-1 min-h-0 overflow-auto">
            <table className="w-full text-xs text-center border-collapse">
              <thead className="sticky top-0 z-10 shadow-2xs">
                <tr className="bg-slate-100 text-slate-700 font-bold border-b border-slate-200">
                  <th className="p-2 border-r bg-slate-100">{isBn ? 'ক্রমিক' : 'SL'}</th>
                  <th className="p-2 border-r text-left pl-3 bg-slate-100">{isBn ? 'শিক্ষকের নাম ও পদবি' : 'Teacher Name & Designation'}</th>
                  <th className="p-2 border-r bg-slate-100">{isBn ? 'বরাদ্দকৃত কক্ষ' : 'Room'}</th>
                  <th className="p-2 border-r bg-slate-100">{isBn ? 'উপস্থিতি' : 'Attendance'}</th>
                  <th className="p-2 border-r bg-slate-100">{isBn ? 'ডিউটি শিফট' : 'Shift'}</th>
                  <th className="p-2 border-r bg-slate-100">{isBn ? 'সম্মানী হার (টাকা)' : 'Rate (BDT)'}</th>
                  <th className="p-2 bg-slate-100">{isBn ? 'স্বাক্ষর' : 'Signature'}</th>
                </tr>
              </thead>
              <tbody>
                {(staff || []).slice(0, 10).map((s, idx) => (
                  <tr key={s.id} className="border-b border-slate-100 hover:bg-slate-50/80">
                    <td className="p-2 border-r font-mono">{isBn ? toBengaliNumber(idx + 1) : idx + 1}</td>
                    <td className="p-2 border-r text-left pl-3 font-bold text-slate-800">
                      {s.nameBn || s.name}
                      <span className="block text-[10px] font-normal text-slate-500">{s.designationBn || s.designation}</span>
                    </td>
                    <td className="p-2 border-r text-slate-700">{rooms?.[idx % (rooms.length || 1)]?.nameBn || `Room ${101 + idx}`}</td>
                    <td className="p-2 border-r">
                      <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-800 text-[10px] font-bold border border-emerald-200">
                        {isBn ? 'উপস্থিত' : 'Present'}
                      </span>
                    </td>
                    <td className="p-2 border-r text-slate-600">{isBn ? 'সকাল ১০:০০ - ১:০০' : 'Morning'}</td>
                    <td className="p-2 border-r font-mono font-bold text-slate-800">{isBn ? toBengaliNumber(300) : '300'}</td>
                    <td className="p-2 text-slate-300 font-cursive">....................</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {activeActivity === 'script-dispatch' && (
        <div ref={activitySheetRef} className="flex-1 min-h-0 bg-white rounded-xl border border-slate-200 shadow-2xs flex flex-col overflow-hidden">
          <div className="hidden print:block text-center p-4 border-b-2 border-slate-800">
            <h1 className="text-lg font-bold text-slate-900">{institution?.nameBn || institution?.name}</h1>
            <p className="text-xs text-slate-600">{institution?.addressBn || institution?.address}</p>
            <div className="inline-block mt-1.5 px-4 py-0.5 bg-slate-100 rounded-full border border-slate-400 text-xs font-bold text-slate-900">
              {isBn ? `${currentExam?.nameBn || currentExam?.name} - ${toBengaliNumber(selectedSession)} | উত্তরপত্র বিতরণ ও গ্রহণ রেজিস্টার` : `${currentExam?.name} - ${selectedSession} | Answer Script Distribution & Collection Register`}
            </div>
          </div>
          <div className="shrink-0 px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between print:hidden">
            <h4 className="text-xs sm:text-sm font-bold text-slate-900 flex items-center gap-2">
              <FileCheck2 className="w-4 h-4 text-indigo-600" />
              <span>{isBn ? 'উত্তরপত্র বিতরণ ও গ্রহণ রেজিস্টার' : 'Answer Script Distribution & Collection Register'}</span>
            </h4>
            <button
              onClick={() => handleDownloadActivityPdf('Answer_Script_Dispatch_Register')}
              disabled={isDownloadingPdf}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white rounded-lg text-xs font-bold cursor-pointer"
            >
              {isDownloadingPdf ? (
                <>
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  <span>{isBn ? 'পিডিএফ তৈরি হচ্ছে...' : 'Generating PDF...'}</span>
                </>
              ) : (
                <>
                  <FileDown className="w-3.5 h-3.5" />
                  <span>{isBn ? 'রেজিস্টার পিডিএফ' : 'Download PDF'}</span>
                </>
              )}
            </button>
          </div>

          <div className="flex-1 min-h-0 overflow-auto">
            <table className="w-full text-xs text-center border-collapse">
              <thead className="sticky top-0 z-10 shadow-2xs">
                <tr className="bg-slate-100 text-slate-700 font-bold border-b border-slate-200">
                  <th className="p-2 border-r bg-slate-100">{isBn ? 'কক্ষ নম্বর' : 'Room'}</th>
                  <th className="p-2 border-r text-left pl-3 bg-slate-100">{isBn ? 'পরিদর্শক শিক্ষক' : 'Invigilator'}</th>
                  <th className="p-2 border-r bg-slate-100">{isBn ? 'প্রদত্ত মূল খাতা' : 'Main Scripts Issued'}</th>
                  <th className="p-2 border-r bg-slate-100">{isBn ? 'ব্যবহৃত খাতা' : 'Used Scripts'}</th>
                  <th className="p-2 border-r bg-slate-100">{isBn ? 'অতিরিক্ত খাতা' : 'Extra Sheets'}</th>
                  <th className="p-2 border-r bg-slate-100">{isBn ? 'অব্যবহৃত ফেরত' : 'Unused Returned'}</th>
                  <th className="p-2 bg-slate-100">{isBn ? 'জমাদানকারীর স্বাক্ষর' : 'Receiver Sign'}</th>
                </tr>
              </thead>
              <tbody>
                {(rooms || []).map((r, idx) => (
                  <tr key={r.id} className="border-b border-slate-100 hover:bg-slate-50/80">
                    <td className="p-2 border-r font-bold text-slate-800">{r.nameBn || r.name}</td>
                    <td className="p-2 border-r text-left pl-3 text-slate-700">{staff?.[idx % (staff.length || 1)]?.nameBn || 'শিক্ষক'}</td>
                    <td className="p-2 border-r font-mono">{isBn ? toBengaliNumber(r.capacity) : r.capacity}</td>
                    <td className="p-2 border-r font-mono text-emerald-700 font-bold">{isBn ? toBengaliNumber(r.capacity - 2) : r.capacity - 2}</td>
                    <td className="p-2 border-r font-mono text-indigo-700">{isBn ? toBengaliNumber(5) : 5}</td>
                    <td className="p-2 border-r font-mono text-slate-500">{isBn ? toBengaliNumber(2) : 2}</td>
                    <td className="p-2 text-slate-300">....................</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {activeActivity === 'logistics' && (
        <div className="flex-1 min-h-0 bg-white rounded-xl border border-slate-200 shadow-2xs flex flex-col overflow-hidden">
          <div className="shrink-0 px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
            <h4 className="text-xs sm:text-sm font-bold text-slate-900 flex items-center gap-2">
              <Package className="w-4 h-4 text-slate-700" />
              <span>{isBn ? 'পরীক্ষা সরঞ্জাম ও লজিস্টিক চেকলিস্ট' : 'Examination Supplies & Logistics'}</span>
            </h4>
          </div>

          <div className="flex-1 min-h-0 overflow-auto p-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3 text-xs">
              <div className="p-4 rounded-xl border border-slate-200 bg-slate-50 space-y-2">
                <span className="font-bold text-slate-800 block">{isBn ? 'মূল উত্তরপত্র' : 'Main Answer Scripts'}</span>
                <div className="text-lg font-extrabold text-indigo-900">{isBn ? toBengaliNumber(1250) : '1,250'} {isBn ? 'টি' : 'Pcs'}</div>
                <span className="text-[10px] text-emerald-700 font-bold block">✓ {isBn ? 'স্টকে পর্যাপ্ত আছে' : 'In Stock'}</span>
              </div>

              <div className="p-4 rounded-xl border border-slate-200 bg-slate-50 space-y-2">
                <span className="font-bold text-slate-800 block">{isBn ? 'অতিরিক্ত উত্তরপত্র' : 'Extra Sheets'}</span>
                <div className="text-lg font-extrabold text-indigo-900">{isBn ? toBengaliNumber(800) : '800'} {isBn ? 'টি' : 'Pcs'}</div>
                <span className="text-[10px] text-emerald-700 font-bold block">✓ {isBn ? 'স্টকে পর্যাপ্ত আছে' : 'In Stock'}</span>
              </div>

              <div className="p-4 rounded-xl border border-slate-200 bg-slate-50 space-y-2">
                <span className="font-bold text-slate-800 block">{isBn ? 'প্রশ্ন প্যাকেট ও খাম' : 'Question Envelopes'}</span>
                <div className="text-lg font-extrabold text-indigo-900">{isBn ? toBengaliNumber(45) : '45'} {isBn ? 'টি' : 'Pcs'}</div>
                <span className="text-[10px] text-emerald-700 font-bold block">✓ {isBn ? 'সিলগালা সম্পন্ন' : 'Sealed'}</span>
              </div>

              <div className="p-4 rounded-xl border border-slate-200 bg-slate-50 space-y-2">
                <span className="font-bold text-slate-800 block">{isBn ? 'স্টেশনারি ও সিল মোহর' : 'Seals & Stationery'}</span>
                <div className="text-lg font-extrabold text-indigo-900">{isBn ? toBengaliNumber(15) : '15'} {isBn ? 'সেট' : 'Sets'}</div>
                <span className="text-[10px] text-emerald-700 font-bold block">✓ {isBn ? 'কক্ষ প্রস্তুত' : 'Ready'}</span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 3. Fitted 3x3 Desktop Operations Launcher Grid (Visible when no sub-activity is open) */}
      {activeActivity === 'none' && (
        <div className="flex-1 min-h-0 overflow-y-auto pr-0.5">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 h-full content-start">
            {activities.map((act) => {
              const Icon = act.icon;
              return (
                <button
                  key={act.id}
                  onClick={() => setActiveActivity(act.id)}
                  type="button"
                  className="group p-4 bg-white hover:bg-indigo-50/30 rounded-xl border border-slate-200 shadow-2xs hover:shadow-sm hover:border-indigo-300 transition-all text-left flex flex-col justify-between cursor-pointer"
                >
                  <div>
                    <div className="flex items-center justify-between mb-2">
                      <div className={`w-9 h-9 rounded-lg bg-linear-to-br ${act.accent} text-white flex items-center justify-center shadow-2xs group-hover:scale-105 transition-transform`}>
                        <Icon className="w-4 h-4" />
                      </div>
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 border border-slate-200 group-hover:bg-indigo-50 group-hover:text-indigo-700 group-hover:border-indigo-200 transition-colors">
                        {act.badge}
                      </span>
                    </div>

                    <h4 className="font-bold text-xs sm:text-sm text-slate-900 group-hover:text-indigo-700 transition-colors mb-1">
                      {isBn ? act.nameBn : act.nameEn}
                    </h4>
                    <p className="text-[11px] text-slate-500 leading-snug line-clamp-2">
                      {act.descBn}
                    </p>
                  </div>

                  <div className="pt-2.5 mt-2 border-t border-slate-100 flex items-center justify-between text-[11px] font-bold text-slate-400 group-hover:text-indigo-600 transition-colors">
                    <span>{isBn ? 'ওয়ার্কস্পেস খুলুন' : 'Open Workspace'}</span>
                    <span>→</span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
