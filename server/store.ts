import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  ActionType,
  AppSettings,
  AuditLogEntry,
  BenchmarkQuestion,
  ForecastRecord,
  PendingAction,
  SopRecord,
  SourceReference,
  TicketPriority,
  TicketRecord,
  TicketStatus,
  Warehouse,
} from '../src/types.ts';
import { normalizeTranscript } from '../src/utils/normalize.ts';

function loadJson<T>(relativePath: string): T {
  const fullPath = path.resolve(process.cwd(), relativePath);
  const raw = fs.readFileSync(fullPath, 'utf-8');
  return JSON.parse(raw) as T;
}

const SETTINGS_FILE = path.join(os.tmpdir(), 'chatter-settings.json');

export function validateExternalUrl(raw: string): { ok: boolean; normalized: string; error?: string } {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return { ok: true, normalized: '' };

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, normalized: '', error: `Invalid URL "${trimmed}". Use a valid http:// or https:// endpoint.` };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, normalized: '', error: `Unsupported protocol "${parsed.protocol}". Only http:// and https:// are allowed.` };
  }

  const host = parsed.hostname.toLowerCase();
  const isPrivateOrLocal =
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host === '[::1]' ||
    host.startsWith('169.254.') ||
    host.startsWith('10.') ||
    host.startsWith('192.168.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host);

  if (isPrivateOrLocal) {
    return {
      ok: false,
      normalized: '',
      error: `Private or loopback endpoint host "${host}" is not allowed.`,
    };
  }

  return { ok: true, normalized: trimmed };
}

class WarehouseStore {
  private forecasts: ForecastRecord[] = [];
  private sops: SopRecord[] = [];
  private tickets: TicketRecord[] = [];
  private benchmarkQuestions: BenchmarkQuestion[] = [];
  private auditLog: AuditLogEntry[] = [];
  private pendingActions = new Map<string, PendingAction>();
  private resolvingActionIds = new Set<string>();
  private settings: AppSettings = {
    erpBaseUrl: process.env.ERP_BASE_URL || '',
    itsmBaseUrl: process.env.ITSM_BASE_URL || '',
    voiceName: 'Zephyr',
    speechLanguageCode: 'en-IN',
    replyLanguage: 'Tanglish',
    defaultWarehouse: 'All',
  };
  private ticketCounter = 216;
  private transferCounter = 4100;
  private poCounter = 7800;
  private lastTextClarificationSku: string | undefined;
  private lastTextClarificationQuery: string | undefined;

  constructor() {
    this.seed();
    this.loadPersistedSettings();
  }

  private loadPersistedSettings() {
    try {
      if (fs.existsSync(SETTINGS_FILE)) {
        const raw = fs.readFileSync(SETTINGS_FILE, 'utf-8');
        const saved = JSON.parse(raw) as Partial<AppSettings>;
        this.settings = {
          ...this.settings,
          ...saved,
        };
      }
    } catch {
      // Ignore corrupt or unavailable tmp settings file
    }
  }

  private persistSettings() {
    try {
      fs.writeFileSync(SETTINGS_FILE, JSON.stringify(this.settings, null, 2), 'utf-8');
    } catch {
      // Ignore read-only filesystem errors
    }
  }

  public seed() {
    this.forecasts = loadJson<ForecastRecord[]>('src/data/forecasts.json');
    this.sops = loadJson<SopRecord[]>('src/data/sops.json');
    this.tickets = loadJson<TicketRecord[]>('src/data/tickets.json');
    this.benchmarkQuestions = loadJson<BenchmarkQuestion[]>('src/data/benchmark.json');
    this.ticketCounter = 216;
  }

  public resetAll() {
    this.seed();
    this.auditLog = [];
    this.pendingActions.clear();
    this.resolvingActionIds.clear();
    this.lastTextClarificationSku = undefined;
    this.lastTextClarificationQuery = undefined;
  }

  public setLastTextClarificationSku(sku?: string) {
    this.lastTextClarificationSku = sku;
  }

  public getLastTextClarificationSku(): string | undefined {
    return this.lastTextClarificationSku;
  }

  public setLastTextClarificationQuery(query?: string) {
    this.lastTextClarificationQuery = query;
  }

  public getLastTextClarificationQuery(): string | undefined {
    return this.lastTextClarificationQuery;
  }

  public getSettings(): AppSettings {
    return { ...this.settings };
  }

  public updateSettings(patch: Partial<AppSettings>): AppSettings {
    const cleanPatch: Partial<AppSettings> = {};
    for (const [k, v] of Object.entries(patch)) {
      if (v !== undefined) {
        (cleanPatch as Record<string, unknown>)[k] = v;
      }
    }
    this.settings = {
      ...this.settings,
      ...cleanPatch,
    };
    this.persistSettings();
    return this.getSettings();
  }

  public getForecasts(): ForecastRecord[] {
    return this.forecasts;
  }

  public getSops(): SopRecord[] {
    return this.sops;
  }

  public getTicketsList(): TicketRecord[] {
    return this.tickets;
  }

  public getBenchmarkQuestions(): BenchmarkQuestion[] {
    return this.benchmarkQuestions;
  }

  public getAuditLog(): AuditLogEntry[] {
    return this.auditLog;
  }

  public clearAuditLog() {
    this.auditLog = [];
  }

  public parseValidWarehouse(w: unknown): Warehouse | null {
    const raw = String(w ?? '').trim();
    if (!raw) return null;
    const norm = normalizeTranscript(raw);
    if (norm.hubs.length > 0) return norm.hubs[0];
    return null;
  }

  public findValidSku(skuRaw: unknown): string | null {
    const raw = String(skuRaw ?? '').trim();
    if (!raw) return null;
    const norm = normalizeTranscript(raw);
    const candidate = (norm.skus[0] || raw).toUpperCase();
    const exact = this.forecasts.find((f) => f.sku.toUpperCase() === candidate);
    return exact ? exact.sku : null;
  }

  public validateActionArgs(
    action: ActionType,
    params: Record<string, unknown>
  ): { ok: true; cleanParams: Record<string, unknown> } | { ok: false; error: string } {
    if (action === 'create_stock_transfer') {
      const fromWh = this.parseValidWarehouse(params.from);
      const toWh = this.parseValidWarehouse(params.to);
      if (!fromWh) {
        return {
          ok: false,
          error: `Invalid source hub "${String(params.from ?? '')}". Hub must be Chennai, Delhi, or Pune.`,
        };
      }
      if (!toWh) {
        return {
          ok: false,
          error: `Invalid destination hub "${String(params.to ?? '')}". Hub must be Chennai, Delhi, or Pune.`,
        };
      }
      if (fromWh === toWh) {
        return {
          ok: false,
          error: `Source and destination hubs cannot both be ${fromWh}.`,
        };
      }
      const sku = this.findValidSku(params.sku);
      if (!sku) {
        return {
          ok: false,
          error: `SKU "${String(params.sku ?? '')}" does not exist in our catalog (valid SKUs are SKU-101 to SKU-120).`,
        };
      }
      const qty = Number(params.qty);
      if (!Number.isFinite(qty) || qty <= 0 || !Number.isInteger(qty)) {
        return {
          ok: false,
          error: `Invalid quantity "${String(params.qty ?? '')}". Quantity must be a positive whole number.`,
        };
      }
      const srcRec = this.forecasts.find((f) => f.sku === sku && f.warehouse === fromWh);
      if (srcRec && qty > srcRec.stockOnHand) {
        return {
          ok: false,
          error: `Insufficient stock in ${fromWh} for ${sku}: only ${srcRec.stockOnHand} ${srcRec.unit} on hand.`,
        };
      }
      return {
        ok: true,
        cleanParams: { from: fromWh, to: toWh, sku, qty },
      };
    }

    if (action === 'raise_purchase_order') {
      const wh = this.parseValidWarehouse(params.warehouse);
      if (!wh) {
        return {
          ok: false,
          error: `Invalid warehouse "${String(params.warehouse ?? '')}". Hub must be Chennai, Delhi, or Pune.`,
        };
      }
      const sku = this.findValidSku(params.sku);
      if (!sku) {
        return {
          ok: false,
          error: `SKU "${String(params.sku ?? '')}" does not exist in our catalog (valid SKUs are SKU-101 to SKU-120).`,
        };
      }
      const qty = Number(params.qty);
      if (!Number.isFinite(qty) || qty <= 0 || !Number.isInteger(qty)) {
        return {
          ok: false,
          error: `Invalid quantity "${String(params.qty ?? '')}". Quantity must be a positive whole number.`,
        };
      }
      return {
        ok: true,
        cleanParams: { sku, qty, warehouse: wh },
      };
    }

    if (action === 'create_ticket') {
      const wh = this.parseValidWarehouse(params.warehouse);
      if (!wh) {
        return {
          ok: false,
          error: `Invalid warehouse "${String(params.warehouse ?? '')}". Hub must be Chennai, Delhi, or Pune.`,
        };
      }
      const summary = String(params.summary ?? '').trim();
      if (summary.length < 3) {
        return {
          ok: false,
          error: 'Ticket summary is too short. Please describe the floor issue.',
        };
      }
      const priority = this.normalizePriority(params.priority);
      return {
        ok: true,
        cleanParams: { warehouse: wh, summary, priority },
      };
    }

    // update_ticket
    const ticketId = String(params.id ?? '').trim().toUpperCase();
    const found = this.tickets.find((t) => t.id.toUpperCase() === ticketId);
    if (!found) {
      return {
        ok: false,
        error: `Ticket "${ticketId || 'unknown'}" was not found in ITSM records.`,
      };
    }
    const newStatus = this.normalizeStatus(params.status);
    return {
      ok: true,
      cleanParams: { id: found.id, status: newStatus },
    };
  }

  public lookupForecast(
    sku?: string,
    warehouse?: string
  ): { records: ForecastRecord[]; sources: SourceReference[]; note?: string } {
    let targetWh = warehouse?.trim();

    if (targetWh && targetWh.toLowerCase() !== 'all') {
      const parsedWh = this.parseValidWarehouse(targetWh);
      if (!parsedWh) {
        return {
          records: [],
          sources: [],
          note: `No forecast data exists for warehouse "${targetWh}". Supported warehouses are Chennai, Delhi, and Pune only.`,
        };
      }
      targetWh = parsedWh;
    } else {
      targetWh = undefined;
    }

    const rawSku = sku?.trim() || '';
    const normSku = rawSku ? normalizeTranscript(rawSku) : null;
    const qSku = (normSku?.skus[0] || rawSku).toLowerCase();

    let matches = this.forecasts.filter((item) => {
      const whMatch = !targetWh || item.warehouse.toLowerCase() === targetWh.toLowerCase();
      if (!qSku) return whMatch;
      const skuMatch =
        item.sku.toLowerCase() === qSku ||
        item.sku.toLowerCase().includes(qSku) ||
        qSku.includes(item.sku.toLowerCase()) ||
        item.name.toLowerCase().includes(qSku);
      return whMatch && skuMatch;
    });

    if (matches.length === 0 && qSku) {
      // Tokenized fuzzy fallback on item name
      const tokens = qSku.split(/\s+/).filter((t) => t.length > 2);
      if (tokens.length > 0) {
        matches = this.forecasts.filter((item) => {
          const whMatch = !targetWh || item.warehouse.toLowerCase() === targetWh.toLowerCase();
          const nameLower = item.name.toLowerCase();
          return whMatch && tokens.every((t) => nameLower.includes(t));
        });
      }
    }

    if (matches.length === 0) {
      const looksLikeSkuCode = /^sku-\d+/i.test(qSku);
      return {
        records: [],
        sources: [],
        note: looksLikeSkuCode
          ? `SKU "${sku?.trim().toUpperCase()}" does not exist in our catalog (valid SKUs are SKU-101 to SKU-120).`
          : `No forecast records found for sku="${sku || 'any'}" warehouse="${warehouse || 'all'}".`,
      };
    }

    const sliced = matches.slice(0, 12);
    const sources: SourceReference[] = sliced.map((r) => ({
      id: `forecast-${r.sku}-${r.warehouse}`,
      label: `Forecast: ${r.sku} ${r.warehouse}`,
      type: 'forecast',
      data: r,
    }));

    return { records: sliced, sources };
  }

  public searchSop(query: string): { records: SopRecord[]; sources: SourceReference[]; note?: string } {
    const q = (query || '').trim().toLowerCase();
    if (!q) {
      const all = this.sops;
      return {
        records: all,
        sources: all.map((s) => ({ id: s.id, label: s.id, type: 'sop', data: s })),
      };
    }

    const directId = this.sops.filter(
      (s) => s.id.toLowerCase() === q || q.includes(s.id.toLowerCase())
    );
    if (directId.length > 0) {
      return {
        records: directId,
        sources: directId.map((s) => ({ id: s.id, label: s.id, type: 'sop', data: s })),
      };
    }

    const keywords = q
      .replace(/[^a-z0-9\s-]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 2);

    const synonymMap: Record<string, string[]> = {
      cold: ['cold', 'temperature', 'breach', 'chamber', 'qa', 'temp'],
      transfer: ['transfer', 'move', 'inter-warehouse', 'hub', 'surplus', 'shuttle'],
      po: ['purchase', 'order', 'reorder', 'expedited', 'vendor', 'procurement'],
      overtime: ['overtime', 'shift', 'labor', 'hours', 'backlog'],
      conveyor: ['conveyor', 'sorter', 'jam', 'belt', 'loto'],
      scanner: ['scanner', 'rf', 'battery', 'cage', 'wifi'],
      truck: ['truck', 'late', 'inbound', 'dock', 'carrier', 'eta'],
      damaged: ['damaged', 'crushed', 'quarantine', 'red hold', 'claim'],
    };

    const expanded = new Set<string>(keywords);
    for (const kw of keywords) {
      for (const group of Object.values(synonymMap)) {
        if (group.includes(kw)) {
          group.forEach((g) => expanded.add(g));
        }
      }
    }

    const scored = this.sops
      .map((sop) => {
        const hay = `${sop.id} ${sop.title} ${sop.category} ${sop.summary} ${sop.steps.join(' ')}`.toLowerCase();
        let score = 0;
        for (const term of expanded) {
          if (hay.includes(term)) score += keywords.includes(term) ? 3 : 1;
        }
        return { sop, score };
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score);

    if (scored.length === 0) {
      return {
        records: [],
        sources: [],
        note: `No SOP matched "${query}". Available SOPs cover stock transfers (SOP-01), expedited POs (SOP-02), cold-chain breaches (SOP-03), shift overtime (SOP-04), conveyor jams (SOP-05), RF scanners (SOP-06), late inbound trucks (SOP-07), and damaged cargo (SOP-08).`,
      };
    }

    const top = scored.slice(0, 3).map((x) => x.sop);
    return {
      records: top,
      sources: top.map((s) => ({ id: s.id, label: s.id, type: 'sop', data: s })),
    };
  }

  public lookupTickets(
    warehouse?: string,
    status?: string,
    ticketId?: string
  ): { records: TicketRecord[]; sources: SourceReference[]; note?: string } {
    let targetWh = warehouse?.trim();

    if (targetWh && targetWh.toLowerCase() !== 'all') {
      const parsedWh = this.parseValidWarehouse(targetWh);
      if (!parsedWh) {
        return {
          records: [],
          sources: [],
          note: `No ticket data exists for warehouse "${targetWh}". Supported warehouses are Chennai, Delhi, and Pune only.`,
        };
      }
      targetWh = parsedWh;
    } else {
      targetWh = undefined;
    }

    const qId = ticketId?.trim().toLowerCase();
    const qStatus = status?.trim().toLowerCase();

    const matches = this.tickets.filter((t) => {
      if (qId && t.id.toLowerCase() !== qId) return false;
      if (targetWh && t.warehouse.toLowerCase() !== targetWh.toLowerCase()) return false;
      if (qStatus && qStatus !== 'all') {
        if (qStatus === 'active' || qStatus === 'unresolved') {
          return t.status !== 'Resolved';
        }
        return t.status.toLowerCase() === qStatus;
      }
      return true;
    });

    if (matches.length === 0) {
      return {
        records: [],
        sources: [],
        note: `No tickets matched warehouse="${warehouse || 'all'}" status="${status || 'all'}" id="${ticketId || 'any'}".`,
      };
    }

    return {
      records: matches,
      sources: matches.map((t) => ({ id: t.id, label: t.id, type: 'ticket', data: t })),
    };
  }

  public stagePendingAction(
    action: ActionType,
    params: Record<string, unknown>,
    userUtterance: string,
    sourcesUsed: SourceReference[]
  ): PendingAction {
    // Supersede any older unconfirmed pending actions so stale actions cannot execute later
    for (const existing of this.pendingActions.values()) {
      if (existing.status === 'pending') {
        existing.status = 'cancelled';
      }
    }
    const id = `ACT-${Date.now().toString(36).toUpperCase()}-${Math.floor(Math.random() * 90 + 10)}`;
    const readback = this.formatReadback(action, params);
    const pending: PendingAction = {
      id,
      action,
      params,
      readback,
      userUtterance: userUtterance || 'Voice request',
      sourcesUsed: sourcesUsed.slice(0, 3),
      createdAt: new Date().toISOString(),
      status: 'pending',
    };
    this.pendingActions.set(id, pending);
    return pending;
  }

  public getLatestPendingAction(): PendingAction | undefined {
    const all = Array.from(this.pendingActions.values()).filter((a) => a.status === 'pending');
    return all[all.length - 1];
  }

  public getPendingAction(id: string): PendingAction | undefined {
    return this.pendingActions.get(id);
  }

  private formatReadback(action: ActionType, params: Record<string, unknown>): string {
    switch (action) {
      case 'create_stock_transfer':
        return `${String(params.from || '')} to ${String(params.to || '')}, ${String(params.sku || '')}, ${String(params.qty || '')} units`;
      case 'raise_purchase_order':
        return `PO for ${String(params.sku || '')}, ${String(params.qty || '')} units at ${String(params.warehouse || '')}`;
      case 'create_ticket':
        return `${String(params.warehouse || '')} · ${String(params.priority || 'P2 - High')} · "${String(params.summary || '')}"`;
      case 'update_ticket':
        return `Update ${String(params.id || '')} to ${String(params.status || '')}`;
    }
  }

  private deriveAuditHubAndSku(
    action: ActionType,
    params: Record<string, unknown>
  ): { hub: string; sku: string } {
    if (action === 'create_stock_transfer') {
      return {
        hub: `${String(params.from || '—')} → ${String(params.to || '—')}`,
        sku: String(params.sku || '—').toUpperCase(),
      };
    }
    if (action === 'raise_purchase_order') {
      return {
        hub: String(params.warehouse || '—'),
        sku: String(params.sku || '—').toUpperCase(),
      };
    }
    if (action === 'create_ticket') {
      return {
        hub: String(params.warehouse || '—'),
        sku: '—',
      };
    }
    // update_ticket
    const ticketId = String(params.id || '').toUpperCase();
    const ticket = this.tickets.find((t) => t.id.toUpperCase() === ticketId);
    return {
      hub: ticket?.warehouse || '—',
      sku: ticketId || '—',
    };
  }

  public async resolvePendingAction(
    actionId: string,
    decision: 'confirm' | 'cancel'
  ): Promise<PendingAction | null> {
    const pending = this.pendingActions.get(actionId);
    if (!pending) return null;
    if (pending.status !== 'pending') return pending;

    // Prevent concurrent double-execution / duplicate audit entries
    if (this.resolvingActionIds.has(actionId)) {
      return pending;
    }

    if (decision === 'cancel') {
      pending.status = 'cancelled';
      // Per QA requirement: cancelled actions MUST NOT create Audit Log entries
      return pending;
    }

    this.resolvingActionIds.add(actionId);
    try {
      const execResult = await this.executeAction(pending.action, pending.params);
      pending.status = 'confirmed';
      pending.resultId = execResult.resultId;
      pending.endpointUsed = execResult.endpointMode;

      // Guarantee exactly one Audit Log entry per confirmed action
      if (!this.auditLog.some((e) => e.actionId === pending.id)) {
        const { hub, sku } = this.deriveAuditHubAndSku(pending.action, pending.params);
        const entry: AuditLogEntry = {
          id: `AUD-${Date.now().toString(36).toUpperCase()}-${Math.floor(Math.random() * 90 + 10)}`,
          actionId: pending.id,
          time: new Date().toISOString(),
          userUtterance: pending.userUtterance,
          action: pending.action,
          hub,
          sku,
          parameters: pending.params,
          sourcesUsed: pending.sourcesUsed,
          resultId: execResult.resultId,
          status: 'Executed',
          endpointMode: execResult.endpointMode,
        };
        this.auditLog.unshift(entry);
      }
      return pending;
    } catch (err) {
      pending.status = 'failed';
      pending.error = err instanceof Error ? err.message : 'Execution failed';
      return pending;
    } finally {
      this.resolvingActionIds.delete(actionId);
    }
  }

  private normalizePriority(p: unknown): TicketPriority {
    const s = String(p || '').toLowerCase();
    if (s.includes('1') || s.includes('crit') || s.includes('urgent')) return 'P1 - Critical';
    if (s.includes('3') || s.includes('low') || s.includes('med')) return 'P3 - Medium';
    return 'P2 - High';
  }

  private normalizeStatus(st: unknown): TicketStatus {
    const s = String(st || '').toLowerCase();
    if (s.includes('progress')) return 'In Progress';
    if (s.includes('escal')) return 'Escalated';
    if (s.includes('resolv') || s.includes('clos') || s.includes('done')) return 'Resolved';
    return 'Open';
  }

  private async executeAction(
    action: ActionType,
    params: Record<string, unknown>
  ): Promise<{ resultId: string; endpointMode: string }> {
    const validation = this.validateActionArgs(action, params);
    if (!validation.ok) {
      throw new Error(validation.error);
    }
    const clean = validation.cleanParams;

    const erpCheck = validateExternalUrl(this.settings.erpBaseUrl);
    const itsmCheck = validateExternalUrl(this.settings.itsmBaseUrl);
    const erpUrl = erpCheck.ok ? erpCheck.normalized : '';
    const itsmUrl = itsmCheck.ok ? itsmCheck.normalized : '';

    if (action === 'create_stock_transfer') {
      const fromWh = clean.from as Warehouse;
      const toWh = clean.to as Warehouse;
      const sku = clean.sku as string;
      const qty = clean.qty as number;

      if (erpUrl) {
        const res = await fetch(`${erpUrl}/stock-transfers`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ from: fromWh, to: toWh, sku, qty }),
          signal: AbortSignal.timeout(5000),
        });
        if (!res.ok) throw new Error(`ERP endpoint returned HTTP ${res.status}`);
        const body = (await res.json()) as { id?: string; transferId?: string };
        return {
          resultId: body.id || body.transferId || `TRF-${++this.transferCounter}`,
          endpointMode: erpUrl,
        };
      }

      // In-app realistic ERP mock + state update
      const srcRec = this.forecasts.find((f) => f.sku === sku && f.warehouse === fromWh);
      const dstRec = this.forecasts.find((f) => f.sku === sku && f.warehouse === toWh);
      if (srcRec) {
        srcRec.stockOnHand = Math.max(0, srcRec.stockOnHand - qty);
        srcRec.daysOfCover = Math.round((srcRec.stockOnHand / Math.max(1, srcRec.total7DayDemand / 7)) * 10) / 10;
      }
      if (dstRec) {
        dstRec.stockOnHand += qty;
        dstRec.daysOfCover = Math.round((dstRec.stockOnHand / Math.max(1, dstRec.total7DayDemand / 7)) * 10) / 10;
      }

      return {
        resultId: `TRF-${++this.transferCounter}`,
        endpointMode: 'In-App Mock ERP',
      };
    }

    if (action === 'raise_purchase_order') {
      const sku = clean.sku as string;
      const qty = clean.qty as number;
      const wh = clean.warehouse as Warehouse;

      if (erpUrl) {
        const res = await fetch(`${erpUrl}/purchase-orders`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sku, qty, warehouse: wh }),
          signal: AbortSignal.timeout(5000),
        });
        if (!res.ok) throw new Error(`ERP endpoint returned HTTP ${res.status}`);
        const body = (await res.json()) as { id?: string; poNumber?: string };
        return {
          resultId: body.id || body.poNumber || `PO-${++this.poCounter}`,
          endpointMode: erpUrl,
        };
      }

      return {
        resultId: `PO-${++this.poCounter}`,
        endpointMode: 'In-App Mock ERP',
      };
    }

    if (action === 'create_ticket') {
      const wh = clean.warehouse as Warehouse;
      const summary = clean.summary as string;
      const priority = clean.priority as TicketPriority;

      if (itsmUrl) {
        const res = await fetch(`${itsmUrl}/tickets`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ warehouse: wh, summary, priority }),
          signal: AbortSignal.timeout(5000),
        });
        if (!res.ok) throw new Error(`ITSM endpoint returned HTTP ${res.status}`);
        const body = (await res.json()) as { id?: string; ticketId?: string };
        return {
          resultId: body.id || body.ticketId || `TKT-${this.ticketCounter++}`,
          endpointMode: itsmUrl,
        };
      }

      const newId = `TKT-${this.ticketCounter++}`;
      this.tickets.unshift({
        id: newId,
        warehouse: wh,
        summary,
        category: 'Floor Operations',
        priority,
        status: 'Open',
        assignee: 'Shift Duty Lead',
        createdAt: new Date().toISOString(),
        notes: 'Created via Chatter voice agent.',
      });

      return {
        resultId: newId,
        endpointMode: 'In-App Mock ITSM',
      };
    }

    // update_ticket
    const ticketId = clean.id as string;
    const newStatus = clean.status as TicketStatus;

    if (itsmUrl) {
      const res = await fetch(`${itsmUrl}/tickets/${encodeURIComponent(ticketId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: newStatus }),
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) throw new Error(`ITSM endpoint returned HTTP ${res.status}`);
      return {
        resultId: ticketId,
        endpointMode: itsmUrl,
      };
    }

    const found = this.tickets.find((t) => t.id.toUpperCase() === ticketId.toUpperCase());
    if (!found) {
      throw new Error(`Ticket "${ticketId}" was not found.`);
    }
    found.status = newStatus;
    found.notes = `${found.notes} [Updated to ${newStatus} via Chatter]`;
    return {
      resultId: found.id,
      endpointMode: 'In-App Mock ITSM',
    };
  }
}

export const store = new WarehouseStore();
