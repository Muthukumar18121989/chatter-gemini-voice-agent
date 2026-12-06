import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Loader2,
  Play,
  Square,
  XCircle,
} from 'lucide-react';
import { motion } from 'motion/react';
import type {
  BenchmarkLanguage,
  BenchmarkQuestion,
  BenchmarkResult,
} from '../types';

const LANG_FILTERS: Array<'All' | BenchmarkLanguage> = [
  'All',
  'English',
  'Tamil',
  'Hindi',
  'Tanglish',
  'Hinglish',
];

function Sparkline({
  values,
  color = '#22D3EE',
}: {
  values: number[];
  color?: string;
}) {
  const gradId = useId();
  const width = 120;
  const height = 34;

  if (values.length === 0) {
    return (
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-28 h-8 opacity-35 shrink-0"
        aria-hidden="true"
      >
        <line
          x1="2"
          y1={height / 2}
          x2={width - 2}
          y2={height / 2}
          stroke="rgba(255,255,255,0.35)"
          strokeWidth="1.5"
          strokeDasharray="3 3"
        />
      </svg>
    );
  }

  const pts = values.length === 1 ? [values[0], values[0]] : values;
  const min = Math.min(...pts);
  const max = Math.max(...pts);
  const span = max - min || 1;

  const coords = pts.map((v, i) => {
    const x = 3 + (i / (pts.length - 1)) * (width - 6);
    const y = height - 4 - ((v - min) / span) * (height - 10);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });

  const linePath = `M ${coords.join(' L ')}`;
  const areaPath = `${linePath} L ${(width - 3).toFixed(1)},${height} L 3,${height} Z`;

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className="w-20 lg:w-28 h-7 lg:h-8 shrink-0 overflow-visible"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={gradId} x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stopColor={color} stopOpacity="0.32" />
          <stop offset="100%" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={areaPath} fill={`url(#${gradId})`} />
      <path
        d={linePath}
        fill="none"
        stroke={color}
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function BenchmarkScreen() {
  const [questions, setQuestions] = useState<BenchmarkQuestion[]>([]);
  const [isLoadingQuestions, setIsLoadingQuestions] = useState(true);
  const [results, setResults] = useState<Record<string, BenchmarkResult>>({});
  const [isRunning, setIsRunning] = useState(false);
  const [completedCount, setCompletedCount] = useState(0);
  const [targetCount, setTargetCount] = useState(0);
  const [langFilter, setLangFilter] = useState<'All' | BenchmarkLanguage>('All');
  const [statusFilter, setStatusFilter] = useState<'all' | 'passed' | 'failed'>('all');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const abortRef = useRef(false);

  const loadQuestions = async () => {
    setIsLoadingQuestions(true);
    setError(null);
    try {
      const r = await fetch('/api/benchmark/questions');
      if (!r.ok) {
        throw new Error(`Failed to load benchmark suite (HTTP ${r.status}).`);
      }
      const data = (await r.json()) as { questions?: BenchmarkQuestion[] };
      if (Array.isArray(data.questions)) {
        setQuestions(data.questions);
      } else {
        setQuestions([]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load benchmark suite.');
    } finally {
      setIsLoadingQuestions(false);
    }
  };

  useEffect(() => {
    void loadQuestions();
  }, []);

  const runBatch = async (subset: BenchmarkQuestion[]) => {
    if (subset.length === 0) return;
    abortRef.current = false;
    setIsRunning(true);
    setError(null);
    setCompletedCount(0);
    setTargetCount(subset.length);

    if (subset.length === questions.length) {
      setResults({});
    }

    const CONCURRENCY = 4;
    let index = 0;

    const worker = async () => {
      while (index < subset.length && !abortRef.current) {
        const current = subset[index++];
        try {
          const res = await fetch('/api/benchmark/run-one', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: current.id }),
          });
          const data = (await res.json()) as { result?: BenchmarkResult; error?: string };
          if (!res.ok) {
            throw new Error(data.error || `Failed on ${current.id}`);
          }
          if (data.result) {
            setResults((prev) => ({ ...prev, [current.id]: data.result! }));
          }
        } catch (err) {
          setError(err instanceof Error ? err.message : 'Evaluation error');
          abortRef.current = true;
        } finally {
          setCompletedCount((c) => c + 1);
        }
      }
    };

    await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
    setIsRunning(false);
  };

  const stopRun = () => {
    abortRef.current = true;
  };

  const resultList = useMemo(
    () =>
      questions
        .map((q) => results[q.id])
        .filter((r): r is BenchmarkResult => Boolean(r)),
    [questions, results]
  );

  const metrics = useMemo(() => {
    if (resultList.length === 0) {
      return {
        accuracyPct: 0,
        passedCount: 0,
        totalRun: 0,
        avgLatencyMs: 0,
        avgCostUsd: 0,
        totalTokens: 0,
        accuracySeries: [] as number[],
        latencySeries: [] as number[],
        costSeries: [] as number[],
      };
    }
    let runningPass = 0;
    const accuracySeries: number[] = [];
    const latencySeries: number[] = [];
    const costSeries: number[] = [];

    resultList.forEach((r, idx) => {
      if (r.passed) runningPass += 1;
      accuracySeries.push((runningPass / (idx + 1)) * 100);
      latencySeries.push(r.latencyMs);
      costSeries.push(r.estimatedCostUsd);
    });

    const totalLatency = resultList.reduce((acc, r) => acc + r.latencyMs, 0);
    const totalCost = resultList.reduce((acc, r) => acc + r.estimatedCostUsd, 0);
    const totalTokens = resultList.reduce((acc, r) => acc + r.totalTokens, 0);
    return {
      accuracyPct: Math.round((runningPass / resultList.length) * 1000) / 10,
      passedCount: runningPass,
      totalRun: resultList.length,
      avgLatencyMs: Math.round(totalLatency / resultList.length),
      avgCostUsd: totalCost / resultList.length,
      totalTokens,
      accuracySeries,
      latencySeries,
      costSeries,
    };
  }, [resultList]);

  const langBreakdown = useMemo(() => {
    const langs: BenchmarkLanguage[] = ['English', 'Tamil', 'Hindi', 'Tanglish', 'Hinglish'];
    return langs.map((lang) => {
      const items = resultList.filter((r) => r.language === lang);
      const passed = items.filter((r) => r.passed).length;
      return {
        lang,
        total: items.length,
        passed,
        pct: items.length > 0 ? Math.round((passed / items.length) * 100) : null,
      };
    });
  }, [resultList]);

  const visibleQuestions = useMemo(() => {
    return questions.filter((q) => {
      if (langFilter !== 'All' && q.language !== langFilter) return false;
      const res = results[q.id];
      if (statusFilter === 'passed' && (!res || !res.passed)) return false;
      if (statusFilter === 'failed' && (!res || res.passed)) return false;
      return true;
    });
  }, [questions, results, langFilter, statusFilter]);

  // Pick 2 from each language for a fast 10-question smoke test
  const sample10 = useMemo(() => {
    const picked: BenchmarkQuestion[] = [];
    for (const lang of ['English', 'Tamil', 'Hindi', 'Tanglish', 'Hinglish'] as BenchmarkLanguage[]) {
      picked.push(...questions.filter((q) => q.language === lang).slice(0, 2));
    }
    return picked;
  }, [questions]);

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 pt-5 pb-28 md:pb-12 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-[-0.025em] text-slate-50">
            50-Question Multilingual Benchmark
          </h1>
          <p className="mt-1 text-xs text-slate-400">
            Evaluates text mode with live Forecast, SOP & Ticket tool calls
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {isRunning ? (
            <button
              type="button"
              onClick={stopRun}
              className="min-h-[46px] px-4 rounded-xl bg-[#F87171] text-[#07080C] font-semibold text-sm inline-flex items-center gap-2 hover:brightness-110 transition-all whitespace-nowrap cursor-pointer"
            >
              <Square className="w-4 h-4 fill-current" />
              <span>Stop ({completedCount}/{targetCount})</span>
            </button>
          ) : (
            <>
              <button
                type="button"
                disabled={questions.length === 0}
                onClick={() => runBatch(sample10)}
                className="min-h-[46px] px-4 rounded-xl bg-white/[0.04] border border-white/[0.09] text-slate-100 font-medium text-xs inline-flex items-center gap-2 hover:bg-white/[0.08] hover:border-white/[0.18] transition-colors disabled:opacity-50 whitespace-nowrap cursor-pointer"
              >
                <Play className="w-3.5 h-3.5 text-[#22D3EE]" />
                <span>Quick 10</span>
              </button>
              <button
                type="button"
                disabled={questions.length === 0}
                onClick={() => runBatch(questions)}
                className="min-h-[46px] px-5 rounded-xl accent-gradient-bg text-[#07080C] font-semibold text-sm inline-flex items-center gap-2 hover:brightness-110 transition-all disabled:opacity-50 whitespace-nowrap cursor-pointer shadow-[0_8px_24px_-6px_rgba(34,211,238,0.45)]"
              >
                <Play className="w-4 h-4 fill-current" />
                <span>Run All 50</span>
              </button>
            </>
          )}
        </div>
      </div>

      {isRunning && targetCount > 0 && (
        <div className="glass-card p-4 space-y-2.5">
          <div className="flex items-center justify-between text-xs">
            <span className="text-slate-200 font-medium">
              Running grounded benchmark evaluations...
            </span>
            <span className="font-mono font-semibold accent-gradient-text tabular-nums">
              {completedCount} / {targetCount}
            </span>
          </div>
          <div className="h-1.5 rounded-full bg-white/[0.08] overflow-hidden">
            <div
              className="h-full accent-gradient-bg transition-all duration-200"
              style={{ width: `${Math.round((completedCount / targetCount) * 100)}%` }}
            />
          </div>
        </div>
      )}

      {error && (
        <div className="rounded-2xl bg-[#F87171]/10 border border-[#F87171]/35 p-3.5 flex items-center justify-between gap-3 text-xs text-[#FCA5A5]">
          <div className="flex items-center gap-2.5">
            <AlertTriangle className="w-4 h-4 text-[#F87171] shrink-0" />
            <span>{error}</span>
          </div>
          {questions.length === 0 && (
            <button
              type="button"
              onClick={() => void loadQuestions()}
              className="px-3 py-1.5 rounded-lg bg-white/[0.06] text-slate-100 hover:bg-white/[0.12] transition-colors shrink-0 cursor-pointer"
            >
              Retry
            </button>
          )}
        </div>
      )}

      {/* 3 Primary Stat Tiles with Big Numbers + Sparklines */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="glass-card p-4 lg:p-5 flex items-end justify-between gap-2 lg:gap-3 hover:border-white/[0.14] transition-colors">
          <div className="min-w-0">
            <div className="text-xs font-medium text-slate-400">Accuracy</div>
            <div
              className={`mt-1.5 font-mono text-xl sm:text-2xl lg:text-3xl font-bold tracking-tight tabular-nums ${
                metrics.totalRun > 0 ? 'text-[#34D399]' : 'accent-gradient-text'
              }`}
            >
              {metrics.totalRun > 0 && Number.isFinite(metrics.accuracyPct) ? `${metrics.accuracyPct}%` : '—'}
            </div>
            <div className="mt-1.5 text-xs text-slate-400 font-mono tabular-nums">
              {metrics.passedCount} / {metrics.totalRun} passed
            </div>
          </div>
          <Sparkline values={metrics.accuracySeries} color="#34D399" />
        </div>

        <div className="glass-card p-4 lg:p-5 flex items-end justify-between gap-2 lg:gap-3 hover:border-white/[0.14] transition-colors">
          <div className="min-w-0">
            <div className="text-xs font-medium text-slate-400">Avg Latency</div>
            <div
              className={`mt-1.5 font-mono text-xl sm:text-2xl lg:text-3xl font-bold tracking-tight tabular-nums ${
                metrics.avgLatencyMs > 5000
                  ? 'text-[#F87171]'
                  : metrics.avgLatencyMs > 2000
                    ? 'text-[#FBBF24]'
                    : 'accent-gradient-text'
              }`}
            >
              {metrics.totalRun > 0 && Number.isFinite(metrics.avgLatencyMs) ? `${metrics.avgLatencyMs} ms` : '—'}
            </div>
            <div className="mt-1.5 text-xs text-slate-400">End-to-end incl. tool calls</div>
          </div>
          <Sparkline values={metrics.latencySeries} color="#22D3EE" />
        </div>

        <div className="glass-card p-4 lg:p-5 flex items-end justify-between gap-2 lg:gap-3 hover:border-white/[0.14] transition-colors">
          <div className="min-w-0">
            <div className="text-xs font-medium text-slate-400">Est. Cost / Query</div>
            <div className="mt-1.5 font-mono text-xl sm:text-2xl lg:text-3xl font-bold tracking-tight accent-gradient-text tabular-nums truncate">
              {metrics.totalRun > 0 && Number.isFinite(metrics.avgCostUsd) ? `$${metrics.avgCostUsd.toFixed(6)}` : '—'}
            </div>
            <div className="mt-1.5 text-xs text-slate-400 font-mono tabular-nums truncate">
              {Number.isFinite(metrics.totalTokens) ? metrics.totalTokens.toLocaleString() : 0} tokens
            </div>
          </div>
          <Sparkline values={metrics.costSeries} color="#7C5CFF" />
        </div>
      </div>

      {/* Language Accuracy Strip */}
      {resultList.length > 0 && (
        <motion.div
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.2, ease: 'easeOut' }}
          className="glass-card p-5"
        >
          <div className="text-xs font-semibold tracking-tight text-slate-200 mb-3">
            Accuracy by Language Mix
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
            {langBreakdown.map((item) => (
              <div key={item.lang} className="glass-subcard p-3">
                <div className="text-xs text-slate-400">{item.lang}</div>
                <div className="font-mono text-lg font-bold text-slate-50 tabular-nums mt-0.5">
                  {item.pct !== null ? `${item.pct}%` : '—'}
                </div>
                <div className="font-mono text-[11px] text-slate-400 tabular-nums">
                  {item.passed}/{item.total}
                </div>
              </div>
            ))}
          </div>
        </motion.div>
      )}

      {/* Filters */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1.5">
          {LANG_FILTERS.map((lang) => (
            <button
              key={lang}
              type="button"
              onClick={() => setLangFilter(lang)}
              className={`min-h-[40px] px-3.5 rounded-full text-xs font-medium transition-all whitespace-nowrap cursor-pointer ${
                langFilter === lang
                  ? 'accent-gradient-bg text-[#07080C] font-semibold'
                  : 'bg-white/[0.04] border border-white/[0.08] text-slate-300 hover:bg-white/[0.08] hover:text-white'
              }`}
            >
              {lang}
            </button>
          ))}
        </div>

        <div className="flex gap-1.5">
          {(['all', 'passed', 'failed'] as const).map((st) => (
            <button
              key={st}
              type="button"
              onClick={() => setStatusFilter(st)}
              className={`min-h-[40px] px-3.5 rounded-full text-xs font-medium capitalize transition-colors whitespace-nowrap cursor-pointer ${
                statusFilter === st
                  ? 'bg-slate-100 text-[#07080C] font-semibold'
                  : 'bg-white/[0.04] border border-white/[0.08] text-slate-300 hover:bg-white/[0.08] hover:text-white'
              }`}
            >
              {st}
            </button>
          ))}
        </div>
      </div>

      {/* Questions & Results List */}
      <div className="space-y-2.5">
        {isLoadingQuestions ? (
          <div className="glass-card p-12 text-center space-y-3">
            <Loader2 className="w-6 h-6 text-[#22D3EE] animate-spin mx-auto" />
            <div className="text-sm font-medium text-slate-200">Loading 50-question benchmark suite...</div>
          </div>
        ) : visibleQuestions.length === 0 ? (
          <div className="glass-card p-12 text-center space-y-3">
            <div className="w-12 h-12 rounded-2xl bg-white/[0.04] border border-white/[0.08] flex items-center justify-center mx-auto">
              <BarChart3 className="w-6 h-6 text-slate-400" />
            </div>
            <div className="text-sm font-semibold text-slate-100">
              {questions.length === 0 ? 'No benchmark questions available' : 'No questions match the selected filters'}
            </div>
            <p className="text-xs text-slate-400 max-w-md mx-auto leading-relaxed">
              {questions.length === 0
                ? 'Tap Retry above to reload the benchmark dataset.'
                : 'Reset the language or pass/fail filter above, or run Quick 10 / Run All 50.'}
            </p>
          </div>
        ) : (
          visibleQuestions.map((q) => {
          const res = results[q.id];
          const isOpen = expandedId === q.id;
          return (
            <div key={q.id} className="glass-card overflow-hidden">
              <button
                type="button"
                onClick={() => setExpandedId(isOpen ? null : q.id)}
                className="w-full min-h-[58px] p-4 sm:px-5 text-left flex items-start justify-between gap-3 hover:bg-white/[0.03] transition-colors cursor-pointer"
              >
                <div className="space-y-1 min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                    <span className="font-mono font-semibold text-[#22D3EE]">{q.id}</span>
                    <span aria-hidden="true">·</span>
                    <span>{q.language}</span>
                    <span aria-hidden="true">·</span>
                    <span>{q.category}</span>
                  </div>
                  <div className="text-sm font-medium text-slate-100 leading-snug">
                    {q.question}
                  </div>
                </div>

                <div className="flex items-center gap-2.5 shrink-0 pt-0.5">
                  {res ? (
                    <div className="flex items-center gap-2">
                      <span
                        className={`font-mono text-xs tabular-nums hidden sm:inline ${
                          res.latencyMs > 5000
                            ? 'text-[#F87171]'
                            : res.latencyMs > 2000
                              ? 'text-[#FBBF24]'
                              : 'text-slate-300'
                        }`}
                      >
                        {res.latencyMs} ms
                      </span>
                      {res.passed ? (
                        <CheckCircle2 className="w-5 h-5 text-[#34D399]" />
                      ) : (
                        <XCircle className="w-5 h-5 text-[#F87171]" />
                      )}
                    </div>
                  ) : (
                    <span className="text-xs text-slate-500 font-mono">Pending</span>
                  )}
                  {isOpen ? (
                    <ChevronUp className="w-4 h-4 text-slate-400" />
                  ) : (
                    <ChevronDown className="w-4 h-4 text-slate-400" />
                  )}
                </div>
              </button>

              {isOpen && (
                <div className="px-4 sm:px-5 pb-5 pt-3 border-t border-white/[0.07] bg-black/25 space-y-3 text-xs break-words">
                  <div>
                    <div className="text-slate-400 mb-1">Expected Answer</div>
                    <div className="text-slate-200 leading-relaxed">{q.expectedAnswer}</div>
                  </div>

                  {res ? (
                    <>
                      <div>
                        <div className="text-slate-400 mb-1">Chatter Answer</div>
                        <div className="text-slate-50 leading-relaxed">{res.actualAnswer}</div>
                      </div>
                      <div className="flex flex-wrap gap-x-5 gap-y-1.5 pt-2.5 border-t border-dashed border-white/[0.1] text-slate-300 font-mono tabular-nums">
                        <span className={res.passed ? 'text-[#34D399]' : 'text-[#F87171]'}>
                          Result: {res.passed ? 'PASS' : 'FAIL'}
                        </span>
                        <span>Latency: {res.latencyMs} ms</span>
                        <span>
                          Tokens: {res.promptTokens} in / {res.candidatesTokens} out
                        </span>
                        <span>Cost: ${res.estimatedCostUsd.toFixed(6)}</span>
                        <span>Tools: {res.toolsCalled.join(', ') || 'none'}</span>
                      </div>
                      <div className="text-slate-400">Evaluator note: {res.reason}</div>
                    </>
                  ) : (
                    <div className="text-slate-500">
                      Not run yet. Tap Run All 50 or Quick 10 above.
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })
        )}
      </div>
    </div>
  );
}
