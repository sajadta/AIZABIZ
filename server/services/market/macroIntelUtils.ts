// Pure helpers for parsing safe public RSS headlines, scoring global macro quotes,
// detecting breaking news risk events, and assembling the unified MacroIntel snapshot.

export type MacroBias = 'CE_BIAS' | 'PE_BIAS' | 'NEUTRAL' | 'CHOPPY_AVOID';
export type EventRiskLevel = 'LOW' | 'ELEVATED' | 'HIGH';

export interface GlobalMacroQuote {
  id: string;
  label: string;
  ticker: string;
  price: number;
  changePct: number;
  impact: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
}

export interface MacroHeadline {
  title: string;
  source: string;
  publishedAt: string;
  url?: string;
  sentiment: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  isHighRisk: boolean;
}

export interface GroundedSource {
  title: string;
  url: string;
}

export interface MacroAiBrief {
  text: string;
  sources: GroundedSource[];
  generatedAt: string;
  model: string;
}

export interface MacroIntelSnapshot {
  bias: MacroBias;
  score: number; // -100 to +100
  macroQuoteScore: number;
  newsScore: number;
  eventRiskLevel: EventRiskLevel;
  eventRiskReasonEn: string;
  eventRiskReasonMl: string;
  preferredIndices: string[];
  summaryEn: string;
  summaryMl: string;
  globalQuotes: GlobalMacroQuote[];
  headlines: MacroHeadline[];
  aiBrief: MacroAiBrief | null;
  aiBriefError: string | null;
  updatedAt: string;
  sourcesUsed: string[];
}

export interface RawMacroTickerInput {
  id: string;
  label: string;
  ticker: string;
  price: number;
  changePct: number;
  /** +1 if higher price is bullish for Indian equities, -1 if inverse (DXY, US10Y, Crude, Gold, VIX). */
  polarity: 1 | -1;
  weight: number;
}

export function isSafeExternalUrl(rawUrl?: string): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const parsed = new URL(rawUrl.trim());
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function decodeXmlEntities(value: string): string {
  return value
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, code) => {
      const n = Number(code);
      return Number.isFinite(n) && n >= 32 && n <= 126 ? String.fromCharCode(n) : ' ';
    });
}

function stripTags(value: string): string {
  return value.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

function extractXmlTag(block: string, tag: string): string {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const m = block.match(re);
  if (!m) return '';
  return stripTags(decodeXmlEntities(m[1]));
}

const BULLISH_KEYWORDS = [
  'rally',
  'surge',
  'jumps',
  'gains',
  'record high',
  'all-time high',
  'rate cut',
  'fii buying',
  'fii inflow',
  'bullish',
  'breakout',
  'beats estimates',
  'strong gdp',
  'rebound',
  'upbeat',
  'optimism',
  'rises',
  'climbs',
];

const BEARISH_KEYWORDS = [
  'crash',
  'plunge',
  'slump',
  'tumbles',
  'falls sharply',
  'sell-off',
  'selloff',
  'fii selling',
  'fii outflow',
  'bearish',
  'breakdown',
  'rate hike',
  'recession',
  'weak gdp',
  'warning',
  'drops',
  'slides',
  'tanks',
];

const HIGH_RISK_KEYWORDS = [
  'emergency rate',
  'war escalat',
  'missile',
  'circuit breaker',
  'trading halt',
  'rbi policy decision',
  'rbi monetary policy',
  'fed rate decision',
  'fomc decision',
  'union budget',
  'flash crash',
  'tariff shock',
  'sanctions',
  'bank collapse',
  'geopolitical crisis',
  'black swan',
];

export function classifyHeadline(title: string): {
  sentiment: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  isHighRisk: boolean;
} {
  const lower = title.toLowerCase();
  const isHighRisk = HIGH_RISK_KEYWORDS.some((kw) => lower.includes(kw));
  let bull = 0;
  let bear = 0;
  for (const kw of BULLISH_KEYWORDS) {
    if (lower.includes(kw)) bull += 1;
  }
  for (const kw of BEARISH_KEYWORDS) {
    if (lower.includes(kw)) bear += 1;
  }
  if (bull > bear) return { sentiment: 'BULLISH', isHighRisk };
  if (bear > bull) return { sentiment: 'BEARISH', isHighRisk };
  return { sentiment: 'NEUTRAL', isHighRisk };
}

export function parseRssHeadlines(
  xml: string,
  defaultSource = 'Google News',
  maxItems = 10,
): MacroHeadline[] {
  if (!xml || typeof xml !== 'string') return [];
  const items = xml.match(/<item\b[\s\S]*?<\/item>/gi) || [];
  const result: MacroHeadline[] = [];

  for (const itemXml of items) {
    if (result.length >= maxItems) break;
    const rawTitle = extractXmlTag(itemXml, 'title');
    if (!rawTitle) continue;
    const source = extractXmlTag(itemXml, 'source') || defaultSource;
    const title = rawTitle.replace(/\s+-\s+[^-]{2,45}$/, '').trim() || rawTitle;
    const rawLink = extractXmlTag(itemXml, 'link');
    const publishedAt = extractXmlTag(itemXml, 'pubDate');
    const { sentiment, isHighRisk } = classifyHeadline(title);
    result.push({
      title: title.slice(0, 180),
      source: source.slice(0, 60),
      publishedAt,
      ...(isSafeExternalUrl(rawLink) ? { url: rawLink } : {}),
      sentiment,
      isHighRisk,
    });
  }

  return result;
}

export function scoreMacroQuotes(inputs: RawMacroTickerInput[]): {
  quotes: GlobalMacroQuote[];
  score: number;
  vixLevel: number | null;
} {
  let weightedSum = 0;
  let totalWeight = 0;
  let vixLevel: number | null = null;
  const quotes: GlobalMacroQuote[] = [];

  for (const item of inputs) {
    if (!Number.isFinite(item.price) || item.price <= 0 || !Number.isFinite(item.changePct)) {
      continue;
    }
    const clampedPct = Math.max(-5, Math.min(5, item.changePct));
    if (item.id === 'INDIA_VIX') {
      vixLevel = item.price;
    }

    const directionalPct = clampedPct * item.polarity;
    const impact: 'BULLISH' | 'BEARISH' | 'NEUTRAL' =
      directionalPct >= 0.25 ? 'BULLISH' : directionalPct <= -0.25 ? 'BEARISH' : 'NEUTRAL';

    // Convert +/-2.5% move to +/-100 contribution before weighting
    const contribution = Math.max(-100, Math.min(100, directionalPct * 40));
    weightedSum += contribution * item.weight;
    totalWeight += item.weight;

    quotes.push({
      id: item.id,
      label: item.label,
      ticker: item.ticker,
      price: Number(item.price.toFixed(2)),
      changePct: Number(item.changePct.toFixed(2)),
      impact,
    });
  }

  const rawScore = totalWeight > 0 ? Math.round(weightedSum / totalWeight) : 0;
  return {
    quotes,
    score: Math.max(-100, Math.min(100, rawScore)),
    vixLevel,
  };
}

export function scoreNewsSentiment(headlines: MacroHeadline[]): {
  newsScore: number;
  highRiskCount: number;
  bearishCount: number;
  bullishCount: number;
} {
  let bullishCount = 0;
  let bearishCount = 0;
  let highRiskCount = 0;
  for (const h of headlines) {
    if (h.sentiment === 'BULLISH') bullishCount += 1;
    else if (h.sentiment === 'BEARISH') bearishCount += 1;
    if (h.isHighRisk) highRiskCount += 1;
  }
  const totalDirectional = bullishCount + bearishCount;
  const newsScore =
    totalDirectional > 0
      ? Math.round(((bullishCount - bearishCount) / Math.max(3, totalDirectional)) * 100)
      : 0;
  return {
    newsScore: Math.max(-100, Math.min(100, newsScore)),
    highRiskCount,
    bearishCount,
    bullishCount,
  };
}

export function combineMacroIntel(params: {
  rawQuotes: RawMacroTickerInput[];
  headlines: MacroHeadline[];
  aiBrief: MacroAiBrief | null;
  aiBriefError: string | null;
  sourcesUsed: string[];
  nowIso?: string;
}): MacroIntelSnapshot {
  const { rawQuotes, headlines, aiBrief, aiBriefError, sourcesUsed, nowIso } = params;
  const { quotes, score: macroQuoteScore, vixLevel } = scoreMacroQuotes(rawQuotes);
  const { newsScore, highRiskCount } = scoreNewsSentiment(headlines);

  const hasQuotes = quotes.length > 0;
  const hasNews = headlines.length > 0;
  const combinedScore =
    hasQuotes && hasNews
      ? Math.round(macroQuoteScore * 0.72 + newsScore * 0.28)
      : hasQuotes
        ? macroQuoteScore
        : newsScore;

  let eventRiskLevel: EventRiskLevel = 'LOW';
  let eventRiskReasonEn = 'No major macro shock headline detected.';
  let eventRiskReasonMl = 'വലിയ മാക്രോ ഷോക്ക് വാർത്തകളൊന്നും നിലവിൽ കണ്ടെത്തിയിട്ടില്ല.';

  if (highRiskCount >= 2 || (vixLevel !== null && vixLevel >= 24)) {
    eventRiskLevel = 'HIGH';
    eventRiskReasonEn =
      vixLevel !== null && vixLevel >= 24
        ? `Elevated India VIX (${vixLevel.toFixed(1)}) signals extreme volatility risk — pausing fresh entries.`
        : `Multiple high-risk breaking event headlines (${highRiskCount}) detected — Risk Shield active.`;
    eventRiskReasonMl =
      vixLevel !== null && vixLevel >= 24
        ? `India VIX ഉയർന്ന നിലയിലാണ് (${vixLevel.toFixed(1)}) — ഉയർന്ന റിസ്ക് കാരണം പുതിയ എൻട്രികൾ നിർത്തിവെക്കുന്നു.`
        : `അപ്രതീക്ഷിത വലിയ മാർക്കറ്റ് വാർത്തകൾ (${highRiskCount}) കണ്ടെത്തി — റിസ്ക് ഷീൽഡ് സജീവമാണ്.`;
  } else if (highRiskCount === 1 || (vixLevel !== null && vixLevel >= 18.5)) {
    eventRiskLevel = 'ELEVATED';
    eventRiskReasonEn =
      vixLevel !== null && vixLevel >= 18.5
        ? `India VIX (${vixLevel.toFixed(1)}) is elevated — sizing cautiously.`
        : 'Key macro event headline detected — apply stricter entry confirmation.';
    eventRiskReasonMl =
      vixLevel !== null && vixLevel >= 18.5
        ? `India VIX (${vixLevel.toFixed(1)}) അൽപ്പം ഉയർന്നതാണ് — ജാഗ്രതയോടെ മാത്രം ട്രേഡ് ചെയ്യുക.`
        : 'പ്രധാന മാക്രോ വാർത്ത കണ്ടെത്തി — കൂടുതൽ ഉറപ്പോടെ മാത്രം എൻട്രി എടുക്കുക.';
  }

  let bias: MacroBias = 'NEUTRAL';
  if (eventRiskLevel === 'HIGH') {
    bias = 'CHOPPY_AVOID';
  } else if (combinedScore >= 20) {
    bias = 'CE_BIAS';
  } else if (combinedScore <= -20) {
    bias = 'PE_BIAS';
  } else if (vixLevel !== null && vixLevel >= 19) {
    bias = 'CHOPPY_AVOID';
  }

  const preferredIndices =
    bias === 'CHOPPY_AVOID'
      ? []
      : bias === 'CE_BIAS' || bias === 'PE_BIAS'
        ? ['NIFTY 50', 'BANKNIFTY', 'SENSEX']
        : ['NIFTY 50', 'FINNIFTY'];

  const summaryEn =
    bias === 'CE_BIAS'
      ? `Global macro & news flow lean Bullish (Score +${combinedScore}). Favor confirmed CE rallies.`
      : bias === 'PE_BIAS'
        ? `Global macro & news flow lean Bearish (Score ${combinedScore}). Favor confirmed PE breakdowns.`
        : bias === 'CHOPPY_AVOID'
          ? `Volatility / event risk shield active (Score ${combinedScore}). Avoid chasing choppy moves.`
          : `Global cues are mixed/neutral (Score ${combinedScore >= 0 ? '+' : ''}${combinedScore}). Trade only strong index breakouts.`;

  const summaryMl =
    bias === 'CE_BIAS'
      ? `ആഗോള സൂചനകളും വാർത്തകളും ബുള്ളിഷ് ആണ് (സ്കോർ +${combinedScore}). ഉറപ്പുള്ള CE റാലികൾക്ക് മുൻഗണന നൽകുക.`
      : bias === 'PE_BIAS'
        ? `ആഗോള സൂചനകളും വാർത്തകളും ബെയറിഷ് ആണ് (സ്കോർ ${combinedScore}). ഉറപ്പുള്ള PE നീക്കങ്ങൾക്ക് മുൻഗണന നൽകുക.`
        : bias === 'CHOPPY_AVOID'
          ? `വോളറ്റിലിറ്റി / വാർത്താ റിസ്ക് ഷീൽഡ് സജീവമാണ് (സ്കോർ ${combinedScore}). അസ്ഥിര നീക്കങ്ങളിൽ ട്രേഡ് ഒഴിവാക്കുക.`
          : `ആഗോള സൂചനകൾ മിശ്രമാണ് (സ്കോർ ${combinedScore >= 0 ? '+' : ''}${combinedScore}). ശക്തമായ ഇൻഡക്സ് ബ്രേക്ക്ഔട്ടിൽ മാത്രം ട്രേഡ് ചെയ്യുക.`;

  return {
    bias,
    score: combinedScore,
    macroQuoteScore,
    newsScore,
    eventRiskLevel,
    eventRiskReasonEn,
    eventRiskReasonMl,
    preferredIndices,
    summaryEn,
    summaryMl,
    globalQuotes: quotes,
    headlines,
    aiBrief,
    aiBriefError,
    updatedAt: nowIso || new Date().toISOString(),
    sourcesUsed,
  };
}
