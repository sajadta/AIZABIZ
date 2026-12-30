// Live Global Macro, Google News RSS, and Server-Side Gemini Google Search Grounding service.
// Never uses scraping or untrusted user-supplied URLs; all external hosts are fixed allowlisted public feeds.

import { GoogleGenAI } from '@google/genai';
import {
  combineMacroIntel,
  isSafeExternalUrl,
  parseRssHeadlines,
  type GroundedSource,
  type MacroAiBrief,
  type MacroHeadline,
  type MacroIntelSnapshot,
  type RawMacroTickerInput,
} from './macroIntelUtils';

const MACRO_TICKERS: Array<{
  id: string;
  label: string;
  ticker: string;
  polarity: 1 | -1;
  weight: number;
}> = [
  { id: 'SP500', label: 'S&P 500', ticker: '^GSPC', polarity: 1, weight: 22 },
  { id: 'NASDAQ', label: 'Nasdaq', ticker: '^IXIC', polarity: 1, weight: 20 },
  { id: 'DOW_FUT', label: 'Dow Fut', ticker: 'YM=F', polarity: 1, weight: 14 },
  { id: 'INDIA_VIX', label: 'India VIX', ticker: '^INDIAVIX', polarity: -1, weight: 16 },
  { id: 'DXY', label: 'Dollar (DXY)', ticker: 'DX-Y.NYB', polarity: -1, weight: 10 },
  { id: 'US10Y', label: 'US 10Y Yield', ticker: '^TNX', polarity: -1, weight: 8 },
  { id: 'CRUDE', label: 'Crude Oil', ticker: 'CL=F', polarity: -1, weight: 6 },
  { id: 'GOLD', label: 'Gold', ticker: 'GC=F', polarity: -1, weight: 4 },
];

const GOOGLE_NEWS_RSS_URL =
  'https://news.google.com/rss/search?q=' +
  encodeURIComponent('(NSE OR Nifty OR BankNifty OR Sensex OR RBI OR "FII DII") when:1d') +
  '&hl=en-IN&gl=IN&ceid=IN:en';

const CACHE_TTL_MS = 3 * 60 * 1000;
const MANUAL_REFRESH_COOLDOWN_MS = 60 * 1000;
const AI_BRIEF_TTL_MS = 20 * 60 * 1000;

let cachedSnapshot: MacroIntelSnapshot | null = null;
let cachedAtMs = 0;
let cachedAiBrief: MacroAiBrief | null = null;
let cachedAiBriefAtMs = 0;
let lastAiBriefError: string | null = null;
let inFlightFetch: Promise<MacroIntelSnapshot> | null = null;

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || !apiKey.trim()) return null;
  return new GoogleGenAI({
    apiKey: apiKey.trim(),
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

async function fetchYahooMacroTicker(def: (typeof MACRO_TICKERS)[number]): Promise<RawMacroTickerInput | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 6500);
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(def.ticker)}?interval=1d&range=5d`;
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0' },
    });
    if (!res.ok) return null;
    const json: any = await res.json().catch(() => null);
    const result = json?.chart?.result?.[0];
    const meta = result?.meta;
    const closes: number[] = (result?.indicators?.quote?.[0]?.close || []).filter(
      (n: any) => typeof n === 'number' && Number.isFinite(n) && n > 0,
    );
    const price = Number(meta?.regularMarketPrice || closes[closes.length - 1] || 0);
    // On range=5d, Yahoo's chartPreviousClose is 5 sessions ago; prefer previousClose or prior daily close.
    const prevClose = Number(
      meta?.previousClose ||
        (closes.length >= 2 ? closes[closes.length - 2] : meta?.chartPreviousClose || price),
    );
    if (!Number.isFinite(price) || price <= 0) return null;
    const changePct = prevClose > 0 ? ((price - prevClose) / prevClose) * 100 : 0;
    return {
      id: def.id,
      label: def.label,
      ticker: def.ticker,
      price,
      changePct,
      polarity: def.polarity,
      weight: def.weight,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchGoogleNewsHeadlines(): Promise<MacroHeadline[]> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 7000);
  try {
    const res = await fetch(GOOGLE_NEWS_RSS_URL, {
      signal: ctrl.signal,
      headers: {
        Accept: 'application/rss+xml, application/xml, text/xml',
        'User-Agent': 'Mozilla/5.0',
      },
    });
    if (!res.ok) return [];
    const xml = await res.text();
    return parseRssHeadlines(xml, 'Google News', 10);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

export function getCachedMacroIntel(): MacroIntelSnapshot | null {
  return cachedSnapshot;
}

export async function getLiveMacroIntel(forceRefresh = false): Promise<MacroIntelSnapshot> {
  const now = Date.now();
  if (
    cachedSnapshot &&
    ((!forceRefresh && now - cachedAtMs < CACHE_TTL_MS) ||
      (forceRefresh && now - cachedAtMs < MANUAL_REFRESH_COOLDOWN_MS))
  ) {
    return cachedSnapshot;
  }

  if (inFlightFetch) return inFlightFetch;

  inFlightFetch = (async () => {
    try {
      const [tickerResults, headlines] = await Promise.all([
        Promise.all(MACRO_TICKERS.map((def) => fetchYahooMacroTicker(def))),
        fetchGoogleNewsHeadlines(),
      ]);

      const rawQuotes = tickerResults.filter((x): x is RawMacroTickerInput => x !== null);
      const sourcesUsed: string[] = [];
      if (rawQuotes.length > 0) sourcesUsed.push('Yahoo Finance Global Macro');
      if (headlines.length > 0) sourcesUsed.push('Google News RSS');
      if (cachedAiBrief) sourcesUsed.push('Gemini Google Search Grounding');

      const snapshot = combineMacroIntel({
        rawQuotes,
        headlines,
        aiBrief: cachedAiBrief,
        aiBriefError: lastAiBriefError,
        sourcesUsed,
      });

      cachedSnapshot = snapshot;
      cachedAtMs = Date.now();
      return snapshot;
    } finally {
      inFlightFetch = null;
    }
  })();

  return inFlightFetch;
}

export async function generateGroundedMarketBrief(force = false): Promise<{
  ok: boolean;
  snapshot: MacroIntelSnapshot;
  error?: string;
}> {
  const now = Date.now();
  if (!force && cachedAiBrief && now - cachedAiBriefAtMs < AI_BRIEF_TTL_MS) {
    const snapshot = await getLiveMacroIntel(false);
    return { ok: true, snapshot };
  }

  const ai = getGeminiClient();
  if (!ai) {
    lastAiBriefError = 'GEMINI_API_KEY is not configured on the server.';
    const snapshot = await getLiveMacroIntel(false);
    return { ok: false, snapshot, error: lastAiBriefError };
  }

  const baseSnapshot = await getLiveMacroIntel(false);
  const quoteLines = baseSnapshot.globalQuotes
    .map((q) => `${q.label}: ${q.price} (${q.changePct >= 0 ? '+' : ''}${q.changePct}%)`)
    .join(', ');
  const headlineLines = baseSnapshot.headlines
    .slice(0, 8)
    .map((h, i) => `${i + 1}. [${h.source}] ${h.title} (${h.sentiment}${h.isHighRisk ? ', HIGH RISK' : ''})`)
    .join('\n');

  try {
    const interaction = await ai.interactions.create({
      model: 'gemini-helium',
      input:
        `Search the latest verified news for the Indian stock market (NIFTY 50, BANKNIFTY, SENSEX, RBI policy, US Fed, FII/DII flows, and major global cues) as of today. ` +
        `Current global cues snapshot: ${quoteLines || 'Unavailable'}. ` +
        `Give a concise 4-line intraday briefing covering: (1) Expected direction bias (Bullish/Bearish/Sideways), (2) Top 2 catalysts, (3) Any high-risk event today to avoid, and (4) One short Malayalam summary sentence at the end.`,
      system_instruction:
        'You are a disciplined Indian equity/options macro analyst. Be factual, concise, and never promise guaranteed profits. Cite verified recent developments only.',
      tools: [{ type: 'google_search' }],
      store: false,
    });

    const text = (interaction.output_text || '').trim();
    if (!text) {
      throw new Error('Empty response from Gemini Search Grounding.');
    }

    const sourcesMap = new Map<string, GroundedSource>();
    for (const step of interaction.steps ?? []) {
      if (step.type === 'model_output') {
        for (const block of step.content ?? []) {
          if (block.type === 'text') {
            for (const ann of block.annotations ?? []) {
              if (ann.type === 'url_citation' && ann.url && isSafeExternalUrl(ann.url)) {
                const url = ann.url;
                sourcesMap.set(url, {
                  url,
                  title: (ann.title || new URL(url).hostname).slice(0, 80),
                });
              }
            }
          }
        }
      }
    }

    cachedAiBrief = {
      text: text.slice(0, 2000),
      sources: Array.from(sourcesMap.values()).slice(0, 6),
      generatedAt: new Date().toISOString(),
      model: 'gemini-helium (Google Search)',
    };
    cachedAiBriefAtMs = Date.now();
    lastAiBriefError = null;

    const sourcesUsed = Array.from(
      new Set([...(baseSnapshot.sourcesUsed || []), 'Gemini Google Search Grounding']),
    );
    cachedSnapshot = {
      ...baseSnapshot,
      aiBrief: cachedAiBrief,
      aiBriefError: null,
      sourcesUsed,
      updatedAt: new Date().toISOString(),
    };
    return { ok: true, snapshot: cachedSnapshot };
  } catch (searchErr: any) {
    // Graceful fallback when Google Search grounding quota (429) or demand (503) blocks web search:
    // synthesize strictly from the verified live Yahoo Finance quotes + Google News RSS headlines.
    try {
      const fallbackInteraction = await ai.interactions.create({
        model: 'gemini-3.5-flash-lite',
        input:
          `Using ONLY the verified live market data and headlines below, write a concise 4-line briefing for Indian options traders (NIFTY/BANKNIFTY/SENSEX):\n` +
          `Global Quotes: ${quoteLines || 'Unavailable'}\n` +
          `System Score: ${baseSnapshot.score} (${baseSnapshot.bias}), Event Risk: ${baseSnapshot.eventRiskLevel}\n` +
          `Latest Headlines:\n${headlineLines || 'None available'}\n\n` +
          `Format: (1) Expected direction bias, (2) Top 2 catalysts from the headlines/quotes above, (3) Any risk to watch, and (4) One short Malayalam summary sentence at the end.`,
        system_instruction:
          'You are a factual Indian equity/options macro analyst. Rely ONLY on the provided live quotes and headlines. Do not invent facts or promise guaranteed profits.',
        store: false,
      });

      const fallbackText = (fallbackInteraction.output_text || '').trim();
      if (!fallbackText) {
        throw new Error('Empty fallback synthesis response.');
      }

      const rssSources: GroundedSource[] = baseSnapshot.headlines
        .filter((h) => h.url && isSafeExternalUrl(h.url))
        .slice(0, 5)
        .map((h) => ({
          url: h.url as string,
          title: `${h.source}: ${h.title}`.slice(0, 80),
        }));

      cachedAiBrief = {
        text: fallbackText.slice(0, 2000),
        sources: rssSources,
        generatedAt: new Date().toISOString(),
        model: 'gemini-3.5-flash-lite (Live Macro + RSS)',
      };
      cachedAiBriefAtMs = Date.now();
      lastAiBriefError = null;

      const sourcesUsed = Array.from(
        new Set([...(baseSnapshot.sourcesUsed || []), 'Gemini Live Macro + RSS Synthesis']),
      );
      cachedSnapshot = {
        ...baseSnapshot,
        aiBrief: cachedAiBrief,
        aiBriefError: null,
        sourcesUsed,
        updatedAt: new Date().toISOString(),
      };
      return { ok: true, snapshot: cachedSnapshot };
    } catch (fallbackErr: any) {
      const msg = String(
        fallbackErr?.message || searchErr?.message || 'Market brief unavailable right now',
      ).slice(0, 200);
      lastAiBriefError = msg;
      if (cachedSnapshot) {
        cachedSnapshot = { ...cachedSnapshot, aiBriefError: msg };
      }
      return { ok: false, snapshot: cachedSnapshot || baseSnapshot, error: msg };
    }
  }
}
