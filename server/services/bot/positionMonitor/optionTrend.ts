// 1-minute option premium structure: ATR proxy from recent bar ranges, higher-low
// trend integrity, structural breakdown and climax upper-wick rejection.

export interface OptionTrendInput {
  candles: any[];
  ltp: number;
  buyPrice: number;
  forecastedMaxPrice: number;
}

export interface Option5mBar {
  timestampMs: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface OptionTrendResult {
  avgOptionAtr: number;
  isTrendIntact: boolean;
  isBreakingDown: boolean;
  isClimaxReversal: boolean;
  timeframeUsed: '5m' | '1m';
  has5mStructure: boolean;
  is5mTrendIntact: boolean;
  is5mBreakingDown: boolean;
  dropFromEntryPct: number;
  dropFromRecentHighPct: number;
  isSevereDrop: boolean;
}

const DEFAULT_ATR_PCT = 0.025;
const MIN_ATR = 0.35;
const IST_OFFSET_MS = 19_800_000;
const FIVE_MIN_MS = 5 * 60_000;
const WARMUP_1M_BREAKDOWN_MIN_DROP_PCT = 3.5;
const SEVERE_ENTRY_DROP_PCT = 8.0;
const SEVERE_HIGH_DROP_PCT = 9.0;

/**
 * Aggregates newest-first Upstox 1-minute option candles into clock-aligned IST 5-minute bars
 * (:00/:05/:10/...), returned newest-first so open/high/low/close match standard bar order.
 */
export const aggregateOption5mBars = (candles: any[]): Option5mBar[] => {
  if (!Array.isArray(candles) || candles.length === 0) return [];

  const parsed = candles
    .map((c: any) => {
      if (!Array.isArray(c)) return null;
      const open = Number(c[1] || 0);
      const high = Number(c[2] || 0);
      const low = Number(c[3] || 0);
      const close = Number(c[4] || 0);
      const volume = Math.max(0, Number(c[5] || 0));
      const ts = typeof c[0] === 'number' ? c[0] : Date.parse(String(c[0] || ''));
      if (!(open > 0 && high > 0 && low > 0 && close > 0)) return null;
      return { ts, open, high, low, close, volume };
    })
    .filter((b): b is NonNullable<typeof b> => b !== null);

  if (parsed.length === 0) return [];

  const hasValidTimestamps = parsed.every((b) => Number.isFinite(b.ts) && b.ts > 1_000_000_000_000);
  const aggregateGroup = (groupOldestFirst: typeof parsed): Option5mBar => ({
    timestampMs: groupOldestFirst[0].ts || 0,
    open: groupOldestFirst[0].open,
    high: Math.max(...groupOldestFirst.map((b) => b.high)),
    low: Math.min(...groupOldestFirst.map((b) => b.low)),
    close: groupOldestFirst[groupOldestFirst.length - 1].close,
    volume: groupOldestFirst.reduce((sum, b) => sum + b.volume, 0),
  });

  if (hasValidTimestamps) {
    const buckets = new Map<number, typeof parsed>();
    for (const bar of parsed) {
      const bucketKey = Math.floor((bar.ts + IST_OFFSET_MS) / FIVE_MIN_MS);
      if (!buckets.has(bucketKey)) buckets.set(bucketKey, []);
      buckets.get(bucketKey)!.push(bar);
    }
    const sortedKeysNewestFirst = Array.from(buckets.keys()).sort((a, b) => b - a);
    return sortedKeysNewestFirst.map((key) => {
      const group = buckets.get(key)!.slice().sort((a, b) => a.ts - b.ts);
      return aggregateGroup(group);
    });
  }

  // Fallback for synthetic candles without ISO timestamps: chunk newest-first in groups of 5.
  const bars: Option5mBar[] = [];
  for (let i = 0; i < parsed.length; i += 5) {
    const sliceNewestFirst = parsed.slice(i, i + 5);
    if (sliceNewestFirst.length === 0) continue;
    bars.push(aggregateGroup(sliceNewestFirst.slice().reverse()));
  }
  return bars;
};

export const evaluateOptionTrend = ({
  candles,
  ltp,
  buyPrice,
  forecastedMaxPrice,
}: OptionTrendInput): OptionTrendResult => {
  const dropFromEntryPct =
    buyPrice > 0 && ltp < buyPrice ? Number((((buyPrice - ltp) / buyPrice) * 100).toFixed(2)) : 0;
  const result: OptionTrendResult = {
    avgOptionAtr: Math.max(MIN_ATR, buyPrice * DEFAULT_ATR_PCT),
    isTrendIntact: true,
    isBreakingDown: false,
    isClimaxReversal: false,
    timeframeUsed: '1m',
    has5mStructure: false,
    is5mTrendIntact: true,
    is5mBreakingDown: false,
    dropFromEntryPct,
    dropFromRecentHighPct: 0,
    isSevereDrop: dropFromEntryPct >= SEVERE_ENTRY_DROP_PCT,
  };
  if (candles.length === 0) return result;

  const c0 = candles[0]; // current 1m candle
  const c0High = Math.max(Number(c0[2] || ltp), ltp);
  const c0Low = Math.min(Number(c0[3] || ltp), ltp);
  const c0Open = Number(c0[1] || ltp);
  const c0UpperWick = c0High - Math.max(c0Open, ltp);
  const c0Range = Math.max(0.05, c0High - c0Low);

  if (candles.length >= 3) {
    const recentRanges = candles
      .slice(0, 5)
      .map((c: any) => Math.max(0.05, Number(c[2] || 0) - Number(c[3] || 0)));
    result.avgOptionAtr = Number(
      (
        recentRanges.reduce((a: number, b: number) => a + b, 0) / Math.max(1, recentRanges.length)
      ).toFixed(2),
    );
  }

  // Aggregate clock-aligned 5m bars first so climax wicks and breakdown checks ignore single 1m noise
  // whenever >= 3 5-minute bars (~15m of option history) are available.
  const bars5m = aggregateOption5mBars(candles);
  const has5mBars = bars5m.length >= 3;
  const b0 = has5mBars ? bars5m[0] : null;
  const b0High = b0 ? Math.max(b0.high, ltp) : c0High;
  const b0Low = b0 ? Math.min(b0.low, ltp) : c0Low;
  const b0Open = b0 ? b0.open : c0Open;
  const b0UpperWick = b0High - Math.max(b0Open, ltp);
  const b0Range = Math.max(0.05, b0High - b0Low);

  const refHigh = has5mBars ? b0High : c0High;
  const dropFromRecentHighPct =
    refHigh > 0 && ltp < refHigh ? Number((((refHigh - ltp) / refHigh) * 100).toFixed(2)) : 0;
  result.dropFromRecentHighPct = dropFromRecentHighPct;
  result.isSevereDrop =
    dropFromEntryPct >= SEVERE_ENTRY_DROP_PCT || dropFromRecentHighPct >= SEVERE_HIGH_DROP_PCT;

  const isShootingStar5m =
    has5mBars &&
    b0Range >= Math.max(0.25, buyPrice * 0.015) &&
    b0UpperWick / b0Range >= 0.38 &&
    dropFromRecentHighPct >= 2.0 &&
    (ltp < b0Open || ltp <= b0High - b0UpperWick * 0.45);
  const isShootingStar1mWarmup =
    !has5mBars &&
    c0Range >= 0.2 &&
    c0UpperWick / c0Range >= 0.35 &&
    (ltp < c0Open || ltp <= c0High - c0UpperWick * 0.4);
  const isShootingStarPattern = has5mBars ? isShootingStar5m : isShootingStar1mWarmup;

  if (
    (ltp >= buyPrice * 1.035 || (forecastedMaxPrice > 0 && ltp >= forecastedMaxPrice * 0.93)) &&
    isShootingStarPattern
  ) {
    result.isClimaxReversal = true;
  }

  if (candles.length < 3) return result;

  // 1-minute structure (used during first 15m warmup and strictly for severe flash-crash protection)
  let is1mTrendIntact = true;
  let is1mBreakingDown = false;
  const c1 = candles[1]; // previous closed 1m candle
  const c2 = candles[2]; // 2m ago closed candle
  const prev1mCandleLow = Number(c1[3] || 0);
  const prev2mCandleLow = Number(c2[3] || 0);
  const c1Open = Number(c1[1] || ltp);
  const c1Close = Number(c1[4] || ltp);

  if (prev1mCandleLow > 0 && ltp < prev1mCandleLow && ltp < c0Open) {
    is1mTrendIntact = false;
  }
  if (
    prev1mCandleLow > 0 &&
    prev2mCandleLow > 0 &&
    ltp < Math.min(prev1mCandleLow, prev2mCandleLow)
  ) {
    is1mTrendIntact = false;
  }

  // Require a meaningful drop severity (-3.5%+) even during 1m warmup so tiny 1.2% wiggles never flag breakdown.
  const warmupThresholdFactor = 1 - WARMUP_1M_BREAKDOWN_MIN_DROP_PCT / 100;
  if (
    ltp < buyPrice * warmupThresholdFactor &&
    c1Close < c1Open &&
    ltp < c0Open &&
    prev1mCandleLow > 0 &&
    prev2mCandleLow > 0 &&
    ltp < Math.min(prev1mCandleLow, prev2mCandleLow)
  ) {
    is1mBreakingDown = true;
  }

  // Hybrid 5-minute structure: once >= 3 clock-aligned 5m bars exist (>= ~15m of option history),
  // hold rallies using 5m higher-lows and require volatility-scaled drop severity before flagging breakdown.
  if (has5mBars && b0) {
    const b1 = bars5m[1];
    const b2 = bars5m[2];
    const atrPct = buyPrice > 0 ? (result.avgOptionAtr / buyPrice) * 100 : DEFAULT_ATR_PCT * 100;
    const min5mBreakdownDropPct = Math.max(3.5, Math.min(6.5, Number((atrPct * 1.4).toFixed(2))));
    const breakdownFloor = buyPrice * (1 - min5mBreakdownDropPct / 100);

    let is5mIntact = true;
    if (b1.low > 0 && ltp < b1.low && ltp < b0.open) {
      is5mIntact = false;
    }
    if (b1.low > 0 && b2.low > 0 && ltp < Math.min(b1.low, b2.low)) {
      is5mIntact = false;
    }
    const is5mDown =
      ltp <= breakdownFloor &&
      b1.close < b1.open &&
      ltp < b0.open &&
      b1.low > 0 &&
      b2.low > 0 &&
      ltp < Math.min(b1.low, b2.low);

    result.has5mStructure = true;
    result.timeframeUsed = '5m';
    result.is5mTrendIntact = is5mIntact;
    result.is5mBreakingDown = is5mDown;
    result.isTrendIntact = is5mIntact;
    // Still react immediately if a real crash plunges >=8% below entry (or >=9% off 5m high).
    result.isBreakingDown = is5mDown || (is1mBreakingDown && result.isSevereDrop);
    return result;
  }

  result.isTrendIntact = is1mTrendIntact;
  result.isBreakingDown = is1mBreakingDown;
  return result;
};

/**
 * Finds the option contract's prior intraday swing-high resistance wall (5–95 min ago)
 * from newest-first 1-minute option candles so double-top profit locks trigger cleanly
 * without comparing a live breakout bar to its own current wick.
 */
export const findPriorOptionResistanceHigh = (
  candles: any[],
  buyPrice: number,
  skipRecentBars = 5,
  lookbackBars = 90,
): number => {
  if (!Array.isArray(candles) || candles.length < Math.max(12, skipRecentBars + 7)) {
    return 0;
  }
  const slice = candles.slice(skipRecentBars, skipRecentBars + lookbackBars);
  let maxHigh = 0;
  for (const c of slice) {
    const h = Number(Array.isArray(c) ? c[2] : c?.high || 0);
    if (Number.isFinite(h) && h > maxHigh) {
      maxHigh = h;
    }
  }
  return maxHigh > buyPrice * 1.03 ? Number(maxHigh.toFixed(2)) : 0;
};
