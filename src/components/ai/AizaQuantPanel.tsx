import React, { useCallback, useEffect, useState } from 'react';
import {
  Brain,
  Crosshair,
  RefreshCw,
  ShieldCheck,
  TrendingUp,
  Layers,
  CheckCircle2,
  Merge,
  Ban,
} from 'lucide-react';
import type { Language } from '../../types';
import { apiFetch } from '../../utils/terminalAuth';

interface BucketStats {
  key: string;
  trades: number;
  wins: number;
  losses: number;
  winRatePct: number;
  netPnL: number;
  avgNetPnL: number;
  profitFactor: number;
  edgeMultiplier: number;
}

interface SelfLearningProfile {
  mode: string;
  calibrationVersion: string;
  learningStage: 'CALIBRATING' | 'ACTIVE' | 'MATURE';
  sampleSize: number;
  wins: number;
  losses: number;
  winRatePct: number;
  totalNetPnL: number;
  avgNetPnL: number;
  profitFactor: number;
  peakCapturePct: number;
  pillarWeights: {
    trendStructure: number;
    momentumVelocity: number;
    institutionalFlow: number;
    trapShield: number;
    macroEdge: number;
  };
  byIndex: BucketStats[];
  bestIndex: string;
  weakestIndex: string;
  bestPremiumBand: string;
  bestSessionWindow: string;
  bestDirection: string;
  insightsMl: string[];
  insightsEn: string[];
}

interface RadarPick {
  rank: number;
  isBestPick: boolean;
  indexSymbol: string;
  optionSymbol: string;
  side: 'CE' | 'PE' | 'NEUTRAL';
  optionPrice: number;
  premiumBand: string;
  lotSize: number;
  quantity: number;
  requiredCash: number;
  capitalUtilizationPct: number;
  expectedNetProfit: number;
  expectedNetRoiPct: number;
  radarScore: number;
  learnedEdgeMultiplier: number;
  reasonEn: string;
  reasonMl: string;
}

interface PulseItem {
  symbol: string;
  score: number;
  direction: string;
  confidence: number;
  regime: string;
  trapRisk: string;
  blockedByTrap: boolean;
  alphaMultiplier: number;
  summaryEn: string;
  summaryMl: string;
}

interface AuditItem {
  name: string;
  category: 'KEEP_CORE' | 'MERGE_DEDUP' | 'PRUNE_NOISE';
  pillar: string;
  reasonEn: string;
  reasonMl: string;
}

interface AizaQuantSnapshot {
  selfLearning: SelfLearningProfile;
  radar: {
    availableCapital: number;
    optimalPremiumRange: string;
    bestPick: RadarPick | null;
    rankedOpportunities: RadarPick[];
    historicalBestIndex: string;
    historicalBestPremiumBand: string;
  };
  latestPulses: PulseItem[];
  indicatorAudit: AuditItem[];
  updatedAt: string;
}

function fmtBand(band: string): string {
  switch (band) {
    case 'LOW_LT_60':
      return '₹10–₹59';
    case 'SWEET_60_160':
      return '₹60–₹160';
    case 'MID_160_300':
      return '₹161–₹300';
    case 'HIGH_GT_300':
      return '₹300+';
    default:
      return band;
  }
}

function fmtWindow(win: string): string {
  switch (win) {
    case 'OPEN_915_1015':
      return '09:15–10:15 IST';
    case 'MID_1015_1300':
      return '10:15–13:00 IST';
    case 'LATE_1300_1515':
      return '13:00–15:15 IST';
    default:
      return win;
  }
}

export const AizaQuantPanel: React.FC<{ language: Language }> = ({ language }) => {
  const [data, setData] = useState<AizaQuantSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadSnapshot = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await apiFetch('/api/bot/aiza-quant');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as AizaQuantSnapshot;
      setData(json);
    } catch {
      setErrorMsg(
        language === 'ml'
          ? 'AIZA-QUANT ഡാറ്റ ലോഡ് ചെയ്യാൻ കഴിഞ്ഞില്ല.'
          : 'Unable to load AIZA-QUANT data.',
      );
    } finally {
      setLoading(false);
    }
  }, [language]);

  useEffect(() => {
    void loadSnapshot();
    const id = setInterval(() => {
      void loadSnapshot();
    }, 30_000);
    return () => clearInterval(id);
  }, [loadSnapshot]);

  const ml = language === 'ml';
  const sl = data?.selfLearning;
  const radar = data?.radar;

  const weightEntries = sl
    ? [
        { label: ml ? 'ട്രെൻഡ് സ്ട്രക്ചർ' : 'Trend Structure', val: sl.pillarWeights.trendStructure },
        { label: ml ? 'വേഗതാ മൊമന്റം' : 'Momentum Velocity', val: sl.pillarWeights.momentumVelocity },
        { label: ml ? 'ഇൻസ്റ്റിറ്റ്യൂഷണൽ ഫ്ലോ' : 'Institutional Flow', val: sl.pillarWeights.institutionalFlow },
        { label: ml ? 'ട്രാപ്പ് / കോൺഫ്ലിക്റ്റ് ഷീൽഡ്' : 'Trap & Conflict Shield', val: sl.pillarWeights.trapShield },
        { label: ml ? 'മാക്രോ & ലേണിംഗ് എഡ്ജ്' : 'Macro & Learned Edge', val: sl.pillarWeights.macroEdge },
      ]
    : [];

  return (
    <div className="lg:col-span-2 rounded-2xl bg-[#0a101d] border border-cyan-500/30 p-4 space-y-4 shadow-xl">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-cyan-500/20 to-indigo-500/25 border border-cyan-400/40 flex items-center justify-center text-cyan-300 shrink-0">
            <Brain className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-black text-white tracking-tight">
                AIZA-QUANT PULSE &amp; STRIKE RADAR
              </h3>
              {sl && (
                <span
                  className={`px-2 py-0.5 rounded-lg text-[10px] font-bold border ${
                    sl.learningStage === 'MATURE'
                      ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                      : sl.learningStage === 'ACTIVE'
                        ? 'bg-cyan-500/15 border-cyan-500/40 text-cyan-300'
                        : 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                  }`}
                >
                  {sl.calibrationVersion} • {sl.learningStage}
                </span>
              )}
            </div>
            <p className="text-[11px] text-slate-400 truncate">
              {ml
                ? '5 സ്വതന്ത്ര AI തൂണുകൾ + പേപ്പർ ട്രേഡുകളിൽ നിന്ന് സ്വയം പഠിക്കൽ + മികച്ച സ്ട്രൈക്ക് & പ്രീമിയം ഫിൽറ്റർ'
                : '5 Orthogonal AI Pillars + Self-Learning Calibration + Capital-Optimal Strike Finder'}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void loadSnapshot()}
          disabled={loading}
          className="px-2.5 py-1.5 rounded-xl border border-slate-700 bg-slate-900 hover:bg-slate-800 text-slate-200 text-xs font-semibold flex items-center gap-1 transition"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>{ml ? 'പുതുക്കുക' : 'Refresh'}</span>
        </button>
      </div>

      {errorMsg && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-950/30 px-3 py-2 text-xs text-rose-200">
          {errorMsg}
        </div>
      )}

      {data && sl && radar && (
        <>
          {/* Row 1: Self-Learning Paper Mode Summary + Best Strike Radar */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            {/* Self-Learning Performance */}
            <div className="rounded-xl bg-slate-950/75 border border-slate-800/80 p-3 space-y-2.5">
              <div className="flex items-center justify-between gap-2 text-xs font-bold text-cyan-300">
                <span className="flex items-center gap-1.5">
                  <TrendingUp className="w-3.5 h-3.5" />
                  {ml ? 'സ്വയം പഠിക്കൽ & പേപ്പർ മോഡ് ഫലം' : 'Auto-Upgrade & Paper Learning'}
                </span>
                <span className="text-[10px] text-slate-400 font-mono">
                  {sl.sampleSize} {ml ? 'ട്രേഡുകൾ' : 'trades'}
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
                <div className="rounded-lg bg-slate-900/80 border border-slate-800 p-2">
                  <div className="text-[10px] text-slate-400">{ml ? 'വിജയനിരക്ക്' : 'Win Rate'}</div>
                  <div className="text-sm font-mono font-black text-white">{sl.winRatePct}%</div>
                </div>
                <div className="rounded-lg bg-slate-900/80 border border-slate-800 p-2">
                  <div className="text-[10px] text-slate-400">Profit Factor</div>
                  <div className="text-sm font-mono font-black text-cyan-300">{sl.profitFactor}</div>
                </div>
                <div className="rounded-lg bg-slate-900/80 border border-slate-800 p-2">
                  <div className="text-[10px] text-slate-400">{ml ? 'മൊത്തം ലാഭം' : 'Net PnL'}</div>
                  <div
                    className={`text-sm font-mono font-black ${
                      sl.totalNetPnL >= 0 ? 'text-emerald-400' : 'text-rose-400'
                    }`}
                  >
                    {sl.totalNetPnL >= 0 ? `+₹${sl.totalNetPnL.toFixed(0)}` : `-₹${Math.abs(sl.totalNetPnL).toFixed(0)}`}
                  </div>
                </div>
                <div className="rounded-lg bg-slate-900/80 border border-slate-800 p-2">
                  <div className="text-[10px] text-slate-400">{ml ? 'പീക്ക് ക്യാപ്ചർ' : 'Peak Cap.'}</div>
                  <div className="text-sm font-mono font-black text-indigo-300">{sl.peakCapturePct}%</div>
                </div>
              </div>

              <div className="flex flex-wrap gap-1.5 text-[10px]">
                <span className="px-2 py-0.5 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 font-bold">
                  {ml ? 'മികച്ചത്' : 'Best'}: {sl.bestIndex}
                </span>
                {sl.weakestIndex && sl.weakestIndex !== 'NONE' && (
                  <span className="px-2 py-0.5 rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-300 font-bold">
                    {ml ? 'നിയന്ത്രിക്കുന്നത്' : 'Dampened'}: {sl.weakestIndex}
                  </span>
                )}
                <span className="px-2 py-0.5 rounded-lg bg-cyan-500/10 border border-cyan-500/30 text-cyan-200 font-bold">
                  {ml ? 'പ്രീമിയം' : 'Band'}: {fmtBand(sl.bestPremiumBand)}
                </span>
                <span className="px-2 py-0.5 rounded-lg bg-indigo-500/10 border border-indigo-500/30 text-indigo-200 font-bold">
                  {fmtWindow(sl.bestSessionWindow)}
                </span>
              </div>

              <ul className="space-y-1 text-[11px] text-slate-300">
                {(ml ? sl.insightsMl : sl.insightsEn).slice(0, 3).map((line, i) => (
                  <li key={i} className="leading-snug">
                    • {line}
                  </li>
                ))}
              </ul>
            </div>

            {/* Best Strike & Optimal Premium Radar */}
            <div className="rounded-xl bg-slate-950/75 border border-slate-800/80 p-3 space-y-2.5">
              <div className="flex items-center justify-between gap-2 text-xs font-bold text-emerald-300">
                <span className="flex items-center gap-1.5">
                  <Crosshair className="w-3.5 h-3.5" />
                  {ml ? 'മികച്ച ഇൻഡക്സ് & പ്രീമിയം റഡാർ' : 'Best Index & Premium Radar'}
                </span>
                <span className="text-[10px] font-mono text-slate-300">
                  ₹{radar.availableCapital.toLocaleString('en-IN')}
                </span>
              </div>

              <div className="rounded-lg bg-slate-900/80 border border-emerald-500/25 p-2.5 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-[10px] text-slate-400">
                    {ml ? 'ഈ തുകയ്ക്ക് അനുയോജ്യമായ പ്രീമിയം' : 'Optimal Premium for Capital'}
                  </div>
                  <div className="text-sm font-mono font-black text-emerald-300">
                    {radar.optimalPremiumRange}
                  </div>
                </div>
                <div className="text-right">
                  <div className="text-[10px] text-slate-400">
                    {ml ? 'ചരിത്രത്തിൽ മികച്ച ഇൻഡക്സ്' : 'Learned Top Index'}
                  </div>
                  <div className="text-xs font-bold text-white">
                    {radar.historicalBestIndex} ({radar.historicalBestPremiumBand})
                  </div>
                </div>
              </div>

              {radar.bestPick ? (
                <div className="rounded-lg bg-emerald-950/25 border border-emerald-500/40 p-2.5 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-black text-emerald-200">
                      #{radar.bestPick.rank} {radar.bestPick.optionSymbol} @ ₹{radar.bestPick.optionPrice}
                    </span>
                    <span className="px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 text-[10px] font-mono font-bold">
                      {radar.bestPick.radarScore}/100
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-200">
                    {ml ? radar.bestPick.reasonMl : radar.bestPick.reasonEn}
                  </p>
                  <div className="text-[10px] text-slate-400 font-mono">
                    {ml ? 'ആവശ്യം' : 'Cash'}: ₹{radar.bestPick.requiredCash.toLocaleString('en-IN')} •{' '}
                    {ml ? 'പ്രതീക്ഷിക്കുന്ന ലാഭം' : 'Est. Net'}: +₹{radar.bestPick.expectedNetProfit.toFixed(0)}
                  </div>
                </div>
              ) : (
                <div className="rounded-lg bg-slate-900/60 border border-slate-800 p-2.5 text-[11px] text-slate-300 leading-snug">
                  {ml
                    ? `മാർക്കറ്റ് തുറക്കുമ്പോൾ ${radar.optimalPremiumRange} റേഞ്ചിലുള്ള ഏറ്റവും ലാഭകരമായ ഇൻഡക്സ് ഓപ്ഷൻ റഡാർ തനിയെ തിരഞ്ഞെടുക്കും (നിലവിൽ ${radar.historicalBestIndex} മുൻഗണന).`
                    : `When the market is live, the radar auto-picks the highest net-ROI index option in ${radar.optimalPremiumRange} (currently favoring ${radar.historicalBestIndex}).`}
                </div>
              )}

              {/* Dynamic Pillar Weights */}
              <div className="space-y-1 pt-1">
                <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  {ml ? 'AI സ്വയം ക്രമീകരിച്ച ഭാരങ്ങൾ (5 തൂണുകൾ)' : 'Auto-Tuned 5-Pillar Weights'}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-3 gap-y-1">
                  {weightEntries.map((w) => (
                    <div key={w.label} className="space-y-0.5">
                      <div className="flex justify-between text-[10px] text-slate-300">
                        <span className="truncate">{w.label}</span>
                        <span className="font-mono text-cyan-300">{Math.round(w.val * 100)}%</span>
                      </div>
                      <div className="h-1.5 rounded-full bg-slate-800 overflow-hidden">
                        <div
                          className="h-full bg-gradient-to-r from-cyan-500 to-indigo-500"
                          style={{ width: `${Math.min(100, Math.round(w.val * 260))}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* Row 2: Live Per-Index Pulse Strip (when market scan ran) */}
          {data.latestPulses.length > 0 && (
            <div className="space-y-1.5">
              <div className="flex items-center gap-1.5 text-[11px] font-bold text-slate-300">
                <ShieldCheck className="w-3.5 h-3.5 text-cyan-400" />
                <span>
                  {ml ? 'തത്സമയ ഇൻഡക്സ് PULSE സ്കോർ' : 'Live Per-Index AIZA-QUANT PULSE'}
                </span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
                {data.latestPulses.map((p) => (
                  <div
                    key={p.symbol}
                    className={`rounded-lg border px-2.5 py-2 text-[10px] ${
                      p.blockedByTrap
                        ? 'bg-rose-950/25 border-rose-500/40'
                        : p.score >= 18
                          ? 'bg-emerald-950/20 border-emerald-500/35'
                          : p.score <= -18
                            ? 'bg-rose-950/20 border-rose-500/30'
                            : 'bg-slate-950/60 border-slate-800'
                    }`}
                  >
                    <div className="font-bold text-white truncate">{p.symbol}</div>
                    <div className="font-mono font-black text-xs mt-0.5 text-cyan-300">
                      {p.score >= 0 ? `+${p.score}` : p.score} • {p.direction.replace('_', ' ')}
                    </div>
                    <div className="text-slate-400 mt-0.5">
                      {p.trapRisk} • {p.alphaMultiplier}x
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Row 3: Indicator Clarity Audit */}
          <div className="space-y-1.5">
            <div className="flex items-center gap-1.5 text-[11px] font-bold text-slate-300">
              <Layers className="w-3.5 h-3.5 text-indigo-400" />
              <span>
                {ml
                  ? 'ഇൻഡിക്കേറ്റർ വ്യക്തതാ ഓഡിറ്റ്: കൺഫ്യൂഷൻ ഒഴിവാക്കിയത് എങ്ങനെ'
                  : 'Indicator Clarity Audit: Keep vs Merge vs Prune'}
              </span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-1.5">
              {data.indicatorAudit.map((item) => {
                const isKeep = item.category === 'KEEP_CORE';
                const isMerge = item.category === 'MERGE_DEDUP';
                return (
                  <div
                    key={item.name}
                    className="rounded-lg bg-slate-950/60 border border-slate-800/80 px-2.5 py-2 flex items-start gap-2"
                  >
                    {isKeep ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                    ) : isMerge ? (
                      <Merge className="w-3.5 h-3.5 text-cyan-400 shrink-0 mt-0.5" />
                    ) : (
                      <Ban className="w-3.5 h-3.5 text-rose-400 shrink-0 mt-0.5" />
                    )}
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[11px] font-bold text-slate-100">{item.name}</span>
                        <span className="text-[9px] font-mono px-1.5 py-0.2 rounded bg-slate-800 text-slate-300">
                          {item.pillar}
                        </span>
                      </div>
                      <p className="text-[10px] text-slate-400 leading-snug mt-0.5">
                        {ml ? item.reasonMl : item.reasonEn}
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </>
      )}
    </div>
  );
};
