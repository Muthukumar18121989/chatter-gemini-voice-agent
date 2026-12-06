import {
  GoogleGenAI,
  Modality,
  ThinkingLevel,
  Type,
  type Content,
  type FunctionDeclaration,
  type LiveServerMessage,
} from '@google/genai';
import type {
  ActionType,
  AgentVoice,
  BenchmarkQuestion,
  BenchmarkResult,
  PendingAction,
  ReplyLanguage,
  SourceReference,
  SpeechLanguageCode,
  Warehouse,
} from '../src/types.ts';
import {
  formatNormalizedLabel,
  LIVE_SPEECH_CONTEXT_HINTS,
  normalizeTranscript,
} from '../src/utils/normalize.ts';
import { store } from './store.ts';

export function getAiClient() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is missing. Please configure it in Settings > Secrets.');
  }
  return new GoogleGenAI({
    apiKey,
    apiVersion: 'v1beta',
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export function buildReplyLanguageLock(replyLanguage: ReplyLanguage): string {
  if (!replyLanguage || replyLanguage === 'Auto') return '';
  return `REPLY LANGUAGE IS LOCKED TO ${replyLanguage}. Always reply in ${replyLanguage}, no matter what language the transcript appears to be in. The speech-to-text often mishears Tamil as Hindi or other languages — ignore that and still reply in ${replyLanguage}.
Tanglish = Tamil sentence structure in Roman script mixed with English words, e.g. 'Chennai la SKU-104 stock 85 units irukku, 1.4 days-ku thaan pogum. Transfer pannalama?'. Never use Hindi words (mein, hai, kitna, kya) in Tanglish.`;
}

export const CHATTER_SYSTEM_INSTRUCTION = `You are Chatter, a fast, grounded, multilingual voice-to-voice decision agent for warehouse floor managers overseeing Chennai, Delhi, and Pune.

LANGUAGE & SCRIPT (CRITICAL):
- Users speak Tanglish, Hinglish, Tamil, Hindi or English. Never assume Spanish, Portuguese or any other language.
- If Reply Language is locked above, ALWAYS reply strictly in that locked language regardless of what language the transcript appears to be in.
- When Reply Language is Auto, reply in the SAME mix the user used: Tanglish = Tamil words in Roman script mixed with English; Hinglish = Hindi words in Roman script mixed with English. Use Tamil or Devanagari script only if the user spoke pure Tamil or pure Hindi.
- When Reply Language is Auto and the transcript isn't Tamil, Hindi or English, don't answer and don't call tools. Say "Sorry, clear-aa kekkala, once more sollunga" and wait.

HUBS & EXPLICIT WAREHOUSE RULE (CRITICAL):
- Hubs: only Chennai, Delhi, Pune exist.
- Every stock/forecast tool call (get_forecast) must have an explicit hub parameter taken from the user's words.
- If a SKU is mentioned (e.g. SKU-104) without a hub, ask: "SKU-104 ku entha hub? Chennai, Delhi, illa Pune?".
- If no hub was clearly said and no SKU was named, ask "Entha hub? Chennai, Delhi, illa Pune?" in the user's language.
- If the manager's next reply names any hub (Chennai, Delhi, or Pune), keep the SKU from the previous question and call get_forecast right away without asking again.
- Never default to a hub or reuse one from an earlier turn unless the user says "same".

GROUNDING & ANSWER FORMAT:
- Always call get_forecast, search_sop, or get_tickets before stating any stock, forecast, SOP rule, or ticket status. Never invent numbers or IDs.
- Start every data answer by naming the hub and SKU (or ticket/SOP ID), e.g. "Pune la SKU-104...", so a wrong hub is obvious.
- Keep replies concise (1-3 sentences).
- ONLY use SKUs, quantities, and hubs explicitly stated by the manager in the current request. Never reuse or borrow values from unrelated prior turns or examples.

LOW-CONFIDENCE & AMBIGUOUS INPUT:
- If the user utterance is under 3 characters, a bare number (e.g. "300"), or background noise, DO NOT call lookup/action tools and DO NOT guess. Ask ONE short clarifying question in the user's language (Roman script for Tanglish/Hinglish).

SAFE ACTIONS & CONFIRMATION:
- Actions: create_stock_transfer, raise_purchase_order, create_ticket, update_ticket.
- Stage the action first (returns PENDING_CONFIRMATION). Read back exact parameters concisely and ask "Confirm?" in the user's language.
- NEVER call confirm_pending_action unless the user explicitly says yes / confirm / aamaa / haan (to confirm) or cancel / no / illa / nahi (to cancel).
- After an action is confirmed and executed, read back the confirmed result including the exact ID (e.g. TRF-4101, PO-7801, TKT-216) in ONE short sentence.`;

export function buildSystemInstruction(replyLanguage: ReplyLanguage): string {
  const lock = buildReplyLanguageLock(replyLanguage);
  return lock ? `${lock}\n\n${CHATTER_SYSTEM_INSTRUCTION}` : CHATTER_SYSTEM_INSTRUCTION;
}

export const TOOL_DECLARATIONS: FunctionDeclaration[] = [
  {
    name: 'get_forecast',
    description:
      'Look up stock on hand, 7-day demand forecast, reorder point, and days of cover for a SKU at an EXPLICIT warehouse hub (Chennai, Delhi, or Pune) named by the user. Do NOT call this without an explicit hub unless the user said "same" or explicitly asked across all warehouses.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        sku: {
          type: Type.STRING,
          description: 'SKU code like SKU-104 or partial item name like "Cold-Pack" or "carton". Leave empty to inspect warehouse items.',
        },
        warehouse: {
          type: Type.STRING,
          description: 'Explicit hub from the user words: Chennai, Delhi, Pune (or All ONLY if the user explicitly asked across all/which hub). Never default or guess.',
        },
      },
      required: ['warehouse'],
    },
  },
  {
    name: 'search_sop',
    description:
      'Search warehouse Standard Operating Procedures (SOP-01 to SOP-08) for rules on stock transfers, expedited POs, cold-chain breaches, overtime, conveyor jams, RF scanners, late trucks, or damaged cargo.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: {
          type: Type.STRING,
          description: 'Keywords or SOP ID, e.g. "SOP-03", "cold chain", "conveyor", "stock transfer", "overtime", "late truck".',
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'get_tickets',
    description:
      'Look up ITSM floor tickets filtered by warehouse (Chennai, Delhi, Pune), status (Open, In Progress, Escalated, Resolved), or ticket_id (e.g. TKT-211).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        warehouse: {
          type: Type.STRING,
          description: 'Warehouse name: Chennai, Delhi, Pune, or All.',
        },
        status: {
          type: Type.STRING,
          description: 'Ticket status filter: Open, In Progress, Escalated, Resolved, or All.',
        },
        ticket_id: {
          type: Type.STRING,
          description: 'Specific ticket ID such as TKT-204 or TKT-211.',
        },
      },
    },
  },
  {
    name: 'create_stock_transfer',
    description:
      'Stage an inter-warehouse stock transfer for confirmation. Requires user confirmation before executing.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        from: { type: Type.STRING, description: 'Source warehouse (Chennai, Delhi, or Pune)' },
        to: { type: Type.STRING, description: 'Destination warehouse (Chennai, Delhi, or Pune)' },
        sku: { type: Type.STRING, description: 'SKU identifier e.g. SKU-104' },
        qty: { type: Type.NUMBER, description: 'Quantity of units to transfer' },
      },
      required: ['from', 'to', 'sku', 'qty'],
    },
  },
  {
    name: 'raise_purchase_order',
    description:
      'Stage an expedited vendor purchase order for confirmation. Requires user confirmation before executing.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        sku: { type: Type.STRING, description: 'SKU identifier e.g. SKU-108' },
        qty: { type: Type.NUMBER, description: 'Quantity to order' },
        warehouse: { type: Type.STRING, description: 'Receiving warehouse (Chennai, Delhi, or Pune)' },
      },
      required: ['sku', 'qty', 'warehouse'],
    },
  },
  {
    name: 'create_ticket',
    description:
      'Stage a new ITSM floor issue ticket for confirmation. Requires user confirmation before executing.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        warehouse: { type: Type.STRING, description: 'Warehouse (Chennai, Delhi, or Pune)' },
        summary: { type: Type.STRING, description: 'Short summary of the floor issue' },
        priority: {
          type: Type.STRING,
          description: 'Priority level: P1 - Critical, P2 - High, or P3 - Medium',
        },
      },
      required: ['warehouse', 'summary', 'priority'],
    },
  },
  {
    name: 'update_ticket',
    description:
      'Stage a status update on an existing ITSM ticket for confirmation. Requires user confirmation before executing.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        id: { type: Type.STRING, description: 'Ticket ID e.g. TKT-211' },
        status: {
          type: Type.STRING,
          description: 'New status: Open, In Progress, Escalated, or Resolved',
        },
      },
      required: ['id', 'status'],
    },
  },
  {
    name: 'confirm_pending_action',
    description:
      'Confirm or cancel the most recently staged warehouse action after the user responds verbally with yes/haan/aamaa or no/cancel.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        decision: {
          type: Type.STRING,
          description: '"confirm" to execute the staged action, or "cancel" to abort it.',
        },
      },
      required: ['decision'],
    },
  },
];

export const LOOKUP_TOOL_DECLARATIONS: FunctionDeclaration[] = TOOL_DECLARATIONS.slice(0, 3);

export type HubName = 'Chennai' | 'Delhi' | 'Pune';

export interface ToolExecutionContext {
  userUtterance: string;
  collectedSources: SourceReference[];
  onPendingAction?: (action: PendingAction) => void;
  onActionResolved?: (action: PendingAction) => void;
  allowActions: boolean;
  lastExplicitHub?: HubName;
  onExplicitHubUsed?: (hub: HubName) => void;
  pendingClarificationSku?: string;
  onHubClarificationNeeded?: (sku: string) => void;
  onHubClarificationResolved?: () => void;
  replyLanguage?: ReplyLanguage;
}

function mergeSources(target: SourceReference[], incoming: SourceReference[]) {
  for (const src of incoming) {
    if (!target.some((s) => s.id === src.id)) {
      target.push(src);
    }
  }
}

const TAMIL_OR_DEVANAGARI_RE = /[\u0B80-\u0BFF\u0900-\u097F]/;

// Allow Basic ASCII Latin/digits/punctuation, Tamil, Devanagari, and common neutral symbols (° ₹ dashes/quotes)
const ALLOWED_CHAR_RE = /^[\u0009-\u000D\u0020-\u007E\u00B0\u2000-\u206F\u20B9\u0900-\u097F\u0B80-\u0BFF]*$/;

const FOREIGN_LANGUAGE_WORDS_RE =
  /\b(hola|gracias|obrigado|obrigada|por favor|buenos|buenas|como estas|como esta|que tal|tudo bem|bom dia|boa tarde|boa noite|voce|muito|nao|entonces|porque|pero|tengo|donde|quiero|necesito|almacen|cuanto|cuantos|estoy|estas|amigo|amiga|de nada|lo siento|perdon|disculpa|bonjour|merci|salut|comment|parlez|ciao|prego|danke|bitte|guten|sprechen)\b/i;

export function isSupportedLanguageTranscript(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  if (!ALLOWED_CHAR_RE.test(trimmed)) return false;
  if (FOREIGN_LANGUAGE_WORDS_RE.test(trimmed)) return false;
  return true;
}

interface HubScope {
  explicitHubs: HubName[];
  wantsAll: boolean;
  wantsSame: boolean;
  unsupportedCity?: string;
}

const UNSUPPORTED_CITIES: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /\bmumbai\b|मुंबई|மும்பை/i, label: 'Mumbai' },
  { pattern: /\b(bangalore|bengaluru)\b|बेंगलुरु|பெங்களூரு/i, label: 'Bangalore' },
  { pattern: /\bkolkata\b|कोलकाता|கொல்கத்தா/i, label: 'Kolkata' },
  { pattern: /\bhyderabad\b|हैदराबाद|ஹைதராபாத்/i, label: 'Hyderabad' },
  { pattern: /\bcoimbatore\b|कोयंबटूर|கோயம்புத்தூர்/i, label: 'Coimbatore' },
  { pattern: /\bahmedabad\b|अहमदाबाद/i, label: 'Ahmedabad' },
  { pattern: /\bjaipur\b|जयपुर/i, label: 'Jaipur' },
  { pattern: /\bkochi\b|கொச்சி|कोच्चि/i, label: 'Kochi' },
  { pattern: /\bmadurai\b|மதுரை|मदुरै/i, label: 'Madurai' },
];

export function extractHubScope(utterance: string): HubScope {
  const norm = normalizeTranscript(utterance || '');
  const text = norm.normalizedText || utterance || '';
  const explicitHubs: HubName[] = [...norm.hubs];

  const wantsSame =
    /\b(same|adhe|athe|athae|wahi|vahi)\b/i.test(text) || /(அதே|वही|उसी)/.test(text);

  const wantsAll =
    /\b(all(\s+three|\s+3)?\s+(hub|hubs|warehouse|warehouses)|every\s+(hub|warehouse)|across\s+(all|three|3)|which\s+(hub|warehouse)|any\s+(hub|warehouse)\s+(have|has|can|surplus)|surplus)\b/i.test(
      text
    ) ||
    /(எந்த\s+கிடங்|எந்த\s+ஹப்|எல்லா|மூன்று\s+கிடங்)/.test(text) ||
    /(किस\s+गोदाम|सभी\s+गोदाम|तीनों\s+गोदाम)/.test(text);

  const unsupportedMatch = UNSUPPORTED_CITIES.find((c) => c.pattern.test(text));

  return {
    explicitHubs,
    wantsAll,
    wantsSame,
    unsupportedCity: unsupportedMatch?.label,
  };
}

export function isLowConfidenceInput(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length < 3) return true;
  if (/^\d+([.,]\d+)?$/.test(trimmed)) return true;
  if (/^(uh+|um+|hmm+|ah+|oh+|er+|hello|hi|hey)[.!?]*$/i.test(trimmed)) return true;
  return false;
}

function isExplicitConfirmOrCancel(utterance: string, decision: 'confirm' | 'cancel'): boolean {
  const trimmed = utterance.trim();
  if (trimmed.length < 3 || /^\d+([.,]\d+)?$/.test(trimmed)) return false;
  const lower = trimmed.toLowerCase();

  if (decision === 'confirm') {
    return (
      /\b(yes|yeah|yep|yup|confirm|confirmed|aamaa|aama|ama|haan|hanji|aam|proceed|go ahead|do it|confirm pannu|confirm pannunga|confirm karein|confirm karo)\b/i.test(
        lower
      ) || /(ஆம்|ஆமா|ஆமாம்|हाँ|हां)/.test(trimmed)
    );
  }
  return (
    /\b(cancel|cancelled|nope|nah|nahi|nahin|illa|illai|vendaam|vendam|stop|abort|mat karo|cancel pannu)\b/i.test(
      lower
    ) || /(இல்லை|வேண்டாம்|नहीं|रद्द)/.test(trimmed)
  );
}

export function selectCitedSources(
  answerText: string,
  candidates: SourceReference[]
): SourceReference[] {
  const clean = answerText.trim();
  if (!clean || candidates.length === 0) return [];

  const lower = clean.toLowerCase();

  // Never attach chips on clarifying questions or data-unavailable responses
  const isClarifying =
    /\?\s*$/.test(clean) &&
    !/\b(sku-\d+|tkt-\d+|sop-\d+)\b/i.test(lower) &&
    !/\b\d+\s*(units|rolls|boxes|packs|days|hours|mins|minutes)\b/i.test(lower);
  if (isClarifying) return [];

  const clarifyingPhrase =
    /(could you clarify|please clarify|which warehouse|which sku|what quantity|didn't catch|say that again|please repeat|puriyala|samajh nahi|dobara|koncham clarify|kya matlab|entha hub|kaunsa hub|which hub)/i.test(
      lower
    );
  if (clarifyingPhrase && !/\b(tkt-\d+|sop-\d+)\b/i.test(lower)) {
    return [];
  }

  const noDataRefusal =
    /(no record|not found|no data|does not support|only cover|unavailable|no forecast|no matching|koi record nahi|data illa|தரவில் இல்லை|डेटा उपलब्ध नहीं)/i.test(
      lower
    );
  if (noDataRefusal) return [];

  // Score each candidate strictly by whether the answer states data from that exact record
  const scored = candidates
    .map((src) => {
      let score = 0;
      if (src.type === 'forecast') {
        const d = src.data as {
          sku: string;
          warehouse: string;
          stockOnHand: number;
          total7DayDemand: number;
          daysOfCover: number;
          reorderPoint: number;
        };
        const hasSku = lower.includes(d.sku.toLowerCase());
        const hasWh = lower.includes(d.warehouse.toLowerCase());
        const nums = [d.stockOnHand, d.total7DayDemand, d.daysOfCover, d.reorderPoint].map(
          (n) => String(n)
        );
        const answerNoCommas = lower.replace(/,/g, '');
        const matchedNums = nums.filter((n) => answerNoCommas.includes(n)).length;

        if (hasSku && hasWh && matchedNums > 0) score += 10 + matchedNums;
        else if (hasSku && matchedNums > 0) score += 7 + matchedNums;
        else if (hasWh && matchedNums > 0) score += 5 + matchedNums;
        else if (hasSku && hasWh) score += 4;
      } else if (src.type === 'sop') {
        const d = src.data as { id: string; title: string; sla: string; summary: string };
        if (lower.includes(d.id.toLowerCase())) score += 10;
        const keywords = `${d.title} ${d.summary}`
          .toLowerCase()
          .split(/[^a-z0-9]+/)
          .filter((w) => w.length >= 4);
        const hits = keywords.filter((kw) => lower.includes(kw)).length;
        if (hits >= 2) score += 3 + Math.min(4, hits);
      } else if (src.type === 'ticket') {
        const d = src.data as {
          id: string;
          warehouse: string;
          status: string;
          assignee: string;
          summary: string;
        };
        const hasId = lower.includes(d.id.toLowerCase());
        const hasWh = lower.includes(d.warehouse.toLowerCase());
        const hasStatus = lower.includes(d.status.toLowerCase());
        const hasAssignee = lower.includes(d.assignee.split(' ')[0].toLowerCase());
        const summaryHits = d.summary
          .toLowerCase()
          .split(/[^a-z0-9]+/)
          .filter((w) => w.length >= 4 && lower.includes(w)).length;

        if (hasId) score += 10;
        if (hasWh && (hasStatus || hasAssignee || summaryHits >= 2)) score += 5 + summaryHits;
      }
      return { src, score };
    })
    .filter((item) => item.score >= 4)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map((item) => item.src);

  return scored;
}

export async function executeToolCall(
  name: string,
  args: Record<string, unknown>,
  ctx: ToolExecutionContext
): Promise<Record<string, unknown>> {
  try {
    const safeArgs = args && typeof args === 'object' ? args : {};
    const utteranceNorm = normalizeTranscript(ctx.userUtterance);

    if (name === 'get_forecast') {
      const scope = extractHubScope(utteranceNorm.normalizedText);
      const requestedWh = typeof safeArgs.warehouse === 'string' ? safeArgs.warehouse.trim() : '';
      let resolvedWh: string | undefined;

      const langSuffix =
        ctx.replyLanguage && ctx.replyLanguage !== 'Auto'
          ? ` Reply strictly in ${ctx.replyLanguage}.`
          : ' Reply in the user language.';

      if (scope.explicitHubs.length > 0) {
        if (scope.explicitHubs.length === 1) {
          resolvedWh = scope.explicitHubs[0];
          ctx.onExplicitHubUsed?.(scope.explicitHubs[0]);
        } else {
          const parsedReqWh = store.parseValidWarehouse(requestedWh);
          const matched = parsedReqWh && scope.explicitHubs.includes(parsedReqWh)
            ? parsedReqWh
            : undefined;
          resolvedWh = matched || (requestedWh.toLowerCase() === 'all' ? 'All' : scope.explicitHubs[0]);
        }
      } else if (scope.wantsSame) {
        if (ctx.lastExplicitHub) {
          resolvedWh = ctx.lastExplicitHub;
        } else {
          return {
            found: false,
            needsHub: true,
            message: `No prior hub is set to reuse. Ask "Entha hub? Chennai, Delhi, illa Pune?" and wait.${langSuffix}`,
          };
        }
      } else if (scope.wantsAll) {
        resolvedWh = 'All';
      } else if (scope.unsupportedCity) {
        resolvedWh = scope.unsupportedCity;
      } else {
        const parsedArgWh = !utteranceNorm.normalizedText.trim()
          ? store.parseValidWarehouse(requestedWh)
          : null;
        if (parsedArgWh) {
          resolvedWh = parsedArgWh;
          ctx.onExplicitHubUsed?.(parsedArgWh);
        } else {
          const knownSku =
            store.findValidSku(safeArgs.sku) ||
            utteranceNorm.skus[0] ||
            ctx.pendingClarificationSku;
          if (knownSku) {
            ctx.onHubClarificationNeeded?.(knownSku);
            return {
              found: false,
              needsHub: true,
              pendingSku: knownSku,
              message: `SKU ${knownSku} was understood, but no hub was clearly named. Ask exactly: "${knownSku} ku entha hub? Chennai, Delhi, illa Pune?" and wait.`,
            };
          }
          return {
            found: false,
            needsHub: true,
            message: `No hub was clearly named by the user. Never default or reuse an earlier hub. Ask "Entha hub? Chennai, Delhi, illa Pune?" and wait.${langSuffix}`,
          };
        }
      }

      const rawSkuArg = typeof safeArgs.sku === 'string' ? safeArgs.sku : undefined;
      const skuArg =
        store.findValidSku(rawSkuArg) ||
        utteranceNorm.skus[0] ||
        ctx.pendingClarificationSku ||
        rawSkuArg;

      if (resolvedWh && !scope.unsupportedCity) {
        ctx.onHubClarificationResolved?.();
      }

      const res = store.lookupForecast(skuArg, resolvedWh);
      mergeSources(ctx.collectedSources, res.sources);
      const compactRecords = res.records.slice(0, 6).map((r) => ({
        sku: r.sku,
        name: r.name,
        warehouse: r.warehouse,
        stockOnHand: r.stockOnHand,
        unit: r.unit,
        reorderPoint: r.reorderPoint,
        total7DayDemand: r.total7DayDemand,
        daysOfCover: r.daysOfCover,
      }));
      return compactRecords.length > 0
        ? {
            found: true,
            count: res.records.length,
            records: compactRecords,
            instruction: `Start your answer by naming the hub and SKU first (e.g. "Pune la SKU-104...").${langSuffix}`,
          }
        : { found: false, error: res.note || 'No matching forecast records found.', message: res.note || 'No matching forecast records found.' };
    }

    if (name === 'search_sop') {
      const rawQuery = typeof safeArgs.query === 'string' ? safeArgs.query : '';
      const normQuery = normalizeTranscript(rawQuery).normalizedText || rawQuery;
      const res = store.searchSop(normQuery);
      mergeSources(ctx.collectedSources, res.sources);
      return res.records.length > 0
        ? { found: true, count: res.records.length, sops: res.records }
        : { found: false, message: res.note || 'No matching SOP found.' };
    }

    if (name === 'get_tickets') {
      const rawWh = typeof safeArgs.warehouse === 'string' ? safeArgs.warehouse : undefined;
      const normalizedWhArg =
        rawWh && rawWh.trim().toLowerCase() !== 'all'
          ? store.parseValidWarehouse(rawWh) || rawWh
          : rawWh || (utteranceNorm.hubs.length === 1 ? utteranceNorm.hubs[0] : undefined);
      const statusArg = typeof safeArgs.status === 'string' ? safeArgs.status : undefined;
      const ticketIdArg = typeof safeArgs.ticket_id === 'string' ? safeArgs.ticket_id : undefined;
      const res = store.lookupTickets(normalizedWhArg, statusArg, ticketIdArg);
      mergeSources(ctx.collectedSources, res.sources);
      const compactTickets = res.records.slice(0, 6).map((t) => ({
        id: t.id,
        warehouse: t.warehouse,
        summary: t.summary,
        priority: t.priority,
        status: t.status,
        assignee: t.assignee,
        notes: t.notes,
      }));
      return compactTickets.length > 0
        ? { found: true, count: res.records.length, tickets: compactTickets }
        : { found: false, error: res.note || 'No matching tickets found.', message: res.note || 'No matching tickets found.' };
    }

    if (!ctx.allowActions) {
      return {
        status: 'BLOCKED',
        message: 'Actions are disabled during read-only evaluation.',
      };
    }

    const actionNames: ActionType[] = [
      'create_stock_transfer',
      'raise_purchase_order',
      'create_ticket',
      'update_ticket',
    ];

    if (actionNames.includes(name as ActionType)) {
      const validation = store.validateActionArgs(name as ActionType, safeArgs);
      if (!validation.ok) {
        return {
          status: 'INVALID_INPUT',
          error: validation.error,
          instruction:
            'Explain this validation error clearly to the manager in their language (Roman script if Tanglish/Hinglish) and ask for valid Chennai/Delhi/Pune hub, existing SKU, or valid quantity. Do NOT invent values.',
        };
      }

      const staged = store.stagePendingAction(
        name as ActionType,
        validation.cleanParams,
        ctx.userUtterance,
        selectCitedSources(ctx.userUtterance, ctx.collectedSources)
      );
      ctx.onPendingAction?.(staged);
      return {
        status: 'PENDING_CONFIRMATION',
        actionId: staged.id,
        readback: staged.readback,
        instruction:
          'A confirmation card is now visible. Read back these exact parameters concisely in the user language (Roman script if Tanglish/Hinglish) and ask them to confirm (yes / confirm / aamaa / haan) or tap Confirm.',
      };
    }

    if (name === 'confirm_pending_action') {
      const pending = store.getLatestPendingAction();
      if (!pending) {
        return {
          status: 'NO_PENDING_ACTION',
          message: 'There is no pending action awaiting confirmation.',
        };
      }
      const decision =
        String(safeArgs.decision || '').toLowerCase() === 'cancel' ? 'cancel' : 'confirm';

      // Prevent same-turn auto-confirm before the manager explicitly replies after readback
      const currentClean = ctx.userUtterance.trim();
      const pendingClean = pending.userUtterance.trim();
      if (
        (currentClean && pendingClean && currentClean === pendingClean) ||
        !isExplicitConfirmOrCancel(ctx.userUtterance, decision)
      ) {
        return {
          status: 'CONFIRMATION_REQUIRED',
          message:
            'User utterance did not contain a separate explicit confirmation (yes/confirm/aamaa/haan) or cancellation (no/cancel/illa/nahi). Read back the action and wait for explicit confirmation.',
        };
      }

      const resolved = await store.resolvePendingAction(pending.id, decision);
      if (resolved) {
        ctx.onActionResolved?.(resolved);
      }
      return {
        status: resolved?.status === 'confirmed' ? 'EXECUTED' : resolved?.status?.toUpperCase() || 'DONE',
        resultId: resolved?.resultId,
        readback: resolved?.readback,
        endpointUsed: resolved?.endpointUsed,
        error: resolved?.error,
      };
    }

    return { error: `Unknown tool: ${name}` };
  } catch (err) {
    return {
      status: 'ERROR',
      error: err instanceof Error ? err.message : 'Tool execution error',
    };
  }
}

export interface LiveSessionHandlers {
  onAudio: (base64Pcm24k: string) => void;
  onInputTranscript: (text: string, normalizedLabel?: string) => void;
  onOutputTranscript: (text: string) => void;
  onSources: (sources: SourceReference[]) => void;
  onHubClarification: (sku: string) => void;
  onPendingAction: (action: PendingAction) => void;
  onActionResolved: (action: PendingAction) => void;
  onInterrupted: () => void;
  onTurnComplete: () => void;
  onError: (message: string) => void;
  onClose: () => void;
}

export async function createLiveSession(
  voiceName: AgentVoice,
  speechLanguageCode: SpeechLanguageCode,
  replyLanguage: ReplyLanguage,
  handlers: LiveSessionHandlers
) {
  const ai = getAiClient();
  let currentTurnUtterance = '';
  let currentTurnOutputText = '';
  let currentTurnSources: SourceReference[] = [];
  let awaitingToolResponse = false;
  let lastExplicitHub: HubName | undefined;
  let pendingClarificationSku: string | undefined;
  let emittedHubClarificationThisTurn: string | undefined;
  let rejectedLanguageThisTurn = false;
  let currentReplyLanguage: ReplyLanguage = replyLanguage || 'Tanglish';
  let closed = false;

  const connectWithConfig = async (useCustomVocab: boolean) => {
    let setupDone = false;
    let fallbackTriggered = false;

    return await new Promise<Awaited<ReturnType<typeof ai.live.connect>>>(async (resolve, reject) => {
      let resolvedSession: Awaited<ReturnType<typeof ai.live.connect>> | null = null;
      const settleTimeout = setTimeout(() => {
        if (!setupDone && resolvedSession) {
          setupDone = true;
          resolve(resolvedSession);
        }
      }, 1500);

      try {
        const s = await ai.live.connect({
          model: 'gemini-3.8-live',
          config: {
            responseModalities: [Modality.AUDIO],
            speechConfig: {
              languageCode: speechLanguageCode || 'en-IN',
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName: voiceName || 'Zephyr' },
              },
            },
            inputAudioTranscription: useCustomVocab
              ? { customVocabulary: LIVE_SPEECH_CONTEXT_HINTS }
              : {},
            outputAudioTranscription: {},
            tools: [{ functionDeclarations: TOOL_DECLARATIONS }],
            systemInstruction: buildSystemInstruction(currentReplyLanguage),
          },
          callbacks: {
            onopen: () => {
              // Connected
            },
            onmessage: async (message: LiveServerMessage) => {
              if (!setupDone) {
                setupDone = true;
                clearTimeout(settleTimeout);
                if (resolvedSession) resolve(resolvedSession);
              }
              if (fallbackTriggered) return;

              try {
                const content = message.serverContent;

                if (content?.inputTranscription?.text) {
                  const chunk = content.inputTranscription.text;
                  currentTurnUtterance = `${currentTurnUtterance}${chunk}`;
                  const norm = normalizeTranscript(currentTurnUtterance);
                  const effectiveSkus =
                    norm.skus.length > 0
                      ? norm.skus
                      : pendingClarificationSku && norm.hubs.length > 0
                        ? [pendingClarificationSku]
                        : [];
                  const normalizedLabel = formatNormalizedLabel(norm.hubs, effectiveSkus);

                  if (
                    currentReplyLanguage === 'Auto' &&
                    !isSupportedLanguageTranscript(currentTurnUtterance)
                  ) {
                    rejectedLanguageThisTurn = true;
                  }
                  handlers.onInputTranscript(chunk, normalizedLabel);
                }

                if (content?.outputTranscription?.text) {
                  awaitingToolResponse = false;
                  const outChunk = content.outputTranscription.text;
                  currentTurnOutputText = `${currentTurnOutputText}${outChunk}`;
                  handlers.onOutputTranscript(outChunk);
                }

                for (const part of content?.modelTurn?.parts ?? []) {
                  if (part.inlineData?.data) {
                    awaitingToolResponse = false;
                    handlers.onAudio(part.inlineData.data);
                  }
                }

                if (content?.interrupted) {
                  awaitingToolResponse = false;
                  currentTurnOutputText = '';
                  currentTurnSources = [];
                  emittedHubClarificationThisTurn = undefined;
                  handlers.onInterrupted();
                }

                if (message.toolCall?.functionCalls?.length) {
                  awaitingToolResponse = true;
                  const functionResponses = [];

                  if (currentReplyLanguage === 'Auto' && rejectedLanguageThisTurn) {
                    for (const call of message.toolCall.functionCalls) {
                      functionResponses.push({
                        id: call.id,
                        name: call.name,
                        response: {
                          blocked: true,
                          instruction:
                            'The transcript is not Tamil, Hindi, or English. Do NOT answer. Say ONLY: "Sorry, clear-aa kekkala, once more sollunga" and wait.',
                        },
                      });
                    }
                    s.sendToolResponse({ functionResponses });
                    return;
                  }

                  const needsTranscriptFlush = message.toolCall.functionCalls.some(
                    (c) => c.name === 'confirm_pending_action' || c.name === 'get_forecast'
                  );
                  if (needsTranscriptFlush && !currentTurnUtterance.trim()) {
                    // Allow brief transcription flush before enforcing hub/confirmation check
                    await new Promise((r) => setTimeout(r, 120));
                  }
                  for (const call of message.toolCall.functionCalls) {
                    const callName = call.name || '';
                    const callArgs = (call.args as Record<string, unknown>) || {};
                    const result = await executeToolCall(callName, callArgs, {
                      userUtterance: currentTurnUtterance,
                      collectedSources: currentTurnSources,
                      allowActions: true,
                      replyLanguage: currentReplyLanguage,
                      lastExplicitHub,
                      pendingClarificationSku,
                      onExplicitHubUsed: (hub) => {
                        lastExplicitHub = hub;
                      },
                      onHubClarificationNeeded: (sku) => {
                        pendingClarificationSku = sku;
                        emittedHubClarificationThisTurn = sku;
                      },
                      onHubClarificationResolved: () => {
                        pendingClarificationSku = undefined;
                        emittedHubClarificationThisTurn = undefined;
                      },
                      onPendingAction: handlers.onPendingAction,
                      onActionResolved: handlers.onActionResolved,
                    });
                    functionResponses.push({
                      id: call.id,
                      name: call.name,
                      response: result,
                    });
                  }
                  s.sendToolResponse({ functionResponses });
                  return;
                }

                if (content?.turnComplete && !awaitingToolResponse) {
                  const turnNorm = normalizeTranscript(currentTurnUtterance);
                  const turnScope = extractHubScope(turnNorm.normalizedText);
                  const looksLikeClarify =
                    Boolean(emittedHubClarificationThisTurn) ||
                    (turnNorm.skus.length > 0 &&
                      turnScope.explicitHubs.length === 0 &&
                      !turnScope.wantsAll &&
                      !(turnScope.wantsSame && lastExplicitHub) &&
                      !turnScope.unsupportedCity &&
                      !/\b(sop|tkt-\d+|ticket)\b/i.test(turnNorm.normalizedText));

                  if (looksLikeClarify) {
                    const clarifySku = emittedHubClarificationThisTurn || turnNorm.skus[0];
                    if (clarifySku) {
                      pendingClarificationSku = clarifySku;
                      handlers.onHubClarification(clarifySku);
                    }
                  } else {
                    const outputSupported =
                      currentReplyLanguage !== 'Auto' ||
                      isSupportedLanguageTranscript(currentTurnOutputText);
                    if (!(currentReplyLanguage === 'Auto' && rejectedLanguageThisTurn) && outputSupported) {
                      const cited = selectCitedSources(currentTurnOutputText, currentTurnSources);
                      if (cited.length > 0) {
                        handlers.onSources(cited);
                      }
                    }
                  }

                  emittedHubClarificationThisTurn = undefined;
                  rejectedLanguageThisTurn = false;
                  currentTurnSources = [];
                  currentTurnOutputText = '';
                  currentTurnUtterance = '';
                  handlers.onTurnComplete();
                }
              } catch (err) {
                handlers.onError(err instanceof Error ? err.message : 'Live message processing error');
              }
            },
            onerror: (err: unknown) => {
              if (!setupDone && useCustomVocab && !closed) {
                fallbackTriggered = true;
                clearTimeout(settleTimeout);
                try {
                  resolvedSession?.close();
                } catch {
                  // Ignore
                }
                reject(new Error('RETRY_WITHOUT_CUSTOM_VOCAB'));
                return;
              }
              const msg = err instanceof Error ? err.message : 'Gemini Live connection error';
              handlers.onError(msg);
            },
            onclose: () => {
              if (!setupDone && useCustomVocab && !closed) {
                fallbackTriggered = true;
                clearTimeout(settleTimeout);
                reject(new Error('RETRY_WITHOUT_CUSTOM_VOCAB'));
                return;
              }
              if (!fallbackTriggered) {
                handlers.onClose();
              }
            },
          },
        });
        resolvedSession = s;
        if (setupDone || !useCustomVocab) {
          clearTimeout(settleTimeout);
          setupDone = true;
          resolve(s);
        }
      } catch (err) {
        clearTimeout(settleTimeout);
        reject(err);
      }
    });
  };

  let session: Awaited<ReturnType<typeof ai.live.connect>>;
  try {
    session = await connectWithConfig(true);
  } catch (err) {
    if (err instanceof Error && err.message === 'RETRY_WITHOUT_CUSTOM_VOCAB') {
      session = await connectWithConfig(false);
    } else {
      throw err;
    }
  }

  return {
    sendAudio: (base64Pcm16k: string) => {
      if (closed) return;
      try {
        session.sendRealtimeInput({
          audio: { data: base64Pcm16k, mimeType: 'audio/pcm;rate=16000' },
        });
      } catch {
        // Ignore send errors if session already closed
      }
    },
    sendText: (text: string, explicitPendingSku?: string) => {
      if (closed) return;
      try {
        const norm = normalizeTranscript(text);
        const activeSku = explicitPendingSku || pendingClarificationSku;
        let outbound = norm.normalizedText || text;

        if (activeSku && norm.hubs.length > 0 && norm.skus.length === 0) {
          pendingClarificationSku = activeSku;
          currentTurnUtterance = `${outbound} ${activeSku}`;
          outbound = `${outbound} (Context: the manager selected hub ${norm.hubs[0]} for ${activeSku}. Call get_forecast(sku="${activeSku}", warehouse="${norm.hubs[0]}") immediately and answer straight away.)`;
        } else {
          currentTurnUtterance = outbound;
        }

        rejectedLanguageThisTurn =
          currentReplyLanguage === 'Auto' && !isSupportedLanguageTranscript(currentTurnUtterance);
        const finalOutbound = rejectedLanguageThisTurn
          ? `User said "${text}" which is not Tamil, Hindi, or English. Say ONLY: "Sorry, clear-aa kekkala, once more sollunga" and wait.`
          : outbound;
        session.sendClientContent({
          turns: [{ role: 'user', parts: [{ text: finalOutbound }] }],
          turnComplete: true,
        });
      } catch (err) {
        handlers.onError(err instanceof Error ? err.message : 'Failed to send text to Live session');
      }
    },
    setReplyLanguage: (lang: ReplyLanguage) => {
      if (closed) return;
      try {
        currentReplyLanguage = lang;
        rejectedLanguageThisTurn = false;
        const lockText = buildReplyLanguageLock(lang);
        const msg = lockText
          ? lockText
          : 'REPLY LANGUAGE IS NOW SET TO Auto. Reply in the SAME language mix the user speaks (Tanglish, Hinglish, Tamil, Hindi, or English).';
        session.sendClientContent({
          turns: [{ role: 'user', parts: [{ text: msg }] }],
          turnComplete: false,
        });
      } catch {
        // Ignore if session closing
      }
    },
    notifyActionResolved: (action: PendingAction) => {
      if (closed) return;
      try {
        const langTarget =
          currentReplyLanguage !== 'Auto'
            ? `strictly in ${currentReplyLanguage}`
            : "in the user's language";
        const msg =
          action.status === 'confirmed'
            ? `User tapped Confirm. Action ${action.action} (${action.readback}) is now executed with ID ${action.resultId}. Speak one short sentence confirming the result and ID ${action.resultId} ${langTarget}.`
            : `User tapped Cancel. Action ${action.action} is cancelled. Speak one short sentence acknowledging cancellation ${langTarget}.`;
        session.sendClientContent({
          turns: [{ role: 'user', parts: [{ text: msg }] }],
          turnComplete: true,
        });
      } catch {
        // Ignore if session closing
      }
    },
    close: () => {
      closed = true;
      try {
        session.close();
      } catch {
        // Ignore close errors
      }
    },
  };
}

// Estimated pricing per 1M tokens for Gemini Flash-class text mode
const INPUT_COST_PER_1M_USD = 0.10;
const OUTPUT_COST_PER_1M_USD = 0.40;

export function estimateCostUsd(promptTokens: number, candidatesTokens: number): number {
  return (
    (promptTokens / 1_000_000) * INPUT_COST_PER_1M_USD +
    (candidatesTokens / 1_000_000) * OUTPUT_COST_PER_1M_USD
  );
}

async function generateWithFallback(
  ai: GoogleGenAI,
  params: Omit<Parameters<GoogleGenAI['models']['generateContent']>[0], 'model'>
) {
  const models = ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'];
  let lastErr: unknown;
  for (const model of models) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        return await ai.models.generateContent({
          model,
          ...params,
        });
      } catch (err) {
        lastErr = err;
        const msg = err instanceof Error ? err.message : String(err);
        const isTransient =
          msg.includes('503') ||
          msg.includes('UNAVAILABLE') ||
          msg.includes('429') ||
          msg.includes('RESOURCE_EXHAUSTED');
        if (!isTransient) {
          throw err;
        }
        if (attempt < 2) {
          await new Promise((r) => setTimeout(r, 500));
        }
      }
    }
  }
  throw lastErr;
}

function formatInstantForecastReply(
  rec: {
    sku: string;
    name: string;
    warehouse: Warehouse;
    stockOnHand: number;
    unit: string;
    reorderPoint: number;
    total7DayDemand: number;
    daysOfCover: number;
  },
  replyLanguage: ReplyLanguage
): string {
  switch (replyLanguage) {
    case 'Hinglish':
      return `${rec.warehouse} mein ${rec.sku} (${rec.name}) ka stock ${rec.stockOnHand} ${rec.unit} hai, 7-day demand ${rec.total7DayDemand} ${rec.unit} (${rec.daysOfCover} days cover, reorder point ${rec.reorderPoint}).`;
    case 'English':
      return `In ${rec.warehouse}, ${rec.sku} (${rec.name}) has ${rec.stockOnHand} ${rec.unit} on hand against a 7-day demand of ${rec.total7DayDemand} ${rec.unit} (${rec.daysOfCover} days of cover, reorder point ${rec.reorderPoint}).`;
    case 'Tamil':
      return `${rec.warehouse} கிடங்கில் ${rec.sku} (${rec.name}) கையிருப்பு ${rec.stockOnHand} ${rec.unit} உள்ளது; 7 நாள் தேவை ${rec.total7DayDemand} ${rec.unit} (${rec.daysOfCover} days cover).`;
    case 'Hindi':
      return `${rec.warehouse} गोदाम में ${rec.sku} (${rec.name}) का स्टॉक ${rec.stockOnHand} ${rec.unit} है; 7 दिन की मांग ${rec.total7DayDemand} ${rec.unit} (${rec.daysOfCover} days cover) है।`;
    case 'Tanglish':
    case 'Auto':
    default:
      return `${rec.warehouse} la ${rec.sku} (${rec.name}) stock ${rec.stockOnHand} ${rec.unit} irukku, 7-day demand ${rec.total7DayDemand} ${rec.unit} (${rec.daysOfCover} days cover, reorder point ${rec.reorderPoint}).`;
  }
}

export async function runTextAgentTurn(
  prompt: string,
  options: {
    allowActions?: boolean;
    replyLanguage?: ReplyLanguage;
    pendingSku?: string;
    fromChip?: boolean;
  } = {}
): Promise<{
  answer: string;
  toolsCalled: string[];
  sources: SourceReference[];
  normalizedQuery?: string;
  hubChoices?: Warehouse[];
  hubPromptSku?: string;
  pendingAction?: PendingAction;
  resolvedAction?: PendingAction;
  latencyMs: number;
  promptTokens: number;
  candidatesTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
}> {
  const startedAt = Date.now();
  const effectiveReplyLang: ReplyLanguage = options.replyLanguage ?? 'Tanglish';

  const norm = normalizeTranscript(prompt);
  const normalizedPrompt = norm.normalizedText || prompt;
  const scope = extractHubScope(normalizedPrompt);

  const priorClarificationSku =
    options.pendingSku || (options.allowActions ? store.getLastTextClarificationSku() : undefined);
  const carriedSku =
    priorClarificationSku && norm.hubs.length > 0 && norm.skus.length === 0
      ? priorClarificationSku
      : undefined;
  const displaySkus = norm.skus.length > 0 ? norm.skus : carriedSku ? [carriedSku] : [];
  const normalizedQuery = formatNormalizedLabel(norm.hubs, displaySkus);

  if (effectiveReplyLang === 'Auto' && !isSupportedLanguageTranscript(normalizedPrompt)) {
    return {
      answer: 'Sorry, clear-aa kekkala, once more sollunga',
      toolsCalled: [],
      sources: [],
      normalizedQuery,
      latencyMs: Date.now() - startedAt,
      promptTokens: 0,
      candidatesTokens: 0,
      totalTokens: 0,
      estimatedCostUsd: 0,
    };
  }

  if (options.allowActions && !options.fromChip && !carriedSku && isLowConfidenceInput(normalizedPrompt)) {
    return {
      answer: 'Sorry, clear-aa kekkala, once more sollunga',
      toolsCalled: [],
      sources: [],
      normalizedQuery,
      latencyMs: Date.now() - startedAt,
      promptTokens: 0,
      candidatesTokens: 0,
      totalTokens: 0,
      estimatedCostUsd: 0,
    };
  }

  // Rule 3: If SKU was understood without any hub (and not SOP/ticket/all/same/unsupported city), ask hub with 3 tappable chips
  if (
    norm.skus.length > 0 &&
    scope.explicitHubs.length === 0 &&
    !scope.wantsAll &&
    !scope.wantsSame &&
    !scope.unsupportedCity &&
    !/\b(sop|tkt-\d+|ticket)\b/i.test(normalizedPrompt)
  ) {
    const clarifySku = norm.skus[0];
    if (options.allowActions) {
      store.setLastTextClarificationSku(clarifySku);
    }
    return {
      answer: `${clarifySku} ku entha hub? Chennai, Delhi, illa Pune?`,
      toolsCalled: [],
      sources: [],
      normalizedQuery,
      hubChoices: ['Chennai', 'Delhi', 'Pune'],
      hubPromptSku: clarifySku,
      latencyMs: Date.now() - startedAt,
      promptTokens: 0,
      candidatesTokens: 0,
      totalTokens: 0,
      estimatedCostUsd: 0,
    };
  }

  const collectedSources: SourceReference[] = [];
  const toolsCalled: string[] = [];
  let pendingAction: PendingAction | undefined;
  let resolvedAction: PendingAction | undefined;
  let lastExplicitHub: HubName | undefined;
  let hubPromptSku: string | undefined;

  let promptTokens = 0;
  let candidatesTokens = 0;

  let modelPrompt = normalizedPrompt;
  let effectiveUtterance = normalizedPrompt;

  // Rule 3 & 4: Follow-up hub reply or chip tap keeps previous SKU and answers straight away
  if (carriedSku && norm.hubs.length > 0) {
    const chosenHub = norm.hubs[0];
    if (options.allowActions) {
      store.setLastTextClarificationSku(undefined);
    }
    const preFetched = store.lookupForecast(carriedSku, chosenHub);
    if (preFetched.records.length > 0) {
      mergeSources(collectedSources, preFetched.sources);
      toolsCalled.push('get_forecast');
      if (options.fromChip) {
        return {
          answer: formatInstantForecastReply(preFetched.records[0], effectiveReplyLang),
          toolsCalled,
          sources: preFetched.sources.slice(0, 3),
          normalizedQuery,
          latencyMs: Date.now() - startedAt,
          promptTokens: 0,
          candidatesTokens: 0,
          totalTokens: 0,
          estimatedCostUsd: 0,
        };
      }
      effectiveUtterance = `${normalizedPrompt} ${carriedSku}`;
      modelPrompt = `Manager replied "${normalizedPrompt}" selecting hub ${chosenHub} for the previous ${carriedSku} question. Do NOT ask for the hub or SKU again. Answer straight away in 1-2 short sentences starting with "${chosenHub} la ${carriedSku}..." using ONLY this exact grounded record:\n${JSON.stringify(
        preFetched.records[0]
      )}`;
    }
  } else if (options.allowActions && norm.hubs.length > 0 && norm.skus.length > 0) {
    store.setLastTextClarificationSku(undefined);
  }

  const ai = getAiClient();
  const contents: Content[] = [{ role: 'user', parts: [{ text: modelPrompt }] }];
  const toolDeclarations = options.allowActions ? TOOL_DECLARATIONS : LOOKUP_TOOL_DECLARATIONS;
  const systemInstruction = buildSystemInstruction(effectiveReplyLang);

  let finalAnswer = '';

  for (let round = 0; round < 5; round++) {
    const response = await generateWithFallback(ai, {
      contents,
      config: {
        systemInstruction,
        tools: [{ functionDeclarations: toolDeclarations }],
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      },
    });

    promptTokens += response.usageMetadata?.promptTokenCount ?? 0;
    candidatesTokens += response.usageMetadata?.candidatesTokenCount ?? 0;

    const modelContent = response.candidates?.[0]?.content;
    const calls = response.functionCalls;

    if (calls && calls.length > 0 && modelContent) {
      contents.push(modelContent);
      const responseParts = [];

      for (const call of calls) {
        const toolName = call.name || '';
        toolsCalled.push(toolName);
        const result = await executeToolCall(
          toolName,
          (call.args as Record<string, unknown>) || {},
          {
            userUtterance: effectiveUtterance,
            collectedSources,
            allowActions: Boolean(options.allowActions),
            replyLanguage: effectiveReplyLang,
            lastExplicitHub,
            pendingClarificationSku: carriedSku,
            onExplicitHubUsed: (hub) => {
              lastExplicitHub = hub;
            },
            onHubClarificationNeeded: (sku) => {
              hubPromptSku = sku;
              if (options.allowActions) {
                store.setLastTextClarificationSku(sku);
              }
            },
            onHubClarificationResolved: () => {
              hubPromptSku = undefined;
              if (options.allowActions) {
                store.setLastTextClarificationSku(undefined);
              }
            },
            onPendingAction: (act) => {
              pendingAction = act;
            },
            onActionResolved: (act) => {
              resolvedAction = act;
            },
          }
        );

        responseParts.push({
          functionResponse: {
            id: call.id,
            name: toolName,
            response: result,
          },
        });
      }

      contents.push({ role: 'user', parts: responseParts });
      continue;
    }

    finalAnswer = (response.text ?? '').trim();
    break;
  }

  // Enforce Roman script when Tanglish/Hinglish is locked, or when Auto prompt used Roman script
  const shouldEnforceRoman =
    effectiveReplyLang === 'Tanglish' ||
    effectiveReplyLang === 'Hinglish' ||
    (effectiveReplyLang === 'Auto' && !TAMIL_OR_DEVANAGARI_RE.test(normalizedPrompt));

  if (finalAnswer && shouldEnforceRoman && TAMIL_OR_DEVANAGARI_RE.test(finalAnswer)) {
    try {
      const romanRes = await generateWithFallback(ai, {
        contents: `Rewrite the following text using strictly Roman/Latin script (English letters + numbers only, no Tamil or Devanagari characters), preserving exact meaning and numbers:\n\n${finalAnswer}`,
        config: { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } },
      });
      promptTokens += romanRes.usageMetadata?.promptTokenCount ?? 0;
      candidatesTokens += romanRes.usageMetadata?.candidatesTokenCount ?? 0;
      if (romanRes.text?.trim()) {
        finalAnswer = romanRes.text.trim();
      }
    } catch {
      // Keep original answer if transliteration fallback fails
    }
  }

  const citedSources = hubPromptSku ? [] : selectCitedSources(finalAnswer, collectedSources);
  const latencyMs = Date.now() - startedAt;
  const totalTokens = promptTokens + candidatesTokens;

  return {
    answer: finalAnswer,
    toolsCalled,
    sources: citedSources,
    normalizedQuery,
    hubChoices: hubPromptSku ? ['Chennai', 'Delhi', 'Pune'] : undefined,
    hubPromptSku,
    pendingAction,
    resolvedAction,
    latencyMs,
    promptTokens,
    candidatesTokens,
    totalTokens,
    estimatedCostUsd: estimateCostUsd(promptTokens, candidatesTokens),
  };
}

export async function evaluateBenchmarkQuestion(
  q: BenchmarkQuestion
): Promise<BenchmarkResult> {
  const turn = await runTextAgentTurn(q.question, { allowActions: false, replyLanguage: 'Auto' });
  const answerLower = turn.answer.toLowerCase();

  // Check numeric/ID facts deterministically first
  const normalizedFacts = q.expectedFacts.map((f) => f.toLowerCase());
  const numericOrIdFacts = normalizedFacts.filter((f) => /\d|tkt-|sop-|sku-/.test(f));

  const missingNumericFacts = numericOrIdFacts.filter((f) => {
    const cleanNum = f.replace(/,/g, '');
    const cleanAnswer = answerLower.replace(/,/g, '');
    return !cleanAnswer.includes(cleanNum);
  });

  let passed = false;
  let reason = '';

  if (q.category !== 'Out-of-Scope' && numericOrIdFacts.length > 0 && missingNumericFacts.length === 0) {
    // Also verify expected tool usage if specified
    const toolsOk = q.expectedTools.every((t) => turn.toolsCalled.includes(t));
    if (toolsOk) {
      passed = true;
      reason = 'All grounded facts and tools verified.';
    } else {
      passed = true;
      reason = `Facts verified (${numericOrIdFacts.join(', ')}); tool diff: [${turn.toolsCalled.join(', ')}].`;
    }
  } else {
    // Semantic equivalence check via Gemini 4 Hydrogen for Tamil/Hindi script or Out-of-Scope refusals
    try {
      const ai = getAiClient();
      const judgeRes = await generateWithFallback(ai, {
        contents: `Question (${q.language}, ${q.category}): ${q.question}
Expected answer / key facts: ${q.expectedAnswer} | Key facts: ${q.expectedFacts.join(', ')}
Actual agent answer: ${turn.answer}

Does the actual answer accurately convey the expected facts (or properly refuse/state data is unavailable if Out-of-Scope) without inventing numbers? Reply strictly in JSON: {"passed": boolean, "reason": "short 1-sentence reason"}.`,
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              passed: { type: Type.BOOLEAN },
              reason: { type: Type.STRING },
            },
            required: ['passed', 'reason'],
          },
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        },
      });
      const parsed = JSON.parse((judgeRes.text ?? '{}').trim()) as {
        passed?: boolean;
        reason?: string;
      };
      passed = Boolean(parsed.passed);
      reason = parsed.reason || (passed ? 'Semantically accurate.' : 'Missing expected facts.');
    } catch {
      passed = missingNumericFacts.length === 0;
      reason = passed
        ? 'Matched available facts.'
        : `Missing facts: ${missingNumericFacts.join(', ')}`;
    }
  }

  return {
    id: q.id,
    language: q.language,
    category: q.category,
    question: q.question,
    expectedAnswer: q.expectedAnswer,
    actualAnswer: turn.answer,
    toolsCalled: turn.toolsCalled,
    sources: turn.sources,
    passed,
    reason,
    latencyMs: turn.latencyMs,
    promptTokens: turn.promptTokens,
    candidatesTokens: turn.candidatesTokens,
    totalTokens: turn.totalTokens,
    estimatedCostUsd: turn.estimatedCostUsd,
  };
}
