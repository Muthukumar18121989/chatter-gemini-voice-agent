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

  const steps = ['Proposed', 'Confirmed', 'Executed'] as const;
  const activeStepIndex = isConfirmed ? 2 : isPending ? 0 : -1;

  const cardInner = (
    <div
      className={`p-5 transition-colors ${
        isConfirmed
          ? 'rounded-[19px] bg-[#0B0E17]/95 backdrop-blur-xl'
          : 'glass-card'
      }`}
    >
      {/* Receipt Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <div
            className={`w-9 h-9 rounded-xl flex items-center justify-center border shrink-0 ${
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
            <h3 className="text-base sm:text-lg font-semibold tracking-[-0.02em] text-slate-50">
              {ACTION_LABELS[action.action] || action.action}
            </h3>
            <p className="text-xs text-slate-300/80">
              {isPending
                ? 'Awaiting confirmation — say "yes / haan / aamaa" or tap Confirm'
                : isConfirmed
                  ? `Executed via ${action.endpointUsed || 'ERP / ITSM'}`
                  : isCancelled
                    ? 'Cancelled by manager'
                    : `Execution failed: ${action.error || 'Error'}`}
            </p>
          </div>
        </div>

        <div className="text-right shrink-0">
          <div className="text-[10px] uppercase tracking-wider text-slate-400">
            {action.resultId ? 'Reference ID' : 'Draft ID'}
          </div>
          <div
            className={`font-mono text-xs sm:text-sm font-semibold tabular-nums ${
              isConfirmed ? 'accent-gradient-text' : 'text-slate-200'
            }`}
          >
            {action.resultId || action.id}
          </div>
        </div>
      </div>

      {/* Confirmation Progress Stepper */}
      <div className="mt-4 pt-3 border-t border-white/[0.06]">
        <div className="flex items-center justify-between gap-2">
          {steps.map((step, idx) => {
            const done = isConfirmed || idx <= activeStepIndex;
            const failedState = isCancelled || action.status === 'failed';
            return (
              <div key={step} className="flex items-center flex-1 last:flex-none">
                <div className="flex items-center gap-2 shrink-0">
                  <span
                    className={`w-2.5 h-2.5 rounded-full transition-colors ${
                      failedState && idx === 0
                        ? 'bg-[#F87171]'
                        : isConfirmed
                          ? 'bg-[#34D399] shadow-[0_0_8px_rgba(52,211,153,0.65)]'
                          : done
                            ? 'accent-gradient-bg shadow-[0_0_8px_rgba(124,92,255,0.65)]'
                            : 'bg-white/15'
                    }`}
                  />
                  <span
                    className={`text-[11px] font-medium ${
                      done ? 'text-slate-100' : 'text-slate-500'
                    }`}
                  >
                    {step}
                  </span>
                </div>
                {idx < steps.length - 1 && (
                  <div className="flex-1 h-px mx-2.5 bg-white/[0.1] overflow-hidden">
                    <div
                      className={`h-full transition-all duration-300 ${
                        isConfirmed ? 'w-full bg-[#34D399]/70' : 'w-0'
                      }`}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Transfer Route Graphic OR Receipt Summary */}
      <div className="mt-4 rounded-2xl bg-black/30 border border-white/[0.07] p-4 space-y-3">
        {isTransfer ? (
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-[11px] text-slate-400">From Hub</div>
              <div className="text-sm sm:text-base font-semibold text-slate-50 truncate">
                {fromHub}
              </div>
            </div>

            <div className="flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/[0.04] border border-white/[0.08] shrink-0">
              <span className="w-6 h-px bg-gradient-to-r from-[#7C5CFF] to-[#22D3EE]" />
              <ArrowRight className="w-4 h-4 text-[#22D3EE]" />
            </div>

            <div className="min-w-0 text-right">
              <div className="text-[11px] text-slate-400">To Hub</div>
              <div className="text-sm sm:text-base font-semibold text-slate-50 truncate">
                {toHub}
              </div>
            </div>
          </div>
        ) : (
          <div className="text-sm font-medium text-slate-100">{action.readback}</div>
        )}

        <div className="pt-3 border-t border-dashed border-white/[0.12] grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1.5 text-xs">
          {Object.entries(action.params || {}).map(([key, val]) => (
            <div key={key} className="flex items-center justify-between gap-2 min-w-0">
              <span className="text-slate-400 shrink-0">{key}</span>
              <span className="font-mono font-medium text-slate-100 tabular-nums truncate">
                {val === undefined || val === null ? '—' : String(val)}
              </span>
            </div>
          ))}
        </div>
      </div>

      {action.sourcesUsed && action.sourcesUsed.length > 0 && (
        <SourceChipList sources={action.sourcesUsed.slice(0, 3)} />
      )}

      {isPending && (
        <div className="mt-4 grid grid-cols-1 min-[360px]:grid-cols-2 gap-3">
          <button
            type="button"
            disabled={isSubmitting}
            onClick={() => onCancel(action.id)}
            className="min-h-[52px] px-4 py-3 rounded-xl border border-white/[0.12] bg-white/[0.04] text-slate-100 font-semibold text-sm hover:bg-white/[0.08] active:scale-[0.98] transition-all disabled:opacity-50 whitespace-nowrap cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={isSubmitting}
            onClick={() => onConfirm(action.id)}
            className="min-h-[52px] px-4 py-3 rounded-xl accent-gradient-bg text-[#07080C] font-semibold text-sm hover:brightness-110 active:scale-[0.98] transition-all disabled:opacity-50 whitespace-nowrap cursor-pointer shadow-[0_8px_24px_-6px_rgba(34,211,238,0.45)]"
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
      transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
      className={
        isConfirmed
          ? 'p-[1px] rounded-[20px] accent-gradient-bg shadow-[0_12px_36px_-14px_rgba(34,211,238,0.4)]'
          : ''
      }
    >
      {cardInner}
    </motion.div>
  );
}
