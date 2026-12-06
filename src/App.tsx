import { useCallback, useEffect, useState } from 'react';
import { BarChart3, ClipboardList, Mic, Settings } from 'lucide-react';
import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import { AuditLogScreen } from './components/AuditLogScreen';
import { BenchmarkScreen } from './components/BenchmarkScreen';
import { SettingsScreen } from './components/SettingsScreen';
import { TalkScreen } from './components/TalkScreen';
import type { AppSettings, AuditLogEntry, ReplyLanguage } from './types';

type TabId = 'talk' | 'audit' | 'benchmark' | 'settings';

const TABS: Array<{ id: TabId; label: string; icon: typeof Mic }> = [
  { id: 'talk', label: 'Talk', icon: Mic },
  { id: 'audit', label: 'Audit Log', icon: ClipboardList },
  { id: 'benchmark', label: 'Benchmark', icon: BarChart3 },
  { id: 'settings', label: 'Settings', icon: Settings },
];

export default function App() {
  const [activeTab, setActiveTab] = useState<TabId>('talk');
  const [auditEntries, setAuditEntries] = useState<AuditLogEntry[]>([]);
  const [isLoadingAudit, setIsLoadingAudit] = useState(false);
  const [auditError, setAuditError] = useState<string | null>(null);
  const [settings, setSettings] = useState<AppSettings>({
    erpBaseUrl: '',
    itsmBaseUrl: '',
    voiceName: 'Zephyr',
    speechLanguageCode: 'en-IN',
    replyLanguage: 'Tanglish',
    defaultWarehouse: 'All',
  });

  const fetchAudit = useCallback(async () => {
    setIsLoadingAudit(true);
    setAuditError(null);
    try {
      const res = await fetch('/api/audit');
      const data = (await res.json()) as { entries?: AuditLogEntry[]; error?: string };
      if (!res.ok) {
        throw new Error(data.error || `Failed to load audit log (HTTP ${res.status})`);
      }
      if (Array.isArray(data.entries)) setAuditEntries(data.entries);
    } catch (err) {
      setAuditError(err instanceof Error ? err.message : 'Failed to load audit log.');
    } finally {
      setIsLoadingAudit(false);
    }
  }, []);

  const fetchSettings = useCallback(async () => {
    try {
      const res = await fetch('/api/settings');
      if (!res.ok) return;
      const data = (await res.json()) as AppSettings;
      if (data && data.voiceName) setSettings(data);
    } catch {
      // Fall back to default settings
    }
  }, []);

  useEffect(() => {
    void fetchAudit();
    void fetchSettings();
  }, [fetchAudit, fetchSettings]);

  const handleClearAudit = async () => {
    setAuditError(null);
    try {
      const res = await fetch('/api/audit', { method: 'DELETE' });
      if (!res.ok) {
        throw new Error(`Failed to clear audit log (HTTP ${res.status})`);
      }
      setAuditEntries([]);
    } catch (err) {
      setAuditError(err instanceof Error ? err.message : 'Failed to clear audit log.');
    }
  };

  const handleReplyLanguageChange = useCallback(async (replyLanguage: ReplyLanguage) => {
    setSettings((prev) => ({ ...prev, replyLanguage }));
    try {
      const res = await fetch('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ replyLanguage }),
      });
      if (!res.ok) return;
      const updated = (await res.json()) as AppSettings;
      if (updated && updated.replyLanguage) {
        setSettings(updated);
      }
    } catch {
      // Keep optimistic selection
    }
  }, []);

  return (
    <MotionConfig reducedMotion="user">
      <div
        className={`chatter-canvas text-slate-100 flex flex-col overflow-x-hidden ${
          activeTab === 'talk' ? 'min-h-dvh lg:h-dvh lg:overflow-hidden' : 'min-h-screen'
        }`}
      >
        {/* Ambient radial glows + faint noise layer */}
        <div
          aria-hidden="true"
          className="chatter-ambient fixed inset-0 pointer-events-none z-0"
        />
        <div
          aria-hidden="true"
          className="chatter-noise fixed inset-0 pointer-events-none z-0"
        />

        {/* Glass Top Nav Bar */}
        <header className="sticky top-0 shrink-0 z-30 h-16 bg-[#07080C]/75 backdrop-blur-xl border-b border-white/[0.08] shadow-[inset_0_-1px_0_rgba(255,255,255,0.03)]">
          <div className="max-w-7xl mx-auto h-full px-4 sm:px-6 flex items-center justify-between gap-4 sm:gap-8">
            {/* Zone 1: Brand wordmark + small gradient dot */}
            <button
              type="button"
              onClick={() => setActiveTab('talk')}
              className="flex items-center gap-2.5 text-lg font-semibold tracking-[-0.03em] text-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <span
                aria-hidden="true"
                className="w-2.5 h-2.5 rounded-full accent-gradient-bg shadow-[0_0_12px_rgba(124,92,255,0.75)]"
              />
              <span>Chatter</span>
            </button>

            {/* Zone 2: Pill-style tabs with active gradient underline */}
            <nav
              className="hidden md:flex items-center gap-1 p-1 rounded-full bg-white/[0.03] border border-white/[0.08]"
              aria-label="Primary"
            >
              {TABS.map((tab) => {
                const isActive = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setActiveTab(tab.id)}
                    className={`relative min-h-[38px] px-4 py-1.5 rounded-full text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      isActive
                        ? 'text-slate-50 bg-white/[0.08]'
                        : 'text-slate-400 hover:text-slate-100'
                    }`}
                  >
                    <span>
                      {tab.label}
                      {tab.id === 'audit' && auditEntries.length > 0
                        ? ` (${auditEntries.length})`
                        : ''}
                    </span>
                    {isActive && (
                      <motion.span
                        layoutId="nav-active-underline"
                        transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
                        className="absolute left-3.5 right-3.5 bottom-0.5 h-[2px] rounded-full accent-gradient-bg"
                      />
                    )}
                  </button>
                );
              })}
            </nav>

            {/* Zone 3: Live · Gemini status chip */}
            <div className="shrink-0">
              <button
                type="button"
                onClick={() => setActiveTab('talk')}
                className="min-h-[36px] px-3.5 py-1.5 rounded-full bg-white/[0.04] border border-white/[0.09] text-xs font-medium text-slate-200 inline-flex items-center gap-2 hover:bg-white/[0.08] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <span className="relative flex h-2 w-2">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[#34D399] opacity-75" />
                  <span className="relative inline-flex rounded-full h-2 w-2 bg-[#34D399]" />
                </span>
                <span>Live · Gemini</span>
              </button>
            </div>
          </div>
        </header>

        {/* Main Content */}
        <main
          className={`relative z-10 flex-1 ${
            activeTab === 'talk'
              ? 'min-h-0 flex flex-col pb-[calc(4rem+max(0.5rem,env(safe-area-inset-bottom)))] md:pb-0'
              : ''
          }`}
        >
          <div
            className={
              activeTab === 'talk' ? 'flex-1 min-h-0 flex flex-col' : 'hidden'
            }
          >
            <TalkScreen
              isActiveTab={activeTab === 'talk'}
              defaultWarehouse={settings.defaultWarehouse}
              replyLanguage={settings.replyLanguage}
              onReplyLanguageChange={handleReplyLanguageChange}
              onAuditUpdated={fetchAudit}
            />
          </div>

          <AnimatePresence mode="wait">
            {activeTab === 'audit' && (
              <motion.div
                key="audit"
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
              >
                <AuditLogScreen
                  entries={auditEntries}
                  isLoading={isLoadingAudit}
                  error={auditError}
                  onRefresh={fetchAudit}
                  onClear={handleClearAudit}
                />
              </motion.div>
            )}
            {activeTab === 'benchmark' && (
              <motion.div
                key="benchmark"
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
              >
                <BenchmarkScreen />
              </motion.div>
            )}
            {activeTab === 'settings' && (
              <motion.div
                key="settings"
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
              >
                <SettingsScreen
                  settings={settings}
                  onSettingsSaved={(updated) => setSettings(updated)}
                  onDataReset={fetchAudit}
                />
              </motion.div>
            )}
          </AnimatePresence>
        </main>

        {/* Mobile Fixed Bottom Thumb-Zone Tab Bar (<= 15% viewport height) */}
        <nav
          aria-label="Mobile Navigation"
          className="md:hidden fixed bottom-0 left-0 right-0 z-40 bg-[#07080C]/90 backdrop-blur-xl border-t border-white/[0.08] pb-safe"
        >
          <div className="grid grid-cols-4 h-16 items-center">
            {TABS.map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`relative min-h-[48px] flex flex-col items-center justify-center gap-1 transition-colors cursor-pointer ${
                    isActive ? 'text-slate-50' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {isActive && (
                    <span className="absolute top-0 left-4 right-4 h-[2px] rounded-full accent-gradient-bg" />
                  )}
                  <div className="relative">
                    <Icon
                      className={`w-5 h-5 ${isActive ? 'text-[#22D3EE]' : ''}`}
                    />
                    {tab.id === 'audit' && auditEntries.length > 0 && (
                      <span className="absolute -top-1.5 -right-2.5 font-mono text-[10px] font-bold text-[#22D3EE] tabular-nums">
                        {auditEntries.length}
                      </span>
                    )}
                  </div>
                  <span className="text-[11px] font-medium tracking-tight whitespace-nowrap">
                    {tab.label}
                  </span>
                </button>
              );
            })}
          </div>
        </nav>
      </div>
    </MotionConfig>
  );
}
