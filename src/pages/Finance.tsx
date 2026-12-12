import React, { useState } from 'react';
import { SubModuleGrid } from '../components/SubModuleGrid';
import { getModulesByCategory } from '../data/capabilityRegistry';
import { FinancialTransactionsLedger } from '../components/finance/FinancialTransactionsLedger';
import { FinanceDashboardWidget } from '../components/finance/FinanceDashboardWidget';
import { ModulePageHeader } from '../components/common/ModulePageHeader';
import { useAppStore } from '../store/useAppStore';
import { FileText, LayoutGrid, DollarSign } from 'lucide-react';

const Finance: React.FC = () => {
  const [activeTab, setActiveTab] = useState<'ledger' | 'modules'>('ledger');
  const isBn = useAppStore((s) => s.language === 'bn');
  const financeModules = getModulesByCategory('finance');

  return (
    <div className="space-y-5">
      <ModulePageHeader
        icon={<DollarSign className="w-5 h-5 text-indigo-600" />}
        title={isBn ? 'অর্থ ও হিসাব ব্যবস্থাপনা' : 'Finance & Accounts'}
        subtitle={
          isBn
            ? 'ফি কালেকশন, দৈনিক আয়-ব্যয়, ডিজিটাল ভাউচার খতিয়ান ও আর্থিক প্রতিবেদন।'
            : 'Fee collection, daily income-expense ledger, vouchers and financial reports.'
        }
        actions={
          <div className="flex items-center bg-slate-100 p-1 rounded-xl border border-slate-200/70 overflow-x-auto no-scrollbar scroll-touch max-w-full">
            <button
              type="button"
              onClick={() => setActiveTab('ledger')}
              className={`flex items-center gap-1.5 px-3 sm:px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === 'ledger'
                  ? 'bg-white text-indigo-700 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <FileText className="w-3.5 h-3.5 shrink-0" />
              <span>{isBn ? 'লেনদেন ও ভাউচার লেজার' : 'Transactions Ledger'}</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('modules')}
              className={`flex items-center gap-1.5 px-3 sm:px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === 'modules'
                  ? 'bg-white text-indigo-700 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <LayoutGrid className="w-3.5 h-3.5 shrink-0" />
              <span>{isBn ? `সাব-মডিউল (${financeModules.length})` : `Sub-Modules (${financeModules.length})`}</span>
            </button>
          </div>
        }
      />

      {/* Financial Summary KPIs */}
      <FinanceDashboardWidget />

      {/* Main Content Area */}
      {activeTab === 'ledger' ? (
        <FinancialTransactionsLedger />
      ) : (
        <SubModuleGrid
          hideHeader
          titleEn="Finance & Accounts Modules"
          titleBn="অর্থ ও হিসাব মডিউলসমূহ"
          descriptionEn="Select a sub-module to manage specific financial activities."
          descriptionBn="নির্দিষ্ট আর্থিক কার্যক্রম পরিচালনা করতে নিচের সাব-মডিউল নির্বাচন করুন।"
          modules={financeModules}
        />
      )}
    </div>
  );
};

export default Finance;
