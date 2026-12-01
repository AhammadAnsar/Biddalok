import React, { useState, useMemo, useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import { 
  GraduationCap,
  Award, 
  FileText, 
  BarChart3, 
  Settings2, 
  Layers, 
  FileSpreadsheet, 
  ClipboardList,
  Sparkles,
  Calendar,
  CheckCircle2
} from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import { InternalExamOverview } from '../../components/exam/internal/InternalExamOverview';
import { InternalExamSettings } from '../../components/exam/internal/InternalExamSettings';
import { InternalExamActivities } from '../../components/exam/internal/InternalExamActivities';
import { InternalResultProcessing } from '../../components/exam/internal/InternalResultProcessing';
import { InternalExamReports } from '../../components/exam/internal/InternalExamReports';
import { PublicExamModule } from '../../components/exam/public/PublicExamModule';
import { OtherExamModule } from '../../components/exam/other/OtherExamModule';
import { toBengaliNumber } from '../../utils/bengaliUtils';

// 3 Top-Level Examination Sub-Modules
export type ExamSubModule = 'internal' | 'public' | 'other';

// 5 Tabs under 'অভ্যন্তরীণ পরীক্ষা' (Internal Examination)
export type InternalTabId = 'overview' | 'settings' | 'activities' | 'processing' | 'reports';

interface SubModuleItem {
  id: ExamSubModule;
  labelBn: string;
  labelEn: string;
  icon: React.ComponentType<{ className?: string }>;
  badgeBn: string;
}

const SUB_MODULES: SubModuleItem[] = [
  { 
    id: 'internal', 
    labelBn: 'অভ্যন্তরীণ পরীক্ষা', 
    labelEn: 'Internal Exam', 
    icon: GraduationCap,
    badgeBn: 'প্রাতিষ্ঠানিক'
  },
  { 
    id: 'public', 
    labelBn: 'পাবলিক পরীক্ষা', 
    labelEn: 'Public Exam', 
    icon: Award,
    badgeBn: 'বোর্ড পরীক্ষা'
  },
  { 
    id: 'other', 
    labelBn: 'অন্যান্য পরীক্ষা', 
    labelEn: 'Other Exams', 
    icon: FileText,
    badgeBn: 'মডেল ও বৃত্তি'
  },
];

interface InternalTabItem {
  id: InternalTabId;
  labelBn: string;
  labelEn: string;
  icon: React.ComponentType<{ className?: string }>;
}

const INTERNAL_TABS: InternalTabItem[] = [
  { id: 'overview', labelBn: 'ওভারভিউ', labelEn: 'Overview', icon: BarChart3 },
  { id: 'settings', labelBn: 'পরীক্ষা সেটিং', labelEn: 'Exam Settings', icon: Settings2 },
  { id: 'activities', labelBn: 'পরীক্ষা কার্যক্রম', labelEn: 'Exam Activities', icon: Layers },
  { id: 'processing', labelBn: 'ফলাফল প্রক্রিয়াকরণ', labelEn: 'Result Processing', icon: FileSpreadsheet },
  { id: 'reports', labelBn: 'রিপোর্ট', labelEn: 'Reports', icon: ClipboardList },
];

export const ExamHome: React.FC = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  
  const rawSubmodule = searchParams.get('submodule') as ExamSubModule;
  const rawTab = searchParams.get('tab');

  // Resolve Submodule
  const initialSubmodule: ExamSubModule = 
    rawSubmodule === 'public' || rawSubmodule === 'other' || rawSubmodule === 'internal'
      ? rawSubmodule
      : 'internal';

  // Resolve Internal Tab with backward compatibility
  const resolveTab = (tabStr: string | null): InternalTabId => {
    if (!tabStr) return 'overview';
    if (tabStr === 'overview' || tabStr === 'settings' || tabStr === 'activities' || tabStr === 'processing' || tabStr === 'reports') {
      return tabStr as InternalTabId;
    }
    // Backward compatibility redirects
    if (tabStr === 'results') return 'processing';
    if (tabStr === 'routine' || tabStr === 'admit-card' || tabStr === 'seat-planning') return 'activities';
    if (tabStr === 'certificates') return 'reports';
    return 'overview';
  };

  const [activeSubModule, setActiveSubModule] = useState<ExamSubModule>(initialSubmodule);
  const [activeInternalTab, setActiveInternalTab] = useState<InternalTabId>(resolveTab(rawTab));
  const [visitedTabs, setVisitedTabs] = useState<Record<string, boolean>>({
    [`${initialSubmodule}:${resolveTab(rawTab)}`]: true,
    [initialSubmodule]: true,
  });

  // Sync with URL search params
  useEffect(() => {
    if (rawSubmodule && (rawSubmodule === 'internal' || rawSubmodule === 'public' || rawSubmodule === 'other')) {
      if (rawSubmodule !== activeSubModule) {
        setActiveSubModule(rawSubmodule);
      }
      setVisitedTabs(prev => ({ ...prev, [rawSubmodule]: true }));
    }
    if (rawTab) {
      const resolved = resolveTab(rawTab);
      if (resolved !== activeInternalTab) {
        setActiveInternalTab(resolved);
      }
      setVisitedTabs(prev => ({ ...prev, [`internal:${resolved}`]: true }));
    }
  }, [rawSubmodule, rawTab]);

  const handleSubModuleChange = (newSub: ExamSubModule) => {
    setActiveSubModule(newSub);
    setVisitedTabs(prev => ({
      ...prev,
      [newSub]: true,
      ...(newSub === 'internal' ? { [`internal:${activeInternalTab}`]: true } : {}),
    }));
    setSearchParams({ 
      submodule: newSub, 
      ...(newSub === 'internal' ? { tab: activeInternalTab } : {}) 
    });
  };

  const handleInternalTabChange = (newTab: InternalTabId) => {
    setActiveInternalTab(newTab);
    setVisitedTabs(prev => ({ ...prev, [`internal:${newTab}`]: true }));
    setSearchParams({ submodule: 'internal', tab: newTab });
  };

  const { 
    language, 
    examTerms, 
    academicSessions 
  } = useAppStore();

  const isBn = language === 'bn';

  // Shared Global Context (Session & Active Exam)
  const defaultSession = academicSessions?.find(s => s.isDefault)?.name || academicSessions?.[0]?.name || '2026';
  const [selectedSession, setSelectedSession] = useState<string>(defaultSession);

  const defaultExamId = examTerms?.find(t => t.isDefault)?.id || examTerms?.[0]?.id || 'term_1';
  const [selectedExamId, setSelectedExamId] = useState<string>(defaultExamId);

  // Active exam object
  const currentExamObj = useMemo(() => {
    return (examTerms || []).find(t => t.id === selectedExamId) || examTerms?.[0];
  }, [examTerms, selectedExamId]);

  const activeSubModuleObj = SUB_MODULES.find(s => s.id === activeSubModule) || SUB_MODULES[0];
  const activeInternalTabObj = INTERNAL_TABS.find(t => t.id === activeInternalTab) || INTERNAL_TABS[0];

  return (
    <div className="h-[calc(100dvh-9.5rem)] lg:h-[calc(100dvh-7.5rem)] flex flex-col gap-2 overflow-hidden print:h-auto print:overflow-visible print:block">
      {/* 1. Unified Exam Module Command Toolbar */}
      <div className="shrink-0 bg-white px-3 py-2 rounded-xl border border-slate-200 shadow-2xs flex flex-col gap-2 print:hidden">
        {/* Top Row: Module Identity + Global Context Selectors + Sub-Module Switcher */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          {/* Left: Title & Global Context Selectors */}
          <div className="flex flex-wrap items-center gap-2 sm:gap-3">
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-lg bg-indigo-50 text-indigo-700 flex items-center justify-center shrink-0 border border-indigo-100">
                <GraduationCap className="w-4 h-4" />
              </div>
              <h1 className="text-sm sm:text-base font-bold text-slate-900 tracking-tight whitespace-nowrap">
                {isBn ? 'পরীক্ষা ব্যবস্থাপনা' : 'Exam Management'}
              </h1>
            </div>

            <div className="h-4 w-px bg-slate-200 hidden sm:block" />

            {/* Global Context Controls (Session & Active Exam) */}
            <div className="flex flex-wrap items-center gap-1.5">
              {/* Session Selector */}
              <div className="flex items-center bg-slate-50 border border-slate-200 rounded-lg px-2 py-1 gap-1.5">
                <Calendar className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                <span className="text-[11px] font-semibold text-slate-500 hidden md:inline">
                  {isBn ? 'শিক্ষাবর্ষ:' : 'Session:'}
                </span>
                <select
                  value={selectedSession}
                  onChange={(e) => setSelectedSession(e.target.value)}
                  aria-label={isBn ? 'শিক্ষাবর্ষ নির্বাচন' : 'Select Session'}
                  className="bg-transparent text-xs font-bold text-slate-800 focus:outline-none cursor-pointer pr-1"
                >
                  {(academicSessions || []).map((s) => (
                    <option key={s.id} value={s.name}>
                      {isBn ? toBengaliNumber(s.name) : s.name}
                    </option>
                  ))}
                  {(!academicSessions || academicSessions.length === 0) && (
                    <option value="2026">{isBn ? '২০২৬' : '2026'}</option>
                  )}
                </select>
              </div>

              {/* Active Exam Selector (Visible in Internal Exam Submodule) */}
              {activeSubModule === 'internal' && (
                <div className="flex items-center bg-indigo-50/70 border border-indigo-200/80 rounded-lg px-2 py-1 gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                  <span className="text-[11px] font-semibold text-indigo-700 hidden md:inline">
                    {isBn ? 'পরীক্ষা:' : 'Exam:'}
                  </span>
                  <select
                    value={selectedExamId}
                    onChange={(e) => setSelectedExamId(e.target.value)}
                    aria-label={isBn ? 'পরীক্ষা নির্বাচন' : 'Select Examination'}
                    className="bg-transparent text-xs font-bold text-indigo-950 focus:outline-none cursor-pointer max-w-[180px] sm:max-w-[220px] truncate"
                  >
                    {(examTerms || []).map((term) => (
                      <option key={term.id} value={term.id}>
                        {isBn ? term.nameBn || term.name : term.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>
          </div>

          {/* Right: 3 Top Sub-Modules Switcher */}
          <div className="bg-slate-100 p-0.5 rounded-lg flex items-center gap-0.5 border border-slate-200 overflow-x-auto max-w-full">
            {SUB_MODULES.map((sub) => {
              const Icon = sub.icon;
              const isActive = activeSubModule === sub.id;

              return (
                <button
                  key={sub.id}
                  onClick={() => handleSubModuleChange(sub.id)}
                  className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-bold transition-all whitespace-nowrap ${
                    isActive
                      ? 'bg-white text-indigo-700 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900 hover:bg-white/60'
                  }`}
                >
                  <Icon className={`w-3.5 h-3.5 shrink-0 ${isActive ? 'text-indigo-600' : 'text-slate-500'}`} />
                  <span>{isBn ? sub.labelBn : sub.labelEn}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Bottom Row: Internal Exam 5-Stage Workflow Tabs */}
        {activeSubModule === 'internal' && (
          <div className="bg-slate-100/80 p-1 rounded-lg flex items-center overflow-x-auto no-scrollbar gap-1 border border-slate-200/80">
            {INTERNAL_TABS.map((tab, idx) => {
              const Icon = tab.icon;
              const isActive = activeInternalTab === tab.id;

              return (
                <button
                  key={tab.id}
                  onClick={() => handleInternalTabChange(tab.id)}
                  className={`flex-1 min-w-max flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-bold transition-all ${
                    isActive 
                      ? 'bg-white text-indigo-700 shadow-2xs border border-indigo-100' 
                      : 'text-slate-600 hover:text-slate-900 hover:bg-white/50'
                  }`}
                >
                  <span className={`w-4 h-4 rounded-full text-[10px] flex items-center justify-center font-extrabold shrink-0 ${
                    isActive ? 'bg-indigo-600 text-white' : 'bg-slate-200 text-slate-600'
                  }`}>
                    {isBn ? toBengaliNumber(idx + 1) : idx + 1}
                  </span>
                  <Icon className={`w-3.5 h-3.5 shrink-0 ${isActive ? 'text-indigo-600' : 'text-slate-500'}`} />
                  <span>{isBn ? tab.labelBn : tab.labelEn}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* 2. Active Workspace Panel (Zero Outer Scroll; State-Preserving Mounted Panels) */}
      <div className="flex-1 min-h-0 flex flex-col overflow-hidden print:h-auto print:overflow-visible print:block">
        {/* Internal Examination Submodule Panels */}
        <div className={activeSubModule === 'internal' ? 'flex-1 min-h-0 flex flex-col overflow-hidden print:h-auto print:overflow-visible print:block' : 'hidden'}>
          {visitedTabs['internal:overview'] && (
            <div className={activeInternalTab === 'overview' ? 'flex-1 min-h-0 flex flex-col overflow-hidden print:h-auto print:overflow-visible print:block' : 'hidden'}>
              <InternalExamOverview
                selectedSession={selectedSession}
                setSelectedSession={setSelectedSession}
                selectedExamId={selectedExamId}
                setSelectedExamId={setSelectedExamId}
              />
            </div>
          )}

          {visitedTabs['internal:settings'] && (
            <div className={activeInternalTab === 'settings' ? 'flex-1 min-h-0 flex flex-col overflow-hidden print:h-auto print:overflow-visible print:block' : 'hidden'}>
              <InternalExamSettings />
            </div>
          )}

          {visitedTabs['internal:activities'] && (
            <div className={activeInternalTab === 'activities' ? 'flex-1 min-h-0 flex flex-col overflow-hidden print:h-auto print:overflow-visible print:block' : 'hidden'}>
              <InternalExamActivities
                selectedSession={selectedSession}
                selectedExamId={selectedExamId}
              />
            </div>
          )}

          {visitedTabs['internal:processing'] && (
            <div className={activeInternalTab === 'processing' ? 'flex-1 min-h-0 flex flex-col overflow-hidden print:h-auto print:overflow-visible print:block' : 'hidden'}>
              <InternalResultProcessing
                selectedSession={selectedSession}
                selectedExamId={selectedExamId}
              />
            </div>
          )}

          {visitedTabs['internal:reports'] && (
            <div className={activeInternalTab === 'reports' ? 'flex-1 min-h-0 flex flex-col overflow-hidden print:h-auto print:overflow-visible print:block' : 'hidden'}>
              <InternalExamReports
                selectedSession={selectedSession}
                selectedExamId={selectedExamId}
              />
            </div>
          )}
        </div>

        {/* Public Exam Sub-Module */}
        {visitedTabs['public'] && (
          <div className={activeSubModule === 'public' ? 'flex-1 min-h-0 flex flex-col overflow-hidden print:h-auto print:overflow-visible print:block' : 'hidden'}>
            <PublicExamModule />
          </div>
        )}

        {/* Other Exam Sub-Module */}
        {visitedTabs['other'] && (
          <div className={activeSubModule === 'other' ? 'flex-1 min-h-0 flex flex-col overflow-hidden print:h-auto print:overflow-visible print:block' : 'hidden'}>
            <OtherExamModule />
          </div>
        )}
      </div>

      {/* 3. Contextual Workspace Status Footer */}
      <div className="shrink-0 bg-white px-3 py-1 rounded-lg border border-slate-200/80 flex items-center justify-between gap-2 text-[11px] text-slate-500 print:hidden">
        <div className="flex items-center gap-2 truncate">
          <span className="font-semibold text-slate-700">
            {isBn ? activeSubModuleObj.labelBn : activeSubModuleObj.labelEn}
          </span>
          {activeSubModule === 'internal' && (
            <>
              <span>›</span>
              <span className="font-bold text-indigo-700">
                {isBn ? activeInternalTabObj.labelBn : activeInternalTabObj.labelEn}
              </span>
              {currentExamObj && (
                <>
                  <span className="text-slate-300">|</span>
                  <span className="text-slate-600 font-medium truncate">
                    {isBn ? currentExamObj.nameBn || currentExamObj.name : currentExamObj.name} ({isBn ? toBengaliNumber(selectedSession) : selectedSession})
                  </span>
                </>
              )}
            </>
          )}
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
          <span className="hidden sm:inline font-medium text-slate-600">
            {isBn ? 'লাইভ ওয়ার্কস্পেস সিঙ্ক সক্রিয়' : 'Live Workspace Sync Active'}
          </span>
        </div>
      </div>
    </div>
  );
};

export default ExamHome;
