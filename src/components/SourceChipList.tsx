import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUpRight, FileText, Package, Ticket, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import type { ForecastRecord, SopRecord, SourceReference, TicketRecord } from '../types';

interface SourceChipListProps {
  sources: SourceReference[];
}

export function SourceChipList({ sources }: SourceChipListProps) {
  const [selectedId, setSelectedId] = useState<string | null>(null);

  useEffect(() => {
    if (!selectedId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSelectedId(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedId]);

  if (!sources || sources.length === 0) return null;

  const visibleSources = sources.slice(0, 3);
  const activeSource = visibleSources.find((s) => s.id === selectedId) || null;

  return (
    <>
      <div className="mt-2.5 flex flex-wrap gap-2">
        {visibleSources.map((src) => {
          const isOpen = selectedId === src.id;
          const Icon =
            src.type === 'forecast'
              ? Package
              : src.type === 'sop'
                ? FileText
                : Ticket;

          return (
            <button
              key={src.id}
              type="button"
              onClick={() => setSelectedId(isOpen ? null : src.id)}
              className={`min-h-[32px] max-w-full px-2.5 py-1 rounded-[12px] border text-[11px] font-medium inline-flex items-center gap-1.5 transition-all duration-150 ease-out whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#22D3EE] ${
                isOpen
                  ? 'bg-[#7C5CFF]/20 border-[#7C5CFF]/60 text-slate-50 shadow-[0_0_16px_-4px_rgba(124,92,255,0.5)]'
                  : 'bg-white/[0.04] border-white/[0.09] text-slate-200 hover:bg-white/[0.08] hover:border-white/[0.18]'
              }`}
            >
              <Icon className="w-3.5 h-3.5 text-[#22D3EE] shrink-0" />
              <span className="font-mono tabular-nums truncate">{src.label || 'Source'}</span>
              <ArrowUpRight className="w-3 h-3 text-slate-400 shrink-0" />
            </button>
          );
        })}
      </div>

      {typeof document !== 'undefined' &&
        createPortal(
          <AnimatePresence>
            {activeSource && (
              <div className="fixed inset-0 z-50 flex justify-end">
                {/* Backdrop */}
                <motion.div
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.2, ease: 'easeOut' }}
                  onClick={() => setSelectedId(null)}
                  className="fixed inset-0 bg-black/65 backdrop-blur-sm"
                />

                {/* Slide-over Drawer */}
                <motion.aside
                  role="dialog"
                  aria-modal="true"
                  aria-label={activeSource.label}
                  initial={{ x: '100%', opacity: 0.8 }}
                  animate={{ x: 0, opacity: 1 }}
                  exit={{ x: '100%', opacity: 0.8 }}
                  transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
                  className="relative z-10 w-full max-w-md h-full bg-[#0A0C13]/95 backdrop-blur-2xl border-l border-white/[0.1] shadow-[inset_1px_0_0_rgba(255,255,255,0.06)] flex flex-col"
                >
                  <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-white/[0.08]">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="w-8 h-8 rounded-xl bg-white/[0.05] border border-white/[0.1] flex items-center justify-center shrink-0">
                        {activeSource.type === 'forecast' ? (
                          <Package className="w-4 h-4 text-[#22D3EE]" />
                        ) : activeSource.type === 'sop' ? (
                          <FileText className="w-4 h-4 text-[#7C5CFF]" />
                        ) : (
                          <Ticket className="w-4 h-4 text-[#22D3EE]" />
                        )}
                      </span>
                      <div className="min-w-0">
                        <div className="text-[11px] uppercase tracking-wider text-slate-400 font-medium">
                          Grounded Source
                        </div>
                        <div className="font-mono text-sm font-semibold text-slate-50 truncate">
                          {activeSource.label}
                        </div>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => setSelectedId(null)}
                      aria-label="Close source drawer"
                      className="min-h-[44px] min-w-[44px] rounded-xl bg-white/[0.04] border border-white/[0.08] flex items-center justify-center text-slate-300 hover:text-white hover:bg-white/[0.09] transition-colors cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>

                  {sources.length > 1 && (
                    <div className="px-5 py-2.5 border-b border-white/[0.06] flex flex-wrap gap-1.5">
                      {sources.map((s) => (
                        <button
                          key={s.id}
                          type="button"
                          onClick={() => setSelectedId(s.id)}
                          className={`min-h-[34px] px-2.5 rounded-full text-[11px] font-mono transition-colors cursor-pointer ${
                            s.id === activeSource.id
                              ? 'accent-gradient-bg text-[#07080C] font-semibold'
                              : 'bg-white/[0.04] border border-white/[0.08] text-slate-300 hover:text-white'
                          }`}
                        >
                          {s.label}
                        </button>
                      ))}
                    </div>
                  )}

                  <div className="flex-1 overflow-y-auto p-5 text-xs text-slate-200">
                    {activeSource.type === 'forecast' && (
                      <ForecastDetail record={activeSource.data as ForecastRecord} />
                    )}
                    {activeSource.type === 'sop' && (
                      <SopDetail record={activeSource.data as SopRecord} />
                    )}
                    {activeSource.type === 'ticket' && (
                      <TicketDetail record={activeSource.data as TicketRecord} />
                    )}
                  </div>
                </motion.aside>
              </div>
            )}
          </AnimatePresence>,
          document.body
        )}
    </>
  );
}

function ForecastDetail({ record }: { record: ForecastRecord }) {
  return (
    <div className="space-y-4">
      <div className="glass-subcard p-4 space-y-1">
        <div className="flex items-center justify-between gap-2">
          <span className="font-mono text-xs text-[#22D3EE]">{record.sku}</span>
          <span className="font-mono text-xs text-slate-300">{record.warehouse} Hub</span>
        </div>
        <div className="text-base font-semibold tracking-tight text-slate-50">
          {record.name}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div className="glass-subcard p-3.5">
          <div className="text-[11px] text-slate-400">Stock on Hand</div>
          <div className="mt-1 font-mono font-semibold text-base text-slate-50 tabular-nums">
            {record.stockOnHand} {record.unit}
          </div>
        </div>
        <div className="glass-subcard p-3.5">
          <div className="text-[11px] text-slate-400">7-Day Demand</div>
          <div className="mt-1 font-mono font-semibold text-base text-slate-50 tabular-nums">
            {record.total7DayDemand} {record.unit}
          </div>
        </div>
        <div className="glass-subcard p-3.5">
          <div className="text-[11px] text-slate-400">Days of Cover</div>
          <div
            className={`mt-1 font-mono font-semibold text-base tabular-nums ${
              record.daysOfCover < 3 ? 'text-[#F87171]' : 'text-[#34D399]'
            }`}
          >
            {record.daysOfCover} d
          </div>
        </div>
        <div className="glass-subcard p-3.5">
          <div className="text-[11px] text-slate-400">Reorder Point</div>
          <div className="mt-1 font-mono font-semibold text-base text-slate-50 tabular-nums">
            {record.reorderPoint} {record.unit}
          </div>
        </div>
      </div>

      <div className="glass-subcard p-3.5 space-y-2">
        <div className="text-[11px] text-slate-400">Next 7 Days Daily Forecast</div>
        <div className="font-mono text-xs text-slate-200 tabular-nums leading-relaxed">
          [{record.forecastNext7Days.join(', ')}]
        </div>
      </div>
    </div>
  );
}

function SopDetail({ record }: { record: SopRecord }) {
  return (
    <div className="space-y-4">
      <div className="glass-subcard p-4 space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className="font-mono font-semibold text-[#22D3EE]">{record.id}</span>
          <span className="text-[11px] text-slate-300 font-mono">{record.sla}</span>
        </div>
        <div className="text-base font-semibold tracking-tight text-slate-50">
          {record.title}
        </div>
        <div className="text-[11px] text-slate-400">
          Owner: {record.owner} · Category: {record.category}
        </div>
      </div>

      <p className="text-sm text-slate-300 leading-relaxed">{record.summary}</p>

      <div className="glass-subcard p-4 space-y-2.5">
        <div className="text-[11px] uppercase tracking-wider text-slate-400 font-medium">
          Procedure Steps
        </div>
        <ol className="list-decimal list-inside space-y-2 text-xs text-slate-200">
          {record.steps.map((step, i) => (
            <li key={i} className="leading-relaxed">
              {step}
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}

function TicketDetail({ record }: { record: TicketRecord }) {
  return (
    <div className="space-y-4">
      <div className="glass-subcard p-4 space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className="font-mono font-semibold text-[#22D3EE]">
            {record.id} · {record.warehouse}
          </span>
          <span className="font-mono text-[11px] text-slate-200">
            {record.priority} · {record.status}
          </span>
        </div>
        <div className="text-base font-semibold tracking-tight text-slate-50">
          {record.summary}
        </div>
        <div className="text-[11px] text-slate-400">
          Assignee: {record.assignee} · Category: {record.category}
        </div>
      </div>

      <div className="glass-subcard p-4 space-y-1.5">
        <div className="text-[11px] uppercase tracking-wider text-slate-400 font-medium">
          Floor Notes
        </div>
        <p className="text-xs text-slate-300 leading-relaxed">{record.notes}</p>
      </div>
    </div>
  );
}
