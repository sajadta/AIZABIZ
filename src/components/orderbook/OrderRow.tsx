import React from 'react';
import { BarChart2, Calendar, CheckCircle2, Clock, XCircle } from 'lucide-react';
import { formatTradeDateTime } from './tradeUtils';
import { calculateTradeCharges } from '../../utils/indicators';
import type { Order, Position, Language } from '../../types';
import type { ViewChartFn } from './types';

export interface OrderRowProps {
  ord: Order;
  positions: Position[];
  tradeHistory: Position[];
  language: Language;
  newlyAddedIds: Set<string>;
  onViewChart?: ViewChartFn;
}

export const OrderRow: React.FC<OrderRowProps> = ({
  ord,
  positions,
  tradeHistory,
  language,
  newlyAddedIds,
  onViewChart,
}) => {
  const isNew = newlyAddedIds.has(ord.id);
  const isBuy = ord.transactionType === 'BUY';
  const isCancelled = ord.status === 'CANCELLED';
  const isRejected = ord.status === 'REJECTED';
  const isPending = ord.status === 'PENDING';
  const isCancelledOrRejected = isCancelled || isRejected;
  const execPx = Number(ord.executedPrice || ord.price || 0);
  const qty = Math.max(1, Number(ord.quantity || 1));
  const isOpt =
    /\b(CE|PE)\b/i.test(ord.symbol || '') || String(ord.instrumentKey || '').includes('FO');
  const matchingClosedTrade = isCancelledOrRejected
    ? undefined
    : tradeHistory.find((t) => {
        if (ord.positionId && t.id === ord.positionId) return true;
        if (t.symbol !== ord.symbol) return false;
        const isShortHistory = t.type === 'SELL';
        if (isShortHistory) {
          if (!isBuy && Math.abs(Number(t.buyPrice || 0) - execPx) < 0.05) return true;
          if (isBuy && Math.abs(Number(t.sellPrice || 0) - execPx) < 0.05) return true;
        } else {
          if (isBuy && Math.abs(Number(t.buyPrice || 0) - execPx) < 0.05) return true;
          if (!isBuy && Math.abs(Number(t.sellPrice || 0) - execPx) < 0.05) return true;
        }
        return false;
      });
  const matchingOpenPos =
    isCancelledOrRejected || matchingClosedTrade
      ? undefined
      : positions.find((p) => {
          if (ord.positionId && p.id === ord.positionId) return true;
          if (p.symbol !== ord.symbol) return false;
          return isBuy && Math.abs(Number(p.buyPrice || 0) - execPx) < 0.05;
        }) ||
        (!matchingClosedTrade && isBuy ? positions.find((p) => p.symbol === ord.symbol) : undefined);
  const entryPx = Number(
    ord.buyPrice || matchingOpenPos?.buyPrice || matchingClosedTrade?.buyPrice || execPx,
  );
  const currentOrExitPx = matchingOpenPos
    ? Number(matchingOpenPos.currentLTP || execPx)
    : Number(
        ord.sellPrice ||
          matchingClosedTrade?.sellPrice ||
          matchingClosedTrade?.currentLTP ||
          execPx,
      );
  const ordCharges = calculateTradeCharges(
    entryPx,
    qty,
    isOpt,
    currentOrExitPx,
    ord.instrumentKey || ord.symbol,
  );
  const legCharge = isBuy ? ordCharges.buyCharges : ordCharges.sellCharges;
  const roundTripTax = Number(
    ord.brokerageCharges || matchingClosedTrade?.brokerageCharges || ordCharges.roundTripCharges,
  );
  const isShortTrade = matchingClosedTrade?.type === 'SELL';
  const isExitLeg = isShortTrade ? isBuy : !isBuy;
  const grossPnl = matchingOpenPos
    ? Number(matchingOpenPos.pnl ?? (currentOrExitPx - entryPx) * qty)
    : ord.realizedPnL !== undefined
      ? Number(ord.realizedPnL)
      : matchingClosedTrade?.realizedPnL !== undefined
        ? Number(matchingClosedTrade.realizedPnL)
        : isShortTrade
          ? Number(((entryPx - currentOrExitPx) * qty).toFixed(2))
          : Number(((currentOrExitPx - entryPx) * qty).toFixed(2));
  const netPnlAfterTax =
    !matchingOpenPos && ord.netRealizedPnL !== undefined
      ? Number(ord.netRealizedPnL)
      : !matchingOpenPos && matchingClosedTrade?.netRealizedPnL !== undefined
        ? Number(matchingClosedTrade.netRealizedPnL)
        : Number((grossPnl - roundTripTax).toFixed(2));
  const hasClosedOutcome =
    !isCancelledOrRejected &&
    !matchingOpenPos &&
    (Boolean(matchingClosedTrade) || ord.netRealizedPnL !== undefined);
  const orderFormattedDate = formatTradeDateTime(ord.time || ord.timestamp, language);
  const statusLabel = isCancelled
    ? language === 'ml'
      ? 'റദ്ദാക്കി (CANCELLED)'
      : 'CANCELLED'
    : isRejected
      ? language === 'ml'
        ? 'നിരസിച്ചു (REJECTED)'
        : 'REJECTED'
      : isPending
        ? language === 'ml'
          ? 'പെൻഡിംഗ്'
          : 'PENDING'
        : ord.status;

  return (
    <div
      key={ord.id}
      className={`p-4 rounded-2xl border transition-all duration-500 backdrop-blur-md shadow-[0_4px_20px_rgb(0,0,0,0.3)] relative overflow-hidden ${
        isCancelledOrRejected
          ? 'bg-gradient-to-br from-slate-900/75 to-[#080c16]/95 border-rose-900/40 opacity-90'
          : isNew
            ? isBuy
              ? 'animate-trade-glow-buy'
              : 'animate-trade-glow-sell'
            : 'bg-gradient-to-br from-[#0c1222]/80 to-[#080c16]/95 border-slate-800/80 hover:bg-[#0c1222]/90 hover:border-slate-700/60 animate-row-enter'
      }`}
    >
      <div
        className={`absolute inset-0 bg-gradient-to-tr ${isBuy ? 'from-emerald-500/5' : 'from-rose-500/5'} to-transparent pointer-events-none opacity-40`}
      />
      <div className="flex items-center justify-between gap-2.5">
        <div className="flex items-center gap-3 min-w-0">
          <span
            className={`px-2 py-1 rounded-lg text-[10px] font-black w-14 text-center shrink-0 tracking-wider ${
              isBuy
                ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                : 'bg-rose-500/20 text-rose-300 border border-rose-500/30'
            }`}
          >
            {isBuy
              ? language === 'ml'
                ? 'വാങ്ങൽ'
                : 'BUY'
              : language === 'ml'
                ? 'വിൽക്കൽ'
                : 'SELL'}
          </span>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="font-extrabold text-white font-sans text-sm tracking-tight truncate">
                {ord.symbol}
              </span>
              {isNew && !isCancelledOrRejected && (
                <span className="inline-flex items-center gap-1 text-[8px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded bg-cyan-500/20 text-cyan-300 border border-cyan-500/40 animate-pulse">
                  <span className="w-1 h-1 rounded-full bg-cyan-400"></span>
                  {language === 'ml' ? 'പുതിയ ട്രേഡ്' : 'EXECUTED'}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2 mt-0.5 flex-wrap text-[11px]">
              <span className="text-cyan-300 font-sans text-[10px] font-semibold flex items-center gap-1">
                <Calendar className="w-3 h-3 text-cyan-400" />
                {orderFormattedDate.fullStr || ord.timestamp}
              </span>
              <span className="w-1 h-1 rounded-full bg-slate-700" />
              <span className="text-slate-300 text-[10px] font-mono">
                Qty: <strong className="text-white">{qty}</strong>
              </span>
              {ord.productType && (
                <>
                  <span className="w-1 h-1 rounded-full bg-slate-700" />
                  <span className="text-slate-400 text-[10px] font-sans">{ord.productType}</span>
                </>
              )}
            </div>
          </div>
        </div>
        <div className="text-right flex flex-col items-end gap-1 shrink-0">
          <div className="text-white font-black text-sm sm:text-base font-mono">
            ₹{execPx.toFixed(2)}
          </div>
          <div className="flex items-center justify-end gap-1.5 flex-wrap">
            {onViewChart && (
              <button
                type="button"
                onClick={() =>
                  onViewChart(ord.symbol, ord.instrumentKey, {
                    symbol: ord.symbol,
                    buyPrice: entryPx,
                    currentLTP: currentOrExitPx,
                    pnl: grossPnl,
                    isOption: isOpt,
                  })
                }
                className="px-2 py-0.5 rounded-lg bg-indigo-600/20 hover:bg-indigo-600/40 text-cyan-300 hover:text-white text-[10px] font-bold border border-indigo-500/30 transition flex items-center gap-1 active:scale-95"
                title={
                  language === 'ml'
                    ? 'ഈ ഓർഡറിന്റെ ലൈവ് ചാർട്ട് കാണുക'
                    : 'View Live Candlestick Chart'
                }
              >
                <BarChart2 className="w-3 h-3 text-cyan-300" />
                <span>{language === 'ml' ? 'ചാർട്ട്' : 'Chart'}</span>
              </button>
            )}
            <div
              className={`flex items-center justify-end gap-1 text-[10px] font-bold uppercase tracking-wider ${
                isCancelledOrRejected
                  ? 'text-rose-400'
                  : isPending
                    ? 'text-amber-400'
                    : 'text-emerald-400'
              }`}
            >
              {isCancelledOrRejected ? (
                <XCircle className="w-3.5 h-3.5" />
              ) : isPending ? (
                <Clock className="w-3.5 h-3.5" />
              ) : (
                <CheckCircle2 className="w-3.5 h-3.5" />
              )}
              <span>{statusLabel}</span>
            </div>
          </div>
        </div>
      </div>
      {/* Seamless execution breakdown row with light line separation */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-2 border-t border-slate-800/50 text-[11px] font-mono text-slate-400">
        <div className="flex items-center gap-3 sm:gap-4 flex-wrap">
          <span>
            {language === 'ml' ? 'മൂല്യം:' : 'Val:'}{' '}
            <strong className="text-slate-200">
              ₹{(execPx * qty).toLocaleString('en-IN', { maximumFractionDigits: 2 })}
            </strong>
          </span>
          <span>
            {language === 'ml' ? 'ചാർജ്ജുകൾ:' : 'Chg:'}{' '}
            <strong className={isCancelledOrRejected ? 'text-slate-500' : 'text-amber-300'}>
              ₹
              {isCancelledOrRejected
                ? '0.00'
                : (isExitLeg && matchingClosedTrade ? roundTripTax : legCharge).toFixed(2)}
            </strong>
          </span>
        </div>
        <div>
          {isCancelledOrRejected ? (
            <span className="text-rose-300/90 font-sans text-[11px] font-semibold">
              {isCancelled
                ? language === 'ml'
                  ? 'ഓർഡർ റദ്ദാക്കി — ലാഭ/നഷ്ട കണക്കിൽ ഇല്ല'
                  : 'Order Cancelled (No P&L)'
                : language === 'ml'
                  ? 'ഓർഡർ നിരസിച്ചു — ലാഭ/നഷ്ട കണക്കിൽ ഇല്ല'
                  : 'Order Rejected (No P&L)'}
            </span>
          ) : matchingOpenPos ? (
            <span className="text-emerald-400 font-bold flex items-center gap-1 text-[11px]">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse"></span>
              {language === 'ml' ? 'ഹോൾഡ് ചെയ്യുന്നു' : 'Holding Active'}
            </span>
          ) : hasClosedOutcome ? (
            <span className="text-[11px] flex items-center gap-1.5">
              <span
                className={`font-sans font-bold ${
                  netPnlAfterTax > 0
                    ? 'text-emerald-300'
                    : netPnlAfterTax < 0
                      ? 'text-rose-300'
                      : 'text-slate-300'
                }`}
              >
                {netPnlAfterTax > 0
                  ? language === 'ml'
                    ? 'ലാഭം (Net):'
                    : 'Profit (Net):'
                  : netPnlAfterTax < 0
                    ? language === 'ml'
                      ? 'നഷ്ടം (Net):'
                      : 'Loss (Net):'
                    : language === 'ml'
                      ? 'ബ്രേക്ക്-ഈവൻ (Net):'
                      : 'Breakeven (Net):'}
              </span>
              <strong
                className={`font-black ${netPnlAfterTax >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}
              >
                {netPnlAfterTax >= 0 ? '+' : '-'}₹{Math.abs(netPnlAfterTax).toFixed(2)}
              </strong>
            </span>
          ) : isPending ? (
            <span className="text-amber-300 font-sans text-[11px]">
              {language === 'ml' ? 'എക്സിക്യൂഷൻ കാത്തിരിക്കുന്നു' : 'Pending Execution'}
            </span>
          ) : (
            <span className="text-slate-400 font-sans text-[11px]">
              {language === 'ml' ? 'പൂർത്തിയായി (എക്സിറ്റ് കാത്തിരിക്കുന്നു)' : 'Executed (Awaiting Exit Match)'}
            </span>
          )}
        </div>
      </div>
    </div>
  );
};
