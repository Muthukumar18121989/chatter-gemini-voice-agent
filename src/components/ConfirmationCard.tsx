import { ArrowRight, CheckCircle2, ShieldAlert, XCircle } from 'lucide-react';
import { motion } from 'motion/react';
import type { PendingAction } from '../types';
import { SourceChipList } from './SourceChipList';

interface ConfirmationCardProps {
  action: PendingAction;
  isSubmitting: boolean;
  onConfirm: (actionId: string) => void;
  onCancel: (actionId: string) => void;
}

const ACTION_LABELS: Record<string, string> = {
  create_stock_transfer: 'Stock Transfer Receipt',
  raise_purchase_order: 'Purchase Order Receipt',
  create_ticket: 'New ITSM Ticket',
  update_ticket: 'Ticket Status Update',
};

export function ConfirmationCard({
  action,
  isSubmitting,
  onConfirm,
  onCancel,
}: ConfirmationCardProps) {
  const isPending = action.status === 'pending';
  const isConfirmed = action.status === 'confirmed';
  const isCancelled = action.status === 'cancelled';

  const fromHub = action.params.from ? String(action.params.from) : undefined;
  const toHub = action.params.to ? String(action.params.to) : undefined;
  const isTransfer = action.action === 'create_stock_transfer' && fromHub && toHub;

  const cardInner = (
    <div
      className={`p-4 rounded-[16px] transition-colors ${
        isConfirmed
          ? 'bg-[#0B0E17]/95 backdrop-blur-xl'
          : 'bg-white/[0.04] border border-white/[0.1] backdrop-blur-xl'
      }`}
    >
      {/* Receipt Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <div
            className={`w-8 h-8 rounded-[10px] flex items-center justify-center border shrink-0 ${
              isPending
                ? 'bg-[#7C5CFF]/15 border-[#7C5CFF]/40 text-[#A78BFA]'
                : isConfirmed
                  ? 'bg-[#34D399]/15 border-[#34D399]/40 text-[#34D399]'
                  : 'bg-[#F87171]/15 border-[#F87171]/40 text-[#F87171]'
            }`}
          >
            {isPending && <ShieldAlert className="w-4 h-4" />}
            {isConfirmed && <CheckCircle2 className="w-4 h-4" />}
            {(isCancelled || action.status === 'failed') && <XCircle className="w-4 h-4" />}
          </div>
          <div>
            <h3 className="text-sm sm:text-base font-semibold tracking-[-0.02em] text-slate-50">
              {ACTION_LABELS[action.action] || action.action}
            </h3>
            <p className="text-xs text-slate-400">
              {isPending
                ? 'Say "yes / haan / aamaa" or confirm below'
                : isConfirmed
                  ? `Executed via ${action.endpointUsed || 'ERP / ITSM'}`
                  : isCancelled
                    ? 'Cancelled by manager'
                    : `Execution failed: ${action.error || 'Error'}`}
            </p>
          </div>
        </div>

        <div className="text-right shrink-0">
          <div className="font-mono text-[11px] text-slate-400 tabular-nums">
            {action.resultId ? 'Reference' : 'Draft'}
          </div>
          <div
            className={`font-mono text-xs font-semibold tabular-nums ${
              isConfirmed ? 'accent-gradient-text' : 'text-slate-200'
            }`}
          >
            {action.resultId || action.id}
          </div>
        </div>
      </div>

      {/* Key Details in 2-Column Grid */}
      <div className="mt-3 rounded-[12px] bg-black/25 border border-white/[0.07] p-3 space-y-2.5">
        {isTransfer ? (
          <div className="flex items-center justify-between gap-3 pb-2 border-b border-white/[0.07]">
            <div className="min-w-0">
              <div className="text-[11px] text-slate-400">From</div>
              <div className="text-sm font-semibold text-slate-50 truncate">{fromHub}</div>
            </div>
            <div className="flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-white/[0.04] border border-white/[0.08] shrink-0">
              <span className="w-5 h-px bg-gradient-to-r from-[#7C5CFF] to-[#22D3EE]" />
              <ArrowRight className="w-3.5 h-3.5 text-[#22D3EE]" />
            </div>
            <div className="min-w-0 text-right">
              <div className="text-[11px] text-slate-400">To</div>
              <div className="text-sm font-semibold text-slate-50 truncate">{toHub}</div>
            </div>
          </div>
        ) : (
          <div className="text-xs font-medium text-slate-100 pb-2 border-b border-white/[0.07]">
            {action.readback}
          </div>
        )}

        <div className="grid grid-cols-2 gap-x-4 gap-y-2 text-xs">
          {Object.entries(action.params || {}).map(([key, val]) => (
            <div key={key} className="min-w-0">
              <div className="text-[11px] text-slate-400 truncate">{key}</div>
              <div className="font-mono font-medium text-slate-100 tabular-nums truncate">
                {val === undefined || val === null ? '—' : String(val)}
              </div>
            </div>
          ))}
        </div>
      </div>

      {action.sourcesUsed && action.sourcesUsed.length > 0 && (
        <SourceChipList sources={action.sourcesUsed.slice(0, 3)} />
      )}

      {isPending && (
        <div className="mt-3 flex items-center justify-end gap-2.5">
          <button
            type="button"
            disabled={isSubmitting}
            onClick={() => onCancel(action.id)}
            className="min-h-[40px] px-4 py-2 rounded-[12px] border border-white/[0.14] bg-transparent text-slate-200 font-medium text-xs hover:bg-white/[0.06] active:scale-[0.98] transition-all duration-150 ease-out disabled:opacity-50 whitespace-nowrap cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#22D3EE]"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={isSubmitting}
            onClick={() => onConfirm(action.id)}
            className="min-h-[40px] px-5 py-2 rounded-[12px] accent-gradient-bg text-[#07080C] font-semibold text-xs hover:brightness-110 active:scale-[0.98] transition-all duration-150 ease-out disabled:opacity-50 whitespace-nowrap cursor-pointer shadow-[0_8px_24px_-6px_rgba(34,211,238,0.45)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#22D3EE]"
          >
            {isSubmitting ? 'Executing...' : 'Confirm'}
          </button>
        </div>
      )}
    </div>
  );

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
      className={
        isConfirmed
          ? 'p-[1px] rounded-[17px] accent-gradient-bg shadow-[0_12px_36px_-14px_rgba(34,211,238,0.4)]'
          : ''
      }
    >
      {cardInner}
    </motion.div>
  );
}
