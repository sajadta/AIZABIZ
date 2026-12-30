import React, { useCallback, useEffect, useState } from 'react';
import {
  Globe,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  ExternalLink,
  Newspaper,
  CalendarOff,
} from 'lucide-react';
import type { Language } from '../../types';
import { apiFetch } from '../../utils/terminalAuth';

interface GlobalQuoteItem {
  id: string;
  label: string;
  ticker: string;
  price: number;
  changePct: number;
  impact: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
}

interface HeadlineItem {
  title: string;
  source: string;
  publishedAt: string;
  url?: string;
  sentiment: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  isHighRisk: boolean;
}

interface GroundedSource {
  title: string;
  url: string;
}

interface MacroIntelResponse {
  bias: 'CE_BIAS' | 'PE_BIAS' | 'NEUTRAL' | 'CHOPPY_AVOID';
  score: number;
  macroQuoteScore: number;
  newsScore: number;
  eventRiskLevel: 'LOW' | 'ELEVATED' | 'HIGH';
  eventRiskReasonEn: string;
  eventRiskReasonMl: string;
  preferredIndices: string[];
  summaryEn: string;
  summaryMl: string;
  globalQuotes: GlobalQuoteItem[];
  headlines: HeadlineItem[];
  aiBrief: {
    text: string;
    sources: GroundedSource[];
    generatedAt: string;
    model: string;
  } | null;
  aiBriefError: string | null;
  updatedAt: string;
  sourcesUsed: string[];
  holiday?: {
    date: string;
    isHoliday: boolean;
    description: string;
    marketStatus: string;
  };
}

function getSafeHref(url?: string): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return parsed.href;
  } catch {
    return null;
  }
  return null;
}

export const MarketIntelPanel: React.FC<{ language: Language }> = ({ language }) => {
  const [data, setData] = useState<MacroIntelResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [aiLoading, setAiLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const fetchIntel = useCallback(async (refresh = false) => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await apiFetch(`/api/market/macro-intel${refresh ? '?refresh=1' : ''}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as MacroIntelResponse;
      setData(json);
    } catch {
      setErrorMsg(
        language === 'ml'
          ? 'ഗ്ലോബൽ മാക്രോ ഡാറ്റ ലോഡ് ചെയ്യാൻ കഴിഞ്ഞില്ല.'
          : 'Unable to load global macro intelligence.',
      );
    } finally {
      setLoading(false);
    }
  }, [language]);

  const handleGenerateAiBrief = async () => {
    setAiLoading(true);
    setErrorMsg(null);
    try {
      const res = await apiFetch('/api/market/macro-intel/ai-brief', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force: true }),
      });
      const json = await res.json().catch(() => null);
      if (json?.data) {
        setData(json.data as MacroIntelResponse);
      }
      if (!res.ok) {
        setErrorMsg(
          json?.error ||
            (language === 'ml'
              ? 'Google Search വിശകലനം ലഭ്യമായില്ല.'
              : 'Google Search grounding brief unavailable.'),
        );
      }
    } catch {
      setErrorMsg(
        language === 'ml'
          ? 'Google Search വിശകലനം ലോഡ് ചെയ്യാൻ കഴിഞ്ഞില്ല.'
          : 'Failed to request Google Search briefing.',
      );
    } finally {
      setAiLoading(false);
    }
  };

  useEffect(() => {
    void fetchIntel(false);
    const id = setInterval(() => {
      void fetchIntel(false);
    }, 3 * 60 * 1000);
    return () => clearInterval(id);
  }, [fetchIntel]);

  const biasMeta = (() => {
    switch (data?.bias) {
      case 'CE_BIAS':
        return {
          label: language === 'ml' ? 'CE ബുള്ളിഷ് ബയാസ്' : 'CE Bullish Bias',
          cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40',
        };
      case 'PE_BIAS':
        return {
          label: language === 'ml' ? 'PE ബെയറിഷ് ബയാസ്' : 'PE Bearish Bias',
          cls: 'bg-rose-500/15 text-rose-300 border-rose-500/40',
        };
      case 'CHOPPY_AVOID':
        return {
          label: language === 'ml' ? 'റിസ്ക് / ഒഴിവാക്കുക' : 'Choppy / Avoid',
          cls: 'bg-amber-500/15 text-amber-300 border-amber-500/40',
        };
      default:
        return {
          label: language === 'ml' ? 'ന്യൂട്രൽ / മിശ്രം' : 'Neutral / Mixed',
          cls: 'bg-slate-700/40 text-slate-200 border-slate-600/50',
        };
    }
  })();

  const riskBadgeCls =
    data?.eventRiskLevel === 'HIGH'
      ? 'bg-rose-500/20 text-rose-300 border-rose-500/40'
      : data?.eventRiskLevel === 'ELEVATED'
        ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
        : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30';

  const scorePct = Math.max(0, Math.min(100, Math.round(((data?.score ?? 0) + 100) / 2)));

  return (
    <div className="lg:col-span-2 rounded-2xl bg-[#0a101d] border border-slate-800/90 p-4 space-y-4 shadow-xl">
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-cyan-500/15 border border-cyan-500/30 flex items-center justify-center text-cyan-300 shrink-0">
            <Globe className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <h3 className="text-sm font-black text-white truncate">
              {language === 'ml'
                ? 'ഗ്ലോബൽ മാക്രോ & Google വാർത്താ ഇന്റലിജൻസ്'
                : 'Global Macro & Google News Intelligence'}
            </h3>
            <p className="text-[11px] text-slate-400 truncate">
              {language === 'ml'
                ? 'എഞ്ചിൻ ഫിൽറ്റർ: ദിശാ നിർണ്ണയം + ഇവന്റ് റിസ്ക് ഷീൽഡ് + ഇൻഡക്സ് റാങ്കിംഗ്'
                : 'Engine Filter: Direction Bias + Event Risk Shield + Index Ranking'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleGenerateAiBrief}
            disabled={aiLoading}
            className="px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-bold flex items-center gap-1.5 transition active:scale-95"
          >
            <Sparkles className={`w-3.5 h-3.5 ${aiLoading ? 'animate-spin' : ''}`} />
            <span>
              {aiLoading
                ? language === 'ml'
                  ? 'തിരയുന്നു...'
                  : 'Searching...'
                : language === 'ml'
                  ? 'Google AI വിശകലനം'
                  : 'Google Search Brief'}
            </span>
          </button>
          <button
            type="button"
            onClick={() => void fetchIntel(true)}
            disabled={loading}
            className="px-2.5 py-1.5 rounded-xl border border-slate-700 bg-slate-900 hover:bg-slate-800 text-slate-200 text-xs font-semibold flex items-center gap-1 transition"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>{language === 'ml' ? 'പുതുക്കുക' : 'Refresh'}</span>
          </button>
        </div>
      </div>

      {/* Holiday Notice */}
      {data?.holiday?.isHoliday && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-950/35 px-3 py-2 flex items-center gap-2 text-xs text-amber-200">
          <CalendarOff className="w-4 h-4 shrink-0 text-amber-300" />
          <span>
            {language === 'ml'
              ? `ഇന്ന് എക്സ്ചേഞ്ച് അവധി ദിനമാണ്: ${data.holiday.description} — പുതിയ അൽഗോ എൻട്രികൾ സുരക്ഷിതമായി നിർത്തിവെച്ചിരിക്കുന്നു.`
              : `Exchange Trading Holiday: ${data.holiday.description} — automated entries safely paused.`}
          </span>
        </div>
      )}

      {errorMsg && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-950/30 px-3 py-2 text-xs text-rose-200">
          {errorMsg}
        </div>
      )}

      {/* Bias & Risk Summary */}
      {data && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div className="md:col-span-2 rounded-xl bg-slate-950/70 border border-slate-800/80 p-3 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className={`px-2.5 py-0.5 rounded-lg border text-xs font-bold ${biasMeta.cls}`}>
                {biasMeta.label} ({data.score >= 0 ? `+${data.score}` : data.score})
              </span>
              <span className={`px-2 py-0.5 rounded-lg border text-[11px] font-bold flex items-center gap-1 ${riskBadgeCls}`}>
                <ShieldAlert className="w-3 h-3" />
                {language === 'ml' ? 'റിസ്ക്' : 'Risk'}: {data.eventRiskLevel}
              </span>
            </div>
            <div className="h-2 w-full rounded-full bg-slate-800 overflow-hidden">
              <div
                className={`h-full transition-all duration-500 ${
                  data.score >= 20
                    ? 'bg-emerald-500'
                    : data.score <= -20
                      ? 'bg-rose-500'
                      : 'bg-cyan-500'
                }`}
                style={{ width: `${scorePct}%` }}
              />
            </div>
            <p className="text-xs text-slate-200 leading-relaxed">
              {language === 'ml' ? data.summaryMl : data.summaryEn}
            </p>
            <p className="text-[11px] text-slate-400">
              {language === 'ml' ? data.eventRiskReasonMl : data.eventRiskReasonEn}
            </p>
          </div>

          <div className="rounded-xl bg-slate-950/70 border border-slate-800/80 p-3 flex flex-col justify-between gap-2">
            <div>
              <div className="text-[10px] uppercase tracking-wider text-slate-400 font-bold">
                {language === 'ml' ? 'മുൻഗണന ഇൻഡക്സുകൾ' : 'Preferred Indices'}
              </div>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {data.preferredIndices.length > 0 ? (
                  data.preferredIndices.map((idx) => (
                    <span
                      key={idx}
                      className="px-2 py-0.5 rounded-lg bg-cyan-500/10 border border-cyan-500/30 text-cyan-200 text-[11px] font-bold"
                    >
                      {idx}
                    </span>
                  ))
                ) : (
                  <span className="text-xs text-amber-300 font-semibold">
                    {language === 'ml' ? 'പുതിയ എൻട്രി താൽക്കാലികമായി നിർത്തി' : 'Entries paused (Risk Shield)'}
                  </span>
                )}
              </div>
            </div>
            <div className="text-[10px] text-slate-500">
              {language === 'ml' ? 'മാക്രോ' : 'Macro'}: {data.macroQuoteScore} •{' '}
              {language === 'ml' ? 'വാർത്ത' : 'News'}: {data.newsScore}
            </div>
          </div>
        </div>
      )}

      {/* Global Macro Strip */}
      {data && data.globalQuotes.length > 0 && (
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2">
          {data.globalQuotes.map((q) => (
            <div
              key={q.id}
              className="rounded-xl bg-slate-950/60 border border-slate-800/80 px-2.5 py-2"
            >
              <div className="text-[10px] text-slate-400 font-semibold truncate">{q.label}</div>
              <div className="text-xs font-mono font-bold text-white mt-0.5">{q.price}</div>
              <div
                className={`text-[10px] font-mono font-bold ${
                  q.impact === 'BULLISH'
                    ? 'text-emerald-400'
                    : q.impact === 'BEARISH'
                      ? 'text-rose-400'
                      : 'text-slate-400'
                }`}
              >
                {q.changePct >= 0 ? `+${q.changePct}%` : `${q.changePct}%`}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Grounded AI Brief */}
      {data?.aiBrief && (
        <div className="rounded-xl bg-indigo-950/25 border border-indigo-500/30 p-3 space-y-2">
          <div className="flex items-center justify-between gap-2 text-[11px] font-bold text-indigo-300">
            <span className="flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5" />
              {data.aiBrief.model.includes('Google Search')
                ? language === 'ml'
                  ? 'Google Search അടിസ്ഥാനമാക്കിയ വിശകലനം'
                  : 'Verified Google Search Briefing'
                : language === 'ml'
                  ? 'ലൈവ് മാക്രോ & Google News AI വിശകലനം'
                  : 'Live Macro & Google News AI Briefing'}
            </span>
            <span className="text-slate-400 font-mono text-[10px]">{data.aiBrief.model}</span>
          </div>
          <p className="text-xs text-slate-200 whitespace-pre-line leading-relaxed">
            {data.aiBrief.text}
          </p>
          {data.aiBrief.sources.length > 0 && (
            <div className="flex flex-wrap gap-1.5 pt-1">
              {data.aiBrief.sources.map((src) => {
                const href = getSafeHref(src.url);
                if (!href) return null;
                return (
                  <a
                    key={href}
                    href={href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-slate-900/90 border border-slate-700 text-[10px] text-cyan-300 hover:text-white hover:border-cyan-500 transition"
                  >
                    <span className="truncate max-w-[160px]">{src.title}</span>
                    <ExternalLink className="w-2.5 h-2.5 shrink-0" />
                  </a>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Latest Google News RSS Headlines */}
      {data && data.headlines.length > 0 && (
        <div className="space-y-1.5">
          <div className="flex items-center gap-1.5 text-[11px] font-bold text-slate-300">
            <Newspaper className="w-3.5 h-3.5 text-cyan-400" />
            <span>
              {language === 'ml' ? 'ഏറ്റവും പുതിയ Google മാർക്കറ്റ് വാർത്തകൾ' : 'Latest Google News Headlines'}
            </span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-1.5">
            {data.headlines.slice(0, 6).map((h, i) => {
              const href = getSafeHref(h.url);
              const badgeCls = h.isHighRisk
                ? 'bg-rose-500/20 text-rose-300'
                : h.sentiment === 'BULLISH'
                  ? 'bg-emerald-500/15 text-emerald-300'
                  : h.sentiment === 'BEARISH'
                    ? 'bg-rose-500/15 text-rose-300'
                    : 'bg-slate-800 text-slate-400';
              return (
                <div
                  key={`${h.title}-${i}`}
                  className="rounded-lg bg-slate-950/60 border border-slate-800/70 px-2.5 py-2 flex items-start justify-between gap-2"
                >
                  <div className="min-w-0">
                    {href ? (
                      <a
                        href={href}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-[11px] text-slate-200 hover:text-cyan-300 line-clamp-2 leading-snug transition"
                      >
                        {h.title}
                      </a>
                    ) : (
                      <p className="text-[11px] text-slate-200 line-clamp-2 leading-snug">
                        {h.title}
                      </p>
                    )}
                    <div className="text-[10px] text-slate-500 mt-0.5 truncate">{h.source}</div>
                  </div>
                  <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold shrink-0 ${badgeCls}`}>
                    {h.isHighRisk ? 'RISK' : h.sentiment}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
