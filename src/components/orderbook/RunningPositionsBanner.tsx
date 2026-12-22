import React from 'react';
import { Activity, BarChart2, Clock } from 'lucide-react';
import type { Language, Position } from '../../types';
import { formatIstTime } from '../../utils/istTime';
import type { ViewChartFn } from './types';

interface RunningPositionsBannerProps {
  positions: Position[];
  language: Language;
  onViewChart?: ViewChartFn;
}

export const RunningPositionsBanner: React.FC<RunningPositionsBannerProps> = ({
  positions,
  language,
  onViewChart,
}) => {
  if (!positions || positions.length === 0) return null;

  return (
    <div className="p-3.5 rounded-2xl bg-gradient-to-br from-emerald-950/35 via-slate-900/95 to-cyan-950/25 border border-emerald-500/35 space-y-2.5 shadow-lg">
      <div className="flex items-start justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2">
          <span className="p-1.5 rounded-lg bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 shrink-0">
            <Activity className="w-4 h-4 animate-pulse" />
          </span>
          <div>
            <div className="text-xs sm:text-sm font-black text-emerald-200 flex items-center gap-2 flex-wrap">
              <span>
                {language === 'ml'
                  ? `ഇപ്പോൾ നടക്കുന്ന ഓപ്പൺ ട്രേഡുകൾ (${positions.length})`
                  : `Active Running Trades Now (${positions.length})`}
              </span>
              <span className="text-[10px] font-black uppercase px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/40">
                {language === 'ml' ? 'ഓപ്പൺ പൊസിഷൻ' : 'LIVE OPEN'}
              </span>
            </div>
            <p className="text-[11px] text-slate-300 mt-0.5">
              {language === 'ml'
                ? 'ഈ ട്രേഡ് ഇപ്പോൾ തുറന്നിരിക്കുകയാണ്. ഇത് വിറ്റു ക്ലോസ് ആകുമ്പോഴാണ് താഴെ പൂർത്തിയായ ട്രേഡ് ഹിസ്റ്ററിയിൽ വരുന്നത്.'
                : 'These trades are currently open and running. They move into Completed Trade History below as soon as exited.'}
            </p>
          </div>
        </div>
      </div>

      <div className="space-y-2">
        {positions.map((pos) => {
          const isShort = pos.type === 'SELL';
          const buyPx = Number(pos.buyPrice || 0);
          const curPx = Number(pos.currentLTP || buyPx);
          const qty = Math.max(1, Number(pos.quantity || 1));
          const gross =
            pos.pnl !== undefined
              ? Number(pos.pnl)
              : isShort
                ? (buyPx - curPx) * qty
                : (curPx - buyPx) * qty;
          const entryTimeLabel = pos.openedAtMs
            ? formatIstTime(pos.openedAtMs)
            : pos.openedAt || '—';
          const slPx = Number(pos.liveTrajectoryRadar?.dynamicStopLossPrice || pos.stopLoss || 0);
          const tgtPx = Number(pos.liveTrajectoryRadar?.dynamicTargetPrice || pos.target || 0);

          return (
            <div
              key={`running_${pos.id}`}
              className="p-2.5 sm:p-3 rounded-xl bg-black/45 border border-slate-800/90 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs"
            >
              <div className="flex items-center gap-2.5 flex-wrap min-w-0">
                <span
                  className={`px-2 py-0.5 rounded text-[10px] font-black uppercase border ${
                    isShort
                      ? 'bg-rose-500/15 text-rose-300 border-rose-500/35'
                      : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                  }`}
                >
                  {isShort ? 'SELL' : 'BUY'}
                </span>
                <span className="font-black text-white truncate">{pos.symbol}</span>
                <span className="text-[10px] font-mono text-cyan-300 bg-slate-900 px-2 py-0.5 rounded border border-slate-800">
                  Qty: {qty}
                </span>
                <span className="text-[10px] text-slate-400 font-mono flex items-center gap-1">
                  <Clock className="w-3 h-3 text-cyan-400" />
                  {entryTimeLabel}
                </span>
              </div>

              <div className="flex items-center justify-between sm:justify-end gap-3 flex-wrap font-mono">
                <div className="flex items-center gap-2 text-[11px]">
                  <span className="text-slate-400">
                    {isShort ? 'Sell' : 'Buy'}:{' '}
                    <strong className="text-slate-200">₹{buyPx.toFixed(2)}</strong>
                  </span>
                  <span className="text-slate-600">→</span>
                  <span className="text-slate-400">
                    LTP: <strong className="text-white">₹{curPx.toFixed(2)}</strong>
                  </span>
                  {slPx > 0 && <span className="text-cyan-300 text-[10px]">SL ₹{slPx.toFixed(1)}</span>}
                  {tgtPx > 0 && (
                    <span className="text-amber-300 text-[10px]">Tgt ₹{tgtPx.toFixed(1)}</span>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <span
                    className={`text-xs font-black px-2 py-0.5 rounded-lg border ${
                      gross >= 0
                        ? 'bg-emerald-950/60 text-emerald-300 border-emerald-500/40'
                        : 'bg-rose-950/60 text-rose-300 border-rose-500/40'
                    }`}
                  >
                    {gross >= 0 ? '+' : ''}₹{gross.toFixed(2)}
                  </span>
                  {onViewChart && (
                    <button
                      type="button"
                      onClick={() =>
                        onViewChart(pos.symbol, pos.instrumentKey, {
                          symbol: pos.symbol,
                          buyPrice: buyPx,
                          currentLTP: curPx,
                          target: pos.target,
                          stopLoss: pos.stopLoss,
                          pnl: gross,
                          isOption: Boolean(
                            pos.isOption ||
                              /\b(CE|PE)\b/i.test(pos.symbol || '') ||
                              String(pos.instrumentKey || '').includes('FO'),
                          ),
                        })
                      }
                      className="px-2.5 py-1 rounded-lg bg-indigo-600/25 hover:bg-indigo-600/45 text-cyan-300 hover:text-white text-[11px] font-bold border border-indigo-500/35 transition flex items-center gap-1 active:scale-95"
                    >
                      <BarChart2 className="w-3 h-3" />
                      <span>{language === 'ml' ? 'ചാർട്ട്' : 'Chart'}</span>
                    </button>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
