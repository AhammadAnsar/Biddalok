import React, { useMemo, useState } from 'react';
import { AlertCircle, Building2, CheckCircle2, Loader2, X } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import { useAuthStore } from '../../store/useAuthStore';
import { hasRolePermission } from '../../security/permissions';
import {
  INSTITUTION_TYPE_CATALOG,
  getInstitutionProfile,
  getSubtypesForInstitutionType,
  inferLegacyInstitutionProfile,
  needsInstitutionProfileConfirmation
} from '../../constants/institutionProfiles';
import { InstitutionSubtype, InstitutionType } from '../../types';
import { toast } from '../../utils/toast';

/**
 * Non-blocking one-time confirmation banner for legacy Biddalok installations
 * whose Institution Type & Subtype were not previously confirmed durably.
 * - Renders ONLY after authentication AND authoritative DB hydration complete.
 * - Renders ONLY for roles authorized with `institution:edit_settings`.
 * - Awaits durable persistence + read-back verification before hiding banner.
 * - Preserves 100% of existing data and NEVER seeds classes or reruns onboarding.
 */
export const InstitutionProfileConfirmBanner: React.FC = () => {
  const institution = useAppStore((s) => s.institution);
  const language = useAppStore((s) => s.language);
  const isAuthoritativeHydrated = useAppStore((s) => s.isAuthoritativeHydrated);
  const confirmInstitutionProfile = useAppStore((s) => s.confirmInstitutionProfile);

  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const activeRole = useAuthStore((s) => s.activeRole);
  const currentUser = useAuthStore((s) => s.currentUser);

  const isBn = language === 'bn';
  const canConfirm =
    isAuthenticated &&
    Boolean(activeRole) &&
    hasRolePermission(activeRole, 'institution:edit_settings', currentUser?.allowedModules);

  const shouldShow =
    canConfirm && isAuthoritativeHydrated && needsInstitutionProfileConfirmation(institution);
  const inferred = useMemo(() => inferLegacyInstitutionProfile(institution), [institution]);

  const [dismissed, setDismissed] = useState(false);
  const [selectedType, setSelectedType] = useState<InstitutionType>(inferred.type);
  const [selectedSubtype, setSelectedSubtype] = useState<InstitutionSubtype>(inferred.subtype);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  if (!shouldShow || dismissed) return null;

  const subtypes = getSubtypesForInstitutionType(selectedType);
  const activeProfile = getInstitutionProfile(selectedType, selectedSubtype);

  const handleTypeChange = (nextType: InstitutionType) => {
    setSelectedType(nextType);
    setErrorMsg(null);
    const nextSubtypes = getSubtypesForInstitutionType(nextType);
    if (nextSubtypes.length > 0 && !nextSubtypes.some((s) => s.subtype === selectedSubtype)) {
      setSelectedSubtype(nextSubtypes[0].subtype);
    }
  };

  const handleConfirm = async () => {
    if (submitting) return;
    setSubmitting(true);
    setErrorMsg(null);
    try {
      await confirmInstitutionProfile(selectedType, selectedSubtype);
      toast.success(
        isBn
          ? 'প্রতিষ্ঠানের ধরন ও উপধরন স্থায়ীভাবে নিশ্চিত করা হয়েছে।'
          : 'Institution type and subtype confirmed and saved.'
      );
    } catch (err: any) {
      const msg =
        err?.message ||
        (isBn
          ? 'ডাটাবেজে সংরক্ষণ করা যায়নি। অনুগ্রহ করে পুনরায় চেষ্টা করুন।'
          : 'Could not save confirmation to database. Please retry.');
      setErrorMsg(msg);
      toast.error(msg);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      data-testid="institution-profile-confirm-banner"
      className="mx-3 mt-2 mb-1 px-4 py-2.5 rounded-xl bg-amber-50 border border-amber-200/90 text-slate-800 flex flex-col gap-2 print:hidden"
    >
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
        <div className="flex items-start gap-2.5 min-w-0">
          <Building2 className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
          <div className="text-xs leading-snug">
            <p className="font-bold text-amber-950">
              {isBn
                ? 'প্রতিষ্ঠানের ধরন ও উপধরন নিশ্চিত করুন (এককালীন)'
                : 'Confirm Institution Type & Subtype (One-time)'}
            </p>
            <p className="text-[11px] text-amber-900/80">
              {isBn
                ? `আপনার বিদ্যমান কোনো ডাটা পরিবর্তিত হবে না। নির্বাচিত প্রোফাইল: ${activeProfile.typeLabelBn} (${activeProfile.subtypeLabelBn})`
                : `Your existing data will remain untouched. Selected profile: ${activeProfile.typeLabelEn} (${activeProfile.subtypeLabelEn})`}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <select
            aria-label={isBn ? 'প্রতিষ্ঠানের ধরন' : 'Institution Type'}
            value={selectedType}
            disabled={submitting}
            onChange={(e) => handleTypeChange(e.target.value as InstitutionType)}
            className="text-xs font-semibold bg-white border border-amber-300 rounded-lg px-2.5 py-1.5 text-slate-800 disabled:opacity-60"
          >
            {INSTITUTION_TYPE_CATALOG.map((item) => (
              <option key={item.type} value={item.type}>
                {isBn ? item.labelBn : item.labelEn}
              </option>
            ))}
          </select>

          <select
            aria-label={isBn ? 'উপধরন' : 'Subtype'}
            value={selectedSubtype}
            disabled={submitting}
            onChange={(e) => {
              setSelectedSubtype(e.target.value as InstitutionSubtype);
              setErrorMsg(null);
            }}
            className="text-xs font-semibold bg-white border border-amber-300 rounded-lg px-2.5 py-1.5 text-slate-800 disabled:opacity-60"
          >
            {subtypes.map((st) => (
              <option key={st.subtype} value={st.subtype}>
                {isBn ? st.labelBn : st.labelEn}
              </option>
            ))}
          </select>

          <button
            type="button"
            disabled={submitting}
            onClick={handleConfirm}
            className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 disabled:opacity-60 text-white text-xs font-bold inline-flex items-center gap-1 cursor-pointer transition-colors"
          >
            {submitting ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <CheckCircle2 className="w-3.5 h-3.5" />
            )}
            <span>
              {submitting
                ? isBn ? 'সংরক্ষণ হচ্ছে...' : 'Saving...'
                : errorMsg
                ? isBn ? 'পুনরায় চেষ্টা করুন' : 'Retry'
                : isBn ? 'নিশ্চিত করুন' : 'Confirm'}
            </span>
          </button>

          <button
            type="button"
            disabled={submitting}
            onClick={() => setDismissed(true)}
            aria-label={isBn ? 'পরে করব' : 'Remind later'}
            className="p-1.5 rounded-lg text-amber-800 hover:bg-amber-100 cursor-pointer disabled:opacity-40"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {errorMsg && (
        <div role="alert" className="flex items-center gap-1.5 text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-2.5 py-1.5">
          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}
    </div>
  );
};
