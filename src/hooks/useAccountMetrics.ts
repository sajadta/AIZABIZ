import { useMemo } from 'react';
import type { ExecutionMode, Order, Position } from '../types';
import { calculateTradeCharges } from '../utils/indicators';
import { getIstDateKey, getTodayIstDateString } from '../utils/istTime';

interface UseAccountMetricsParams {
  positions: Position[];
  tradeHistory: Position[];
  orders: Order[];
  mode: ExecutionMode;
  initialCapital?: number;
  paperBalanceResetAt?: number;
}

const getTradeEpochMs = (t: Position): number => {
  if (t.closeTime) {
    const parsed = new Date(t.closeTime).getTime();
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return Number(t.openedAtMs || 0);
};

const computeTradeNetRealized = (t: Position): number => {
  if (t.netRealizedPnL !== undefined && t.netRealizedPnL !== null) {
    return Number(t.netRealizedPnL);
  }
  const isShort = t.type === 'SELL';
  const entryPx = Number(t.buyPrice || 0);
  const exitPx = Number(t.sellPrice ?? t.currentLTP ?? entryPx);
  const qty = Number(t.quantity || 1);
  const gross =
    t.realizedPnL !== undefined && t.realizedPnL !== null
      ? Number(t.realizedPnL)
      : isShort
        ? (entryPx - exitPx) * qty
        : (exitPx - entryPx) * qty;
  const brok =
    t.brokerageCharges !== undefined && t.brokerageCharges !== null
      ? Number(t.brokerageCharges)
      : calculateTradeCharges(
          isShort ? exitPx : entryPx,
          qty,
          t.isOption !== false,
          isShort ? entryPx : exitPx,
          t.instrumentKey || t.symbol,
        ).roundTripCharges;
  return gross - brok;
};

export const useAccountMetrics = ({
  positions,
  tradeHistory,
  orders,
  mode,
  initialCapital = 100000,
  paperBalanceResetAt = 0,
}: UseAccountMetricsParams) => {
  const todayIst = getTodayIstDateString();

  const totalGrossMtm = positions.reduce((acc, p) => acc + Number(p.pnl || 0), 0);

  const openEntryCharges = positions.reduce((acc, p) => {
    const isShort = p.type === 'SELL';
    const chg = calculateTradeCharges(
      isShort ? p.currentLTP : p.buyPrice,
      p.quantity,
      p.isOption !== false,
      isShort ? p.buyPrice : p.currentLTP,
      p.instrumentKey || p.symbol,
    );
    const entryLegChg = isShort ? chg.sellCharges : chg.buyCharges;
    return acc + entryLegChg;
  }, 0);

  const totalNetMtm = Number((totalGrossMtm - openEntryCharges).toFixed(2));

  const getTradeSessionDate = (t: Position) => {
    return (
      getIstDateKey(t.openedAtMs) ||
      getIstDateKey(t.openedAt) ||
      getIstDateKey(t.closeTime) ||
      todayIst
    );
  };

  const modeTradeHistory = useMemo(
    () => tradeHistory.filter((t) => (t.mode || 'PAPER_TRADING') === mode),
    [tradeHistory, mode],
  );

  const modeOrders = useMemo(
    () => orders.filter((o) => (o.mode || 'PAPER_TRADING') === mode),
    [orders, mode],
  );

  const todayClosedTrades = modeTradeHistory.filter((t) => getTradeSessionDate(t) === todayIst);

  const todayRealizedNet = todayClosedTrades.reduce(
    (acc, t) => acc + computeTradeNetRealized(t),
    0,
  );

  const totalRealizedNet = modeTradeHistory.reduce(
    (acc, t) => acc + computeTradeNetRealized(t),
    0,
  );

  const postResetRealizedNet = modeTradeHistory
    .filter((t) => paperBalanceResetAt <= 0 || getTradeEpochMs(t) > paperBalanceResetAt)
    .reduce((acc, t) => acc + computeTradeNetRealized(t), 0);

  const todayProfit = todayRealizedNet + totalNetMtm;
  const totalCumulativeProfit = totalRealizedNet + totalNetMtm;

  const openPositionsInvested = positions.reduce(
    (acc, p) => acc + Number(p.buyPrice || 0) * Math.max(1, Number(p.quantity || 1)),
    0,
  );
  const paperAccountBalance = Math.max(
    0,
    initialCapital + postResetRealizedNet - openPositionsInvested,
  );

  return {
    todayIst,
    totalGrossMtm,
    openEntryCharges,
    totalNetMtm,
    getTradeSessionDate,
    modeTradeHistory,
    modeOrders,
    todayClosedTrades,
    todayRealizedNet,
    totalRealizedNet,
    todayProfit,
    totalCumulativeProfit,
    openPositionsInvested,
    paperAccountBalance,
  };
};
