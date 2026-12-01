import React, { useState } from 'react';
import { SubModuleGrid } from '../components/SubModuleGrid';
import { getModulesByCategory } from '../data/capabilityRegistry';
import { FinancialTransactionsLedger } from '../components/finance/FinancialTransactionsLedger';
import { FinanceDashboardWidget } from '../components/finance/FinanceDashboardWidget';
import { FileText, LayoutGrid, DollarSign, Zap } from 'lucide-react';

const Finance: React.FC = () => {
  const [activeTab, setActiveTab] = useState<'ledger' | 'modules'>('ledger');

  return (
    <div className="space-y-6">
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-white p-5 sm:p-6 rounded-2xl border border-slate-200/90 shadow-xs">
        <div className="space-y-1">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center font-bold shrink-0">
              <DollarSign className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">
                অর্থ ও হিসাব ব্যবস্থাপনা (Finance & Accounts)
              </h1>
              <p className="text-xs text-slate-500 mt-0.5">
                ফি কালেকশন, দৈনিক আয়-ব্যয়, ডিজিটাল ভাউচার খতিয়ান এবং আর্থিক প্রতিবেদন।
              </p>
            </div>
          </div>
        </div>

        {/* View Switcher Tabs */}
        <div className="flex items-center bg-slate-100/80 p-1 rounded-xl border border-slate-200/60 self-start sm:self-auto shrink-0">
          <button
            onClick={() => setActiveTab('ledger')}
            className={`flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-bold transition-all cursor-pointer ${
              activeTab === 'ledger'
                ? 'bg-white text-indigo-700 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <FileText className="w-4 h-4" />
            <span>লেনদেন ও ভাউচার লেজার</span>
          </button>

          <button
            onClick={() => setActiveTab('modules')}
            className={`flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-bold transition-all cursor-pointer ${
              activeTab === 'modules'
                ? 'bg-white text-indigo-700 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <LayoutGrid className="w-4 h-4" />
            <span>সকল সাব-মডিউল ({getModulesByCategory('finance').length})</span>
          </button>
        </div>
      </div>

      {/* Financial Summary KPIs */}
      <FinanceDashboardWidget />

      {/* Main Content Area */}
      {activeTab === 'ledger' ? (
        <FinancialTransactionsLedger />
      ) : (
        <SubModuleGrid
          titleEn="Finance & Accounts Modules"
          titleBn="অর্থ ও হিসাব মডিউলসমূহ"
          descriptionEn="Select a sub-module to manage specific financial activities."
          descriptionBn="নির্দিষ্ট আর্থিক কার্যক্রম পরিচালনা করতে নিচের সাব-মডিউল নির্বাচন করুন।"
          modules={getModulesByCategory('finance')}
        />
      )}
    </div>
  );
};

export default Finance;
