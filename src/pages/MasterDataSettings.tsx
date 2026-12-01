import React from 'react';
import { Link } from 'react-router-dom';
import { Building2, MapPin, Layers } from 'lucide-react';
import { MasterDataSettings as MasterDataComponent } from '../components/MasterDataSettings';
import { useAppStore } from '../store/useAppStore';

export const MasterDataSettingsPage: React.FC = () => {
  const language = useAppStore(state => state.language);
  const isBn = language === 'bn';

  return (
    <div className="space-y-6">
      {/* Sub Navigation Bar for Institution Modules */}
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 pb-2">
        <Link
          to="/institution/settings"
          className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold bg-white text-slate-700 hover:text-indigo-600 border border-slate-200 hover:border-indigo-300 transition-colors shadow-2xs"
        >
          <Building2 className="w-4 h-4 text-blue-600" />
          <span>{isBn ? 'প্রতিষ্ঠানের তথ্য' : 'Institute Info'}</span>
        </Link>
        <Link
          to="/institution/address"
          className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold bg-white text-slate-700 hover:text-indigo-600 border border-slate-200 hover:border-indigo-300 transition-colors shadow-2xs"
        >
          <MapPin className="w-4 h-4 text-emerald-600" />
          <span>{isBn ? 'ঠিকানা ও লোকেশন ডাটা' : 'Address & Location'}</span>
        </Link>
        <Link
          to="/institution/master-data"
          className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold bg-indigo-600 text-white shadow-sm"
        >
          <Layers className="w-4 h-4" />
          <span>{isBn ? 'মাস্টার ডেটা সেটিংস' : 'Master Data Settings'}</span>
        </Link>
      </div>

      <MasterDataComponent />
    </div>
  );
};

export default MasterDataSettingsPage;
