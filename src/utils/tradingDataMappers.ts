import type { Holding, Order, Position } from '../types';
import type { RawHoldingRow, RawModeRow, RawOrderRow, RawPositionRow } from '../types/raw';
import { formatIstTime, toEpochMs } from './istTime';

const num = (v: unknown, fallback = 0): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};

const str = (v: unknown, fallback = ''): string =>
  v === undefined || v === null ? fallback : String(v);

/** Normalizes a raw /api/market/holdings row into the UI Holding shape. */
export const mapHoldingRow = (h: RawHoldingRow): Holding => {
  const quantity = num(h.quantity);
  const buyPrice = num(h.buyPrice ?? h.avgPrice);
  const currentLTP = num(h.currentLTP);
  return {
    symbol: str(h.symbol),
    companyName: str(h.companyName) || str(h.symbol),
    instrumentKey: h.instrumentKey,
    isin: h.isin,
    quantity,
    avgPrice: buyPrice,
    buyPrice,
    currentLTP,
    closePrice: h.closePrice,
    isBuyPriceLocked: h.isBuyPriceLocked,
    isUpstoxZeroPrice: h.isUpstoxZeroPrice,
    investedValue: num(h.investedValue) || quantity * buyPrice,
    currentValue: num(h.currentValue) || quantity * currentLTP,
    pnl: num(h.pnl) || (currentLTP - buyPrice) * quantity,
    pnlPercent:
      num(h.pnlPercent) || (buyPrice > 0 ? ((currentLTP - buyPrice) / buyPrice) * 100 : 0),
    fiftyPercentTarget: h.fiftyPercentTarget as Holding['fiftyPercentTarget'],
    algoForecast: h.algoForecast as Holding['algoForecast'],
  };
};

/** Normalizes a paper-trading position row, recomputing derived PnL fields. */
export const mapPaperPosition = (p: RawPositionRow): Position => {
  const buyPrice = num(p.buyPrice);
  const currentLTP = num(p.currentLTP);
  const isShort = str(p.type) === 'SELL';
  return {
    ...(p as unknown as Position),
    mode: 'PAPER_TRADING',
    productType: (p.productType as Position['productType']) || 'INTRADAY',
    pnl: Number(num(p.pnl).toFixed(2)),
    pnlPercent:
      buyPrice > 0
        ? Number(
            (isShort
              ? ((buyPrice - currentLTP) / buyPrice) * 100
              : ((currentLTP - buyPrice) / buyPrice) * 100
            ).toFixed(2),
          )
        : 0,
    openedAt: str(p.openedAt) || formatIstTime(),
  };
};

/** Normalizes a paper-trading order row into the UI Order shape. */
export const mapPaperOrder = (o: RawOrderRow): Order => ({
  id: str(o.id || o.orderId),
  orderId: str(o.orderId || o.id),
  positionId: o.positionId,
  symbol: str(o.symbol),
  instrumentKey: str(o.instrumentKey) || `NSE_FO|${str(o.symbol)}`,
  transactionType: (o.transactionType || o.type || 'BUY') as Order['transactionType'],
  orderType: (o.orderType || 'MARKET') as Order['orderType'],
  productType: (o.productType || 'INTRADAY') as Order['productType'],
  quantity: num(o.quantity),
  price: num(o.price),
  executedPrice: o.executedPrice ?? o.price,
  buyPrice: o.buyPrice,
  sellPrice: o.sellPrice,
  realizedPnL: o.realizedPnL,
  brokerageCharges: o.brokerageCharges,
  netRealizedPnL: o.netRealizedPnL,
  status: (o.status || 'COMPLETE') as Order['status'],
  timestamp: str(o.timestamp) || formatIstTime(o.time ? str(o.time) : Date.now()),
  mode: 'PAPER_TRADING',
});

const tradeCloseMs = (t: RawModeRow): number =>
  toEpochMs(t.closeTime) ?? toEpochMs(t.openedAtMs) ?? toEpochMs(t.openedAt) ?? 0;

/** Maps paper trade history rows and sorts them newest-first without overwriting explicit mode. */
export const mapPaperHistory = (rows: RawPositionRow[]): Position[] =>
  rows
    .map((t) => ({
      ...(t as unknown as Position),
      mode: ((t.mode as Position['mode']) || 'PAPER_TRADING') as Position['mode'],
    }))
    .sort((a, b) => tradeCloseMs(b as RawModeRow) - tradeCloseMs(a as RawModeRow));

/** Drops empty live positions and non-option delivery sells from the Upstox book. */
export const filterLivePositions = (rows: RawPositionRow[]): Position[] =>
  rows.filter(
    (p) =>
      p &&
      num(p.quantity) > 0 &&
      !(
        p.productType === 'DELIVERY' &&
        p.type === 'SELL' &&
        !p.isOption &&
        !str(p.symbol).includes('CE') &&
        !str(p.symbol).includes('PE')
      ),
  ) as unknown as Position[];

/** Merges live broker rows on top of locally known rows, newest-first when sorting is requested. */
export const mergeLiveRows = <T extends { mode?: string }>(
  prev: T[],
  liveRows: RawPositionRow[],
  sortByTime = true,
): T[] => {
  const nonLive = prev.filter((r) => (r.mode || 'PAPER_TRADING') !== 'UPSTOX_LIVE');
  if (liveRows.length === 0 && nonLive.length === prev.length) return prev;
  const liveMapped = liveRows.map((r) => ({
    ...(r as unknown as T),
    mode: 'UPSTOX_LIVE' as const,
  }));
  const merged = [...liveMapped, ...nonLive] as T[];
  return sortByTime
    ? merged.sort((a, b) => tradeCloseMs(b as RawModeRow) - tradeCloseMs(a as RawModeRow))
    : merged;
};

/** True when the incoming list matches in length, ids, optional extraKey, and core financial fields. */
export const isSameList = <T extends { id?: string }>(
  prev: T[],
  next: T[],
  extraKey?: keyof T,
): boolean => {
  if (prev.length !== next.length) return false;
  if (prev.length === 0) return false;
  const fields: string[] = [
    'status',
    'sellPrice',
    'realizedPnL',
    'netRealizedPnL',
    'brokerageCharges',
    'closeTime',
    'currentLTP',
    'pnl',
    'exitReason',
  ];
  for (let i = 0; i < prev.length; i += 1) {
    const a = prev[i] as Record<string, unknown> | undefined;
    const b = next[i] as Record<string, unknown> | undefined;
    if (a?.id !== b?.id) return false;
    if (extraKey && a?.[extraKey as string] !== b?.[extraKey as string]) return false;
    for (const f of fields) {
      if (a?.[f] !== b?.[f]) return false;
    }
  }
  return true;
};

/** Permanently merges existing + incoming trade history without wiping prior saved rows. */
export const mergeUniqueTradeHistory = (
  prev: Position[],
  incoming: Position[],
  maxCount = 5000,
): Position[] => {
  const byKey = new Map<string, Position>();
  const addRow = (row: Position) => {
    if (!row || typeof row !== 'object') return;
    const key = row.id
      ? `id:${row.id}`
      : `comp:${row.symbol}|${Number(row.buyPrice || 0).toFixed(2)}|${row.closeTime || row.openedAt || ''}`;
    const existing = byKey.get(key);
    byKey.set(key, existing ? { ...existing, ...row } : row);
  };
  for (const row of prev || []) addRow(row);
  for (const row of incoming || []) addRow(row);

  return Array.from(byKey.values())
    .sort(
      (a, b) =>
        tradeCloseMs(b as unknown as RawModeRow) - tradeCloseMs(a as unknown as RawModeRow),
    )
    .slice(0, maxCount);
};
