import type { Warehouse } from '../types.ts';

export const VALID_SKUS_MIN = 101;
export const VALID_SKUS_MAX = 120;

export const LIVE_SPEECH_CONTEXT_HINTS = [
  'Chennai',
  'Delhi',
  'Pune',
  'SKU',
  'stock',
  'transfer',
  'ticket',
  'irukku',
  'evlo',
  'pannunga',
  'kitna',
];

export interface NormalizedTranscript {
  rawText: string;
  normalizedText: string;
  hubs: Warehouse[];
  skus: string[];
  displayLabel?: string;
}

// Match Chennai near-sounds (chenai, chennei, madras, chena, CHN) including glued suffixes like "chennaila"
const CHENNAI_RE =
  /chennai|chennei|chenai|madras|(?<![a-z])chena|(?<![a-z])chn(?=$|[^a-z]|la|le|ku|kku|mein|me|se|ko|to|from)|சென்னை|चेन्नई/gi;

// Match Delhi near-sounds (deli, dilli, delhy, DEL) while avoiding false matches inside "delivery", "model", "delay"
const DELHI_RE =
  /delhi|delhy|dilli|(?<![a-z])deli(?!(?:ver|cat|cio|ght|mit|ne|st|qu|ber))|(?<![a-z])del(?=$|[^a-z]|la|le|ku|kku|mein|me|se|ko)|டெல்லி|दिल्ली/gi;

// Match Pune near-sounds (poona, puney, poone, punay, PNQ) including glued forms like "punela"
const PUNE_RE = /puney|punay|poona|poone|pune|pnq|புனே|पुणे/gi;

// Match SKU prefixes ("SK", "SKU", "S K U", "skew", "esk", "MLSK", "LSK") followed by 101-120
const SKU_FUZZY_RE =
  /(?<![a-z])(?:mlsk|lsk|skew|sku|s[\s.\-]*k[\s.\-]*u|esk|sk)[\s.\-:]*(\d{3})(?=$|[^0-9])/gi;

interface HubMatch {
  index: number;
  length: number;
  hub: Warehouse;
}

function collectMatches(text: string, regex: RegExp, hub: Warehouse, out: HubMatch[]) {
  regex.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(text)) !== null) {
    out.push({ index: m.index, length: m[0].length, hub });
  }
}

// Match exact requested raw hub tokens deterministically (avoiding false "deli" match in "delivery")
const RAW_HUB_MATCH_RE =
  /chennai|chenai|madras|delhi|dilli|deli(?!ver|cat|cio|ght|mit|ne|st|qu|ber)|pune|poona|சென்னை|चेन्नई|டெல்லி|दिल्ली|புனே|पुणे/gi;

export function detectRawTranscriptHubs(rawTranscript: string): Warehouse[] {
  const matches: Warehouse[] = [];
  RAW_HUB_MATCH_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = RAW_HUB_MATCH_RE.exec(rawTranscript || '')) !== null) {
    const token = m[0].toLowerCase();
    const hub: Warehouse =
      token === 'chennai' ||
      token === 'chenai' ||
      token === 'madras' ||
      token === 'சென்னை' ||
      token === 'चेन्नई'
        ? 'Chennai'
        : token === 'delhi' ||
            token === 'dilli' ||
            token === 'deli' ||
            token === 'டெல்லி' ||
            token === 'दिल्ली'
          ? 'Delhi'
          : 'Pune';
    if (!matches.includes(hub)) {
      matches.push(hub);
    }
  }
  return matches;
}

export function formatNormalizedLabel(hubs: Warehouse[], skus: string[]): string | undefined {
  const uniqueHubs = Array.from(new Set(hubs));
  const uniqueSkus = Array.from(new Set(skus));
  if (uniqueHubs.length === 0 && uniqueSkus.length === 0) return undefined;

  const parts: string[] = [];
  if (uniqueHubs.length > 0) {
    parts.push(uniqueHubs.join(' → '));
  }
  if (uniqueSkus.length > 0) {
    parts.push(uniqueSkus.join(', '));
  }
  return `→ ${parts.join(' · ')}`;
}

export function normalizeTranscript(rawText: string): NormalizedTranscript {
  const text = rawText || '';
  if (!text.trim()) {
    return {
      rawText: text,
      normalizedText: '',
      hubs: [],
      skus: [],
    };
  }

  // 1. Collect all fuzzy hub matches in order of appearance
  const rawHubMatches: HubMatch[] = [];
  collectMatches(text, CHENNAI_RE, 'Chennai', rawHubMatches);
  collectMatches(text, DELHI_RE, 'Delhi', rawHubMatches);
  collectMatches(text, PUNE_RE, 'Pune', rawHubMatches);

  // Deduplicate overlapping spans (prefer earlier start, then longer match)
  rawHubMatches.sort((a, b) => a.index - b.index || b.length - a.length);
  const nonOverlappingHubs: HubMatch[] = [];
  let cursor = 0;
  for (const hm of rawHubMatches) {
    if (hm.index >= cursor) {
      nonOverlappingHubs.push(hm);
      cursor = hm.index + hm.length;
    }
  }

  // Replace hub spans from right-to-left (or rebuild cleanly) so glued suffixes like "punela" -> "Pune la"
  let rebuilt = '';
  let lastIdx = 0;
  const hubs: Warehouse[] = [];
  for (const hm of nonOverlappingHubs) {
    rebuilt += text.slice(lastIdx, hm.index) + hm.hub;
    const afterChar = text[hm.index + hm.length] || '';
    if (/[a-zA-Z]/.test(afterChar)) {
      rebuilt += ' ';
    }
    if (!hubs.includes(hm.hub)) {
      hubs.push(hm.hub);
    }
    lastIdx = hm.index + hm.length;
  }
  rebuilt += text.slice(lastIdx);

  // 2. Normalize fuzzy SKU tokens ("SK", "SKU", "S K U", "skew", "esk", "MLSK", "LSK" + 101-120)
  const skus: string[] = [];
  SKU_FUZZY_RE.lastIndex = 0;
  const normalizedText = rebuilt.replace(
    SKU_FUZZY_RE,
    (fullMatch, digits: string, offset: number, fullStr: string) => {
      const num = Number.parseInt(digits, 10);
      if (num >= VALID_SKUS_MIN && num <= VALID_SKUS_MAX) {
        const canonicalSku = `SKU-${num}`;
        if (!skus.includes(canonicalSku)) {
          skus.push(canonicalSku);
        }
        const nextChar = fullStr[offset + fullMatch.length] || '';
        return /[a-zA-Z]/.test(nextChar) ? `${canonicalSku} ` : canonicalSku;
      }
      return fullMatch;
    }
  );

  return {
    rawText: text,
    normalizedText,
    hubs,
    skus,
    displayLabel: formatNormalizedLabel(hubs, skus),
  };
}
