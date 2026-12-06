import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Check, Loader2, RotateCcw, Save } from 'lucide-react';
import type {
  AgentVoice,
  AppSettings,
  ForecastRecord,
  ReplyLanguage,
  SopRecord,
  SpeechLanguageCode,
  TicketRecord,
  Warehouse,
} from '../types';

interface SettingsScreenProps {
  settings: AppSettings;
  onSettingsSaved: (updated: AppSettings) => void;
  onDataReset: () => void;
}

const VOICES: AgentVoice[] = ['Zephyr', 'Kore', 'Puck', 'Charon', 'Fenrir'];
const WAREHOUSES: Array<Warehouse | 'All'> = ['All', 'Chennai', 'Delhi', 'Pune'];

export function SettingsScreen({
  settings,
  onSettingsSaved,
  onDataReset,
}: SettingsScreenProps) {
  const [erpBaseUrl, setErpBaseUrl] = useState(settings.erpBaseUrl);
  const [itsmBaseUrl, setItsmBaseUrl] = useState(settings.itsmBaseUrl);
  const [voiceName, setVoiceName] = useState<AgentVoice>(settings.voiceName);
  const [speechLanguageCode, setSpeechLanguageCode] = useState<SpeechLanguageCode>(
    settings.speechLanguageCode || 'en-IN'
  );
  const [replyLanguage, setReplyLanguage] = useState<ReplyLanguage>(
    settings.replyLanguage || 'Tanglish'
  );
  const [defaultWarehouse, setDefaultWarehouse] = useState<Warehouse | 'All'>(
    settings.defaultWarehouse
  );

  const [isSaving, setIsSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [isResetting, setIsResetting] = useState(false);
  const [dataTab, setDataTab] = useState<'forecasts' | 'sops' | 'tickets'>('forecasts');
  const [isLoadingSummary, setIsLoadingSummary] = useState(true);
  const [summaryError, setSummaryError] = useState<string | null>(null);
  const [dataSummary, setDataSummary] = useState<{
    forecasts: ForecastRecord[];
    sops: SopRecord[];
    tickets: TicketRecord[];
  } | null>(null);

  useEffect(() => {
    setErpBaseUrl(settings.erpBaseUrl);
    setItsmBaseUrl(settings.itsmBaseUrl);
    setVoiceName(settings.voiceName);
    setSpeechLanguageCode(settings.speechLanguageCode || 'en-IN');
    setReplyLanguage(settings.replyLanguage || 'Tanglish');
    setDefaultWarehouse(settings.defaultWarehouse);
  }, [settings]);

  const loadDataSummary = useCallback(async () => {
    setIsLoadingSummary(true);
    setSummaryError(null);
    try {
      const r = await fetch('/api/data/summary');
      if (!r.ok) {
        throw new Error(`Failed to load grounding datasets (HTTP ${r.status}).`);
      }
      const d = (await r.json()) as {
        forecasts?: ForecastRecord[];
        sops?: SopRecord[];
        tickets?: TicketRecord[];
      };
      setDataSummary({
        forecasts: Array.isArray(d.forecasts) ? d.forecasts : [],
        sops: Array.isArray(d.sops) ? d.sops : [],
        tickets: Array.isArray(d.tickets) ? d.tickets : [],
      });
    } catch (err) {
      setSummaryError(err instanceof Error ? err.message : 'Failed to load datasets.');
    } finally {
      setIsLoadingSummary(false);
    }
  }, []);

  useEffect(() => {
    void loadDataSummary();
  }, [loadDataSummary]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSaving(true);
    setSavedNotice(false);
    setSaveError(null);
    try {
      const res = await fetch('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          erpBaseUrl,
          itsmBaseUrl,
          voiceName,
          speechLanguageCode,
          replyLanguage,
          defaultWarehouse,
        }),
      });
      const data = (await res.json()) as AppSettings & { error?: string };
      if (!res.ok) {
        throw new Error(data.error || `Failed to save settings (HTTP ${res.status}).`);
      }
      onSettingsSaved(data);
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 2500);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Failed to save settings.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleReset = async () => {
    setIsResetting(true);
    setSaveError(null);
    try {
      const res = await fetch('/api/settings/reset', { method: 'POST' });
      if (!res.ok) {
        throw new Error(`Failed to reset seeded data (HTTP ${res.status}).`);
      }
      await loadDataSummary();
      onDataReset();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Failed to reset demo data.');
    } finally {
      setIsResetting(false);
    }
  };

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 pt-5 pb-28 md:pb-12 space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-[-0.025em] text-slate-50">
          Settings
        </h1>
        <p className="mt-1 text-xs text-slate-400">
          Configure ERP & ITSM action endpoints, Live voice persona, and inspect seeded warehouse records
        </p>
      </div>

      <form onSubmit={handleSave} className="glass-card p-5 sm:p-6 space-y-6">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <label className="block space-y-1.5">
            <span className="text-xs font-semibold text-slate-200">ERP_BASE_URL</span>
            <input
              type="url"
              value={erpBaseUrl}
              onChange={(e) => setErpBaseUrl(e.target.value)}
              placeholder="Leave blank for In-App Mock ERP"
              className="w-full min-h-[48px] px-3.5 rounded-xl bg-[#07080C]/80 border border-white/[0.11] text-sm text-slate-100 font-mono placeholder:font-sans placeholder:text-slate-500 focus:outline-none focus:border-[#22D3EE]/70 transition-colors"
            />
            <span className="block text-[11px] text-slate-400">
              Receives POST /stock-transfers and POST /purchase-orders
            </span>
          </label>

          <label className="block space-y-1.5">
            <span className="text-xs font-semibold text-slate-200">ITSM_BASE_URL</span>
            <input
              type="url"
              value={itsmBaseUrl}
              onChange={(e) => setItsmBaseUrl(e.target.value)}
              placeholder="Leave blank for In-App Mock ITSM"
              className="w-full min-h-[48px] px-3.5 rounded-xl bg-[#07080C]/80 border border-white/[0.11] text-sm text-slate-100 font-mono placeholder:font-sans placeholder:text-slate-500 focus:outline-none focus:border-[#22D3EE]/70 transition-colors"
            />
            <span className="block text-[11px] text-slate-400">
              Receives POST /tickets and PATCH /tickets/:id
            </span>
          </label>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <label className="block space-y-2">
            <span className="block text-xs font-semibold text-slate-200">
              Live Speech Language
            </span>
            <select
              value={speechLanguageCode}
              onChange={(e) => setSpeechLanguageCode(e.target.value as SpeechLanguageCode)}
              className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#07080C]/80 border border-white/[0.11] text-sm text-slate-100 focus:outline-none focus:border-[#22D3EE]/70 transition-colors"
            >
              <option value="en-IN">en-IN (Indian English · Tanglish/Hinglish)</option>
              <option value="ta-IN">ta-IN (Tamil)</option>
              <option value="hi-IN">hi-IN (Hindi)</option>
            </select>
            <span className="block text-[11px] text-slate-400">
              en-IN or ta-IN can be paired with Reply Language
            </span>
          </label>

          <label className="block space-y-2">
            <span className="block text-xs font-semibold text-slate-200">
              Reply Language
            </span>
            <select
              value={replyLanguage}
              onChange={(e) => setReplyLanguage(e.target.value as ReplyLanguage)}
              className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#07080C]/80 border border-white/[0.11] text-sm text-slate-100 focus:outline-none focus:border-[#22D3EE]/70 transition-colors"
            >
              <option value="Tanglish">Tanglish (Roman Tamil + English)</option>
              <option value="Hinglish">Hinglish (Roman Hindi + English)</option>
              <option value="Tamil">Tamil (தமிழ்)</option>
              <option value="Hindi">Hindi (हिन्दी)</option>
              <option value="English">English</option>
              <option value="Auto">Auto (Mirror User Language)</option>
            </select>
            <span className="block text-[11px] text-slate-400">
              Locks Chatter&apos;s output language regardless of STT script
            </span>
          </label>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          <div className="space-y-2">
            <span className="block text-xs font-semibold text-slate-200">
              Live Voice Persona
            </span>
            <div className="flex flex-wrap gap-2">
              {VOICES.map((v) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => setVoiceName(v)}
                  className={`min-h-[42px] px-3.5 rounded-xl text-xs font-medium transition-all cursor-pointer ${
                    voiceName === v
                      ? 'accent-gradient-bg text-[#07080C] font-semibold'
                      : 'bg-white/[0.04] border border-white/[0.09] text-slate-300 hover:bg-white/[0.08] hover:text-white'
                  }`}
                >
                  {v}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-2">
            <span className="block text-xs font-semibold text-slate-200">
              Default Hub Focus
            </span>
            <div className="flex flex-wrap gap-2">
              {WAREHOUSES.map((wh) => (
                <button
                  key={wh}
                  type="button"
                  onClick={() => setDefaultWarehouse(wh)}
                  className={`min-h-[42px] px-3.5 rounded-xl text-xs font-medium transition-all cursor-pointer ${
                    defaultWarehouse === wh
                      ? 'accent-gradient-bg text-[#07080C] font-semibold'
                      : 'bg-white/[0.04] border border-white/[0.09] text-slate-300 hover:bg-white/[0.08] hover:text-white'
                  }`}
                >
                  {wh}
                </button>
              ))}
            </div>
          </div>
        </div>

        {saveError && (
          <div className="rounded-2xl bg-[#F87171]/10 border border-[#F87171]/35 p-3.5 flex items-center gap-2.5 text-xs text-[#FCA5A5]">
            <AlertTriangle className="w-4 h-4 text-[#F87171] shrink-0" />
            <span>{saveError}</span>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-white/[0.08]">
          <button
            type="button"
            onClick={handleReset}
            disabled={isResetting}
            className="min-h-[46px] px-4 rounded-xl bg-white/[0.04] border border-white/[0.09] text-slate-200 text-xs font-medium inline-flex items-center gap-2 hover:bg-white/[0.08] hover:border-white/[0.18] transition-colors cursor-pointer disabled:opacity-50"
          >
            <RotateCcw className={`w-4 h-4 ${isResetting ? 'animate-spin' : ''}`} />
            <span>Reset Seeded Demo Data</span>
          </button>

          <button
            type="submit"
            disabled={isSaving}
            className="min-h-[46px] px-5 rounded-xl accent-gradient-bg text-[#07080C] font-semibold text-sm inline-flex items-center gap-2 hover:brightness-110 transition-all cursor-pointer shadow-[0_8px_24px_-6px_rgba(34,211,238,0.45)] disabled:opacity-50"
          >
            {savedNotice ? <Check className="w-4 h-4" /> : <Save className="w-4 h-4" />}
            <span>{savedNotice ? 'Saved' : isSaving ? 'Saving...' : 'Save Settings'}</span>
          </button>
        </div>
      </form>

      {/* Seeded Data Explorer */}
      <section className="glass-card p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold tracking-tight text-slate-100">
              In-App Grounding Datasets
            </h2>
            <p className="text-xs text-slate-400">
              Live warehouse records queried via Gemini function calling
            </p>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                ['forecasts', `Forecasts (${dataSummary?.forecasts.length ?? 60})`],
                ['sops', `SOPs (${dataSummary?.sops.length ?? 8})`],
                ['tickets', `Tickets (${dataSummary?.tickets.length ?? 15})`],
              ] as const
            ).map(([tabKey, label]) => (
              <button
                key={tabKey}
                type="button"
                onClick={() => setDataTab(tabKey)}
                className={`min-h-[40px] px-3.5 rounded-full text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  dataTab === tabKey
                    ? 'bg-slate-100 text-[#07080C] font-semibold'
                    : 'bg-white/[0.04] border border-white/[0.08] text-slate-300 hover:bg-white/[0.08] hover:text-white'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {isLoadingSummary ? (
          <div className="py-10 text-center space-y-2">
            <Loader2 className="w-5 h-5 text-[#22D3EE] animate-spin mx-auto" />
            <div className="text-xs text-slate-300">Loading warehouse datasets...</div>
          </div>
        ) : summaryError ? (
          <div className="rounded-2xl bg-[#F87171]/10 border border-[#F87171]/35 p-4 flex items-center justify-between gap-3 text-xs text-[#FCA5A5]">
            <span>{summaryError}</span>
            <button
              type="button"
              onClick={() => void loadDataSummary()}
              className="px-3 py-1.5 rounded-lg bg-white/[0.06] text-slate-100 hover:bg-white/[0.12] transition-colors shrink-0 cursor-pointer"
            >
              Retry
            </button>
          </div>
        ) : null}

        {!isLoadingSummary && !summaryError && dataSummary && dataTab === 'forecasts' && (
          dataSummary.forecasts.length === 0 ? (
            <div className="glass-subcard p-6 text-center text-xs text-slate-400">
              No forecast records loaded.
            </div>
          ) : (
            <div className="overflow-x-auto max-h-80 overflow-y-auto rounded-2xl border border-white/[0.08] bg-black/25">
              <table className="w-full min-w-[520px] text-left text-xs">
                <thead className="bg-[#0B0D14] text-slate-400 sticky top-0 border-b border-white/[0.07]">
                  <tr>
                    <th className="p-3 font-medium">SKU</th>
                    <th className="p-3 font-medium">Item</th>
                    <th className="p-3 font-medium">Hub</th>
                    <th className="p-3 font-medium text-right">Stock</th>
                    <th className="p-3 font-medium text-right">7d Demand</th>
                    <th className="p-3 font-medium text-right">Cover</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.06]">
                  {dataSummary.forecasts.map((f) => (
                    <tr
                      key={`${f.sku}-${f.warehouse}`}
                      className="hover:bg-white/[0.03] transition-colors"
                    >
                      <td className="p-3 font-mono text-[#22D3EE]">{f.sku || '—'}</td>
                      <td className="p-3 text-slate-200">{f.name || '—'}</td>
                      <td className="p-3 text-slate-300">{f.warehouse || '—'}</td>
                      <td className="p-3 font-mono text-right tabular-nums text-slate-100">
                        {Number.isFinite(f.stockOnHand) ? f.stockOnHand : 0} {f.unit || ''}
                      </td>
                      <td className="p-3 font-mono text-right tabular-nums text-slate-300">
                        {Number.isFinite(f.total7DayDemand) ? f.total7DayDemand : 0}
                      </td>
                      <td
                        className={`p-3 font-mono text-right tabular-nums ${
                          f.daysOfCover < 3 ? 'text-[#F87171] font-semibold' : 'text-[#34D399]'
                        }`}
                      >
                        {Number.isFinite(f.daysOfCover) ? `${f.daysOfCover}d` : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        )}

        {!isLoadingSummary && !summaryError && dataSummary && dataTab === 'sops' && (
          dataSummary.sops.length === 0 ? (
            <div className="glass-subcard p-6 text-center text-xs text-slate-400">
              No SOP records loaded.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {dataSummary.sops.map((s) => (
                <div key={s.id} className="glass-subcard p-4 space-y-1.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-semibold text-[#22D3EE]">{s.id || '—'}</span>
                    <span className="text-slate-400 font-mono">{s.sla || '—'}</span>
                  </div>
                  <div className="font-semibold text-slate-100">{s.title || '—'}</div>
                  <p className="text-slate-400 leading-relaxed">{s.summary || '—'}</p>
                </div>
              ))}
            </div>
          )
        )}

        {!isLoadingSummary && !summaryError && dataSummary && dataTab === 'tickets' && (
          dataSummary.tickets.length === 0 ? (
            <div className="glass-subcard p-6 text-center text-xs text-slate-400">
              No ITSM tickets loaded.
            </div>
          ) : (
            <div className="space-y-2 max-h-80 overflow-y-auto">
              {dataSummary.tickets.map((t) => (
                <div
                  key={t.id}
                  className="glass-subcard p-3.5 flex flex-wrap items-center justify-between gap-2 text-xs"
                >
                  <div className="space-y-0.5 min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono font-semibold text-[#22D3EE]">{t.id || '—'}</span>
                      <span className="text-slate-400">· {t.warehouse || '—'}</span>
                      <span className="text-slate-400">· {t.priority || '—'}</span>
                    </div>
                    <div className="text-slate-200 break-words">{t.summary || '—'}</div>
                  </div>
                  <span className="font-mono text-slate-300 shrink-0">{t.status || '—'}</span>
                </div>
              ))}
            </div>
          )
        )}
      </section>
    </div>
  );
}
