import { useState } from 'react';
import { AlertTriangle, ClipboardList, Loader2, RefreshCw, Trash2 } from 'lucide-react';
import { motion } from 'motion/react';
import type { ActionType, AuditLogEntry } from '../types';
import { SourceChipList } from './SourceChipList';

interface AuditLogScreenProps {
  entries: AuditLogEntry[];
  isLoading: boolean;
  error?: string | null;
  onRefresh: () => void;
  onClear: () => void;
}

const FILTERS: Array<{ id: 'all' | ActionType; label: string }> = [
  { id: 'all', label: 'All Actions' },
  { id: 'create_stock_transfer', label: 'Transfers' },
  { id: 'raise_purchase_order', label: 'Purchase Orders' },
  { id: 'create_ticket', label: 'New Tickets' },
  { id: 'update_ticket', label: 'Ticket Updates' },
];

export function AuditLogScreen({
  entries,
  isLoading,
  error,
  onRefresh,
  onClear,
}: AuditLogScreenProps) {
  const [filter, setFilter] = useState<'all' | ActionType>('all');

  const filtered =
    filter === 'all' ? entries : entries.filter((e) => e.action === filter);

  const formatTimestamp = (iso: string) => {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString();
  };

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 pt-5 pb-28 md:pb-12 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-[-0.025em] text-slate-50">
            Audit Log
          </h1>
          <p className="mt-1 text-xs text-slate-400">
            Immutable timeline of confirmed warehouse actions, hubs, SKUs, and ERP/ITSM IDs
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onRefresh}
            disabled={isLoading}
            className="min-h-[44px] px-4 rounded-xl bg-white/[0.04] border border-white/[0.09] text-slate-200 text-xs font-medium inline-flex items-center gap-2 hover:bg-white/[0.08] hover:border-white/[0.16] transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
          {entries.length > 0 && (
            <button
              type="button"
              onClick={onClear}
              className="min-h-[44px] px-4 rounded-xl bg-[#F87171]/10 border border-[#F87171]/30 text-[#F87171] text-xs font-medium inline-flex items-center gap-2 hover:bg-[#F87171]/20 transition-colors whitespace-nowrap cursor-pointer"
            >
              <Trash2 className="w-4 h-4" />
              <span>Clear</span>
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="rounded-2xl bg-[#F87171]/10 border border-[#F87171]/35 p-3.5 flex items-center justify-between gap-3 text-xs text-[#FCA5A5]">
          <div className="flex items-center gap-2.5">
            <AlertTriangle className="w-4 h-4 text-[#F87171] shrink-0" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={onRefresh}
            className="px-3 py-1.5 rounded-lg bg-white/[0.06] text-slate-100 hover:bg-white/[0.12] transition-colors shrink-0 cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center gap-2">
        {FILTERS.map((f) => (
          <button
            key={f.id}
            type="button"
            onClick={() => setFilter(f.id)}
            className={`min-h-[42px] px-4 rounded-full text-xs font-medium transition-all whitespace-nowrap shrink-0 cursor-pointer ${
              filter === f.id
                ? 'accent-gradient-bg text-[#07080C] font-semibold shadow-[0_6px_20px_-6px_rgba(34,211,238,0.45)]'
                : 'bg-white/[0.04] border border-white/[0.08] text-slate-300 hover:bg-white/[0.08] hover:text-white'
            }`}
          >
            {f.label}
          </button>
        ))}
      </div>

      {isLoading && entries.length === 0 ? (
        <div className="glass-card p-12 text-center space-y-3">
          <Loader2 className="w-6 h-6 text-[#22D3EE] animate-spin mx-auto" />
          <div className="text-sm font-medium text-slate-200">Loading audit log...</div>
        </div>
      ) : filtered.length === 0 ? (
        <div className="glass-card p-12 text-center space-y-3">
          <div className="w-12 h-12 rounded-2xl bg-white/[0.04] border border-white/[0.08] flex items-center justify-center mx-auto">
            <ClipboardList className="w-6 h-6 text-slate-400" />
          </div>
          <div className="text-sm font-semibold text-slate-100">
            {entries.length > 0 ? 'No matching entries for this filter' : 'No logged actions yet'}
          </div>
          <p className="text-xs text-slate-400 max-w-md mx-auto leading-relaxed">
            {entries.length > 0
              ? 'Select "All Actions" above to view your confirmed warehouse entries.'
              : 'Ask Chatter on the Talk tab to transfer stock, raise a purchase order, or create/update an ITSM ticket. Only confirmed actions appear here.'}
          </p>
        </div>
      ) : (
        <div className="relative pl-7 sm:pl-8 space-y-4">
          {/* Vertical timeline spine */}
          <span
            aria-hidden="true"
            className="absolute left-[11px] top-6 bottom-6 w-px bg-gradient-to-b from-[#7C5CFF]/50 via-white/[0.12] to-transparent"
          />

          {filtered.map((entry, idx) => {
            const executed = entry.status === 'Executed';
            return (
              <motion.div
                key={entry.id}
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{
                  duration: 0.2,
                  delay: Math.min(idx * 0.03, 0.18),
                  ease: 'easeOut',
                }}
                className="relative"
              >
                {/* Timeline Dot */}
                <span
                  aria-hidden="true"
                  className={`absolute -left-[23px] sm:-left-[27px] top-6 w-3 h-3 rounded-full ring-4 ring-[#07080C] ${
                    executed
                      ? 'bg-[#34D399] shadow-[0_0_12px_rgba(52,211,153,0.8)]'
                      : 'bg-[#F87171] shadow-[0_0_12px_rgba(248,113,113,0.65)]'
                  }`}
                />

                <article className="glass-card p-5 space-y-3.5 hover:border-white/[0.14] transition-colors">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-sm font-semibold tracking-tight text-slate-50">
                        {entry.action || 'Action'}
                      </div>
                      <div className="mt-0.5 text-xs text-slate-400 font-mono tabular-nums">
                        {formatTimestamp(entry.time)} · {entry.endpointMode || 'In-App Mock'}
                      </div>
                      <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] font-mono">
                        <span className="px-2.5 py-0.5 rounded-full bg-white/[0.04] border border-white/[0.08] text-slate-200">
                          Hub: {entry.hub || '—'}
                        </span>
                        <span className="px-2.5 py-0.5 rounded-full bg-white/[0.04] border border-white/[0.08] text-[#22D3EE]">
                          SKU / Ref: {entry.sku || '—'}
                        </span>
                      </div>
                    </div>

                    <div className="text-right shrink-0">
                      <div
                        className={`font-mono text-sm font-bold tabular-nums ${
                          executed ? 'accent-gradient-text' : 'text-[#F87171]'
                        }`}
                      >
                        {entry.resultId || '—'}
                      </div>
                      <div
                        className={`text-[11px] font-medium ${
                          executed ? 'text-[#34D399]' : 'text-[#F87171]'
                        }`}
                      >
                        {entry.status || 'Executed'}
                      </div>
                    </div>
                  </div>

                  <div className="rounded-2xl bg-black/30 border border-white/[0.07] p-3.5 space-y-2.5 text-xs">
                    <div className="break-words">
                      <span className="text-slate-400">Manager utterance: </span>
                      <span className="text-slate-200 italic">
                        "{entry.userUtterance || 'Voice request'}"
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-x-5 gap-y-1.5 pt-2 border-t border-dashed border-white/[0.1]">
                      {Object.entries(entry.parameters || {}).map(([k, v]) => (
                        <div key={k} className="min-w-0 max-w-full break-words">
                          <span className="text-slate-400">{k}: </span>
                          <span className="font-mono text-slate-100 tabular-nums">
                            {v === undefined || v === null ? '—' : String(v)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>

                  {entry.sourcesUsed && entry.sourcesUsed.length > 0 && (
                    <SourceChipList sources={entry.sourcesUsed.slice(0, 3)} />
                  )}
                </article>
              </motion.div>
            );
          })}
        </div>
      )}
    </div>
  );
}
