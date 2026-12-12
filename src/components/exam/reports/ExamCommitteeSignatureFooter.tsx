import React from 'react';
import { CommitteeSignatory } from '../../../utils/examReportUtils';
import { toBengaliNumber } from '../../../utils/bengaliUtils';

interface ExamCommitteeSignatureFooterProps {
  signatories: CommitteeSignatory[];
  showAutoSignature?: boolean;
  pageNumber?: number;
  totalPages?: number;
  isBn: boolean;
  compact?: boolean;
}

/**
 * Reusable Examination Committee Signature & Pagination Footer.
 * Renders database-driven committee members on every page with optional
 * auto-signature (strictly OFF by default).
 */
export const ExamCommitteeSignatureFooter: React.FC<ExamCommitteeSignatureFooterProps> = ({
  signatories,
  showAutoSignature = false,
  pageNumber,
  totalPages,
  isBn,
  compact = false
}) => {
  const colsClass =
    signatories.length <= 2
      ? 'grid-cols-2'
      : signatories.length === 3
      ? 'grid-cols-3'
      : 'grid-cols-4';

  return (
    <div className={`mt-auto ${compact ? 'pt-5' : 'pt-8'} text-slate-800`}>
      <div className={`grid ${colsClass} gap-4 text-center items-end`}>
        {signatories.map((sig) => (
          <div key={sig.id} className="flex flex-col items-center justify-end">
            <div className={`${compact ? 'h-8' : 'h-10'} flex items-end justify-center mb-0.5`}>
              {showAutoSignature && sig.signatureUrl ? (
                <img
                  src={sig.signatureUrl}
                  alt=""
                  className={`${compact ? 'max-h-7' : 'max-h-9'} max-w-[130px] object-contain`}
                />
              ) : null}
            </div>
            <div className="w-36 max-w-full border-t border-slate-800 pt-1">
              <div className="text-[11px] font-bold text-slate-900 leading-tight">
                {isBn ? sig.roleTitleBn : sig.roleTitleEn}
              </div>
              {(sig.nameBn || sig.name) && (
                <div className="text-[10px] font-medium text-slate-700 leading-tight mt-0.5">
                  {isBn ? sig.nameBn || sig.name : sig.name || sig.nameBn}
                </div>
              )}
            </div>
          </div>
        ))}
      </div>

      {pageNumber !== undefined && totalPages !== undefined && (
        <div className="mt-3 pt-1.5 border-t border-slate-200 flex items-center justify-between text-[10px] text-slate-500">
          <span>
            {isBn
              ? `মুদ্রণের তারিখ: ${toBengaliNumber(new Date().toLocaleDateString('en-GB'))}`
              : `Printed: ${new Date().toLocaleDateString('en-GB')}`}
          </span>
          <span className="font-semibold text-slate-700">
            {isBn
              ? `পৃষ্ঠা ${toBengaliNumber(pageNumber)} / ${toBengaliNumber(totalPages)}`
              : `Page ${pageNumber} of ${totalPages}`}
          </span>
        </div>
      )}
    </div>
  );
};
