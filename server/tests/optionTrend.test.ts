import test from 'node:test';
import assert from 'node:assert/strict';
import {
  aggregateOption5mBars,
  evaluateOptionTrend,
  findPriorOptionResistanceHigh,
} from '../services/bot/positionMonitor/optionTrend';
import { decideOptionExit } from '../services/bot/positionMonitor/optionExit/decideExit';

// Upstox 1m candle layout: [time, open, high, low, close, volume], newest first.
const candle = (o: number, h: number, l: number, c: number) => ['t', o, h, l, c, 0];

test('evaluateOptionTrend falls back to a buy-price ATR with too few candles', () => {
  const res = evaluateOptionTrend({
    candles: [candle(100, 101, 99, 100)],
    ltp: 100,
    buyPrice: 100,
    forecastedMaxPrice: 120,
  });
  assert.equal(res.avgOptionAtr, 2.5);
  assert.equal(res.isTrendIntact, true);
  assert.equal(res.isBreakingDown, false);
  assert.equal(res.isClimaxReversal, false);
});

test('evaluateOptionTrend computes ATR from the recent bar ranges', () => {
  const res = evaluateOptionTrend({
    candles: [candle(100, 104, 100, 103), candle(100, 103, 99, 101), candle(100, 102, 98, 100)],
    ltp: 103,
    buyPrice: 100,
    forecastedMaxPrice: 130,
  });
  assert.equal(res.avgOptionAtr, Number(((4 + 4 + 4) / 3).toFixed(2)));
});

test('evaluateOptionTrend keeps the trend intact while price holds the prior low', () => {
  const res = evaluateOptionTrend({
    candles: [candle(100, 105, 101, 104), candle(100, 104, 100, 103), candle(100, 103, 99, 100)],
    ltp: 104,
    buyPrice: 100,
    forecastedMaxPrice: 130,
  });
  assert.equal(res.isTrendIntact, true);
  assert.equal(res.isBreakingDown, false);
});

test('evaluateOptionTrend flags a structural breakdown below both prior lows', () => {
  const res = evaluateOptionTrend({
    candles: [candle(100, 101, 96, 97), candle(102, 103, 99, 100), candle(104, 105, 101, 102)],
    ltp: 96,
    buyPrice: 100,
    forecastedMaxPrice: 130,
  });
  assert.equal(res.isTrendIntact, false);
  assert.equal(res.isBreakingDown, true);
});

test('evaluateOptionTrend flags a climax rejection on a profitable upper wick', () => {
  const res = evaluateOptionTrend({
    candles: [candle(103, 120, 102, 105), candle(100, 104, 99, 103), candle(100, 103, 98, 102)],
    ltp: 105,
    buyPrice: 100,
    forecastedMaxPrice: 150,
  });
  assert.equal(res.isClimaxReversal, true);
});

test('findPriorOptionResistanceHigh returns genuine 5-95m swing high while ignoring recent 5 bars', () => {
  // Too few candles -> 0
  assert.equal(findPriorOptionResistanceHigh([candle(200, 225, 198, 220)], 205), 0);

  // Newest-first: recent 5 bars spike to 228 (ignored), prior bars (5..20) peak at 221.5
  const candles = [
    ...Array.from({ length: 5 }, () => candle(220, 228, 218, 222)),
    candle(218, 221.5, 215, 219),
    ...Array.from({ length: 14 }, () => candle(206, 214, 204, 208)),
  ];
  assert.equal(findPriorOptionResistanceHigh(candles, 205.25), 221.5);

  // Prior resistance below buyPrice * 1.03 -> 0 (not meaningful upside wall)
  const lowWall = Array.from({ length: 20 }, () => candle(200, 209, 198, 204));
  assert.equal(findPriorOptionResistanceHigh(lowWall, 205.25), 0);
});

test('decideOptionExit gives zero-loss breakout room on intact NIFTY 25500 PE wall test and tightens to 98% on rejection wick', async () => {
  const intactCandles = [
    // Most recent 5 bars surging cleanly into prior double-top resistance
    candle(219, 222, 218, 220.5),
    candle(217, 221.5, 216, 219),
    candle(215, 218, 214, 217),
    candle(212, 216, 211, 215),
    candle(209, 213, 208, 212),
    // Prior swing high (resistance wall at ₹221.50)
    candle(218, 221.5, 214, 217),
    ...Array.from({ length: 18 }, () => candle(204, 213, 202, 206)),
  ];
  const basePos: any = {
    id: 'NIFTY_DOUBLE_TOP_REPLAY',
    openedAtMs: Date.now() - 300_000,
    symbol: 'NIFTY 25500 PE',
    instrumentKey: 'NSE_FO|NIFTY_DT_TEST',
    quantity: 65,
    buyPrice: 205.25,
    currentLTP: 220.5,
    highestLTP: 222.0,
    target: 287.35,
    type: 'BUY',
    mode: 'PAPER_TRADING',
    isOption: true,
    entryIv: 16,
  };
  const liveChainMetrics = {
    delta: -0.52,
    iv: 16.2,
    bidAskRatio: 1.1,
    callWallStrike: 26000,
    putWallStrike: 25000,
    underlyingLtp: 25490,
  };
  await decideOptionExit({
    pos: basePos,
    isEodSquareOff: false,
    isBtstHoldRecommended: false,
    latestUnderlyingSig: undefined,
    openedMs: basePos.openedAtMs,
    optCandlesActive: intactCandles,
    liveChainMetrics,
  });
  // Intact approach must stay >= zero-loss (~₹207.2) while giving >=4% breakout room (<= ₹213.2)
  assert.ok(
    basePos.stopLoss >= 207 && basePos.stopLoss <= 213.5,
    `expected zero-loss breakout room in [207, 213.5] on intact wall test, got ₹${basePos.stopLoss}`,
  );

  // Genuine underlying reversal at the ₹222 double-top snaps tight to 98% (₹217.56)
  const rejPos: any = { ...basePos, id: 'NIFTY_DOUBLE_TOP_REJECT', currentLTP: 219.5, lockedStopLossPrice: 0 };
  const bullishFlipSig = {
    signalType: 'BUY',
    indicators: {
      emaCross: { ema9: 25540, ema21: 25500 },
      supertrend: { signal: 'BUY' },
      macd: { hist: 3.5 },
      rsi: { value: 24 },
    },
  };
  await decideOptionExit({
    pos: rejPos,
    isEodSquareOff: false,
    isBtstHoldRecommended: false,
    latestUnderlyingSig: bullishFlipSig,
    openedMs: rejPos.openedAtMs,
    optCandlesActive: intactCandles,
    liveChainMetrics,
  });
  assert.equal(
    rejPos.stopLoss,
    217.56,
    `expected tight double-top rejection lock at ₹217.56 (222 * 0.98), got ₹${rejPos.stopLoss}`,
  );
});

test('aggregateOption5mBars builds clock-aligned IST 5m bars newest-first', () => {
  // IST 10:00..10:14 (3 full 5m bars), passed newest-first
  const baseMs = Date.parse('2026-12-24T10:00:00+05:30');
  const bars1m: any[] = [];
  for (let m = 14; m >= 0; m--) {
    const px = 100 + m;
    bars1m.push([new Date(baseMs + m * 60_000).toISOString(), px, px + 2, px - 1, px + 1, 100]);
  }
  const bars5m = aggregateOption5mBars(bars1m);
  assert.equal(bars5m.length, 3);
  // Newest 5m bar = 10:10..10:14 (open=110, high=116, low=109, close=115, vol=500)
  assert.equal(bars5m[0].open, 110);
  assert.equal(bars5m[0].high, 116);
  assert.equal(bars5m[0].low, 109);
  assert.equal(bars5m[0].close, 115);
  assert.equal(bars5m[0].volume, 500);
  // Oldest 5m bar = 10:00..10:04 (open=100, close=105)
  assert.equal(bars5m[2].open, 100);
  assert.equal(bars5m[2].close, 105);
});

test('evaluateOptionTrend uses 5m higher-low structure to ignore single 1m dips while catching real 5m breakdowns and flash crashes', () => {
  const baseMs = Date.parse('2026-12-24T10:00:00+05:30');
  const make15 = (groupPrices: Array<Array<[number, number, number, number]>>) => {
    const all: any[] = [];
    let minOffset = 0;
    for (const grp of groupPrices) {
      for (const [o, h, l, c] of grp) {
        all.push([new Date(baseMs + minOffset * 60_000).toISOString(), o, h, l, c, 1000]);
        minOffset++;
      }
    }
    return all.reverse(); // newest-first
  };

  // 5m bar 0 (10:00-04): 96..102 | bar 1 (10:05-09): 101..108 | bar 2 (10:10-14): rises to 112 then tiny 1m dip to 105
  // Note: 105 breaks the 1m lows of 108/109, BUT stays well above 5m bar 1 low (101)!
  const uptrendWith1mDip = make15([
    [
      [97, 99, 96, 98], [98, 100, 97, 99], [99, 101, 98, 100], [100, 102, 99, 101], [101, 103, 100, 102],
    ],
    [
      [102, 104, 101, 103], [103, 105, 102, 104], [104, 106, 103, 105], [105, 107, 104, 106], [106, 108, 105, 107],
    ],
    [
      [107, 110, 106, 109], [109, 112, 108, 111], [111, 113, 109, 110], [110, 111, 108, 109], [109, 109, 104, 105],
    ],
  ]);

  const holdRes = evaluateOptionTrend({
    candles: uptrendWith1mDip,
    ltp: 105,
    buyPrice: 100,
    forecastedMaxPrice: 140,
  });
  assert.equal(holdRes.timeframeUsed, '5m');
  assert.equal(holdRes.has5mStructure, true);
  assert.equal(holdRes.isTrendIntact, true, 'single 1m dip inside 5m uptrend must keep trend intact');
  assert.equal(holdRes.isBreakingDown, false);

  // Genuine 5m breakdown: red 5m bar 1 and current 5m bar below both prior 5m lows
  const fiveMinBreakdown = make15([
    [
      [105, 106, 100, 104], [104, 105, 101, 103], [103, 104, 101, 102], [102, 103, 101, 102], [102, 103, 101, 102],
    ],
    [
      [102, 103, 100, 101], [101, 102, 99, 100], [100, 101, 99, 100], [100, 101, 98, 99], [99, 100, 98, 98],
    ],
    [
      [98, 99, 96, 97], [97, 98, 95, 96], [96, 97, 95, 96], [96, 96, 94, 95], [95, 95, 93, 94],
    ],
  ]);
  const breakRes = evaluateOptionTrend({
    candles: fiveMinBreakdown,
    ltp: 94,
    buyPrice: 100,
    forecastedMaxPrice: 140,
  });
  assert.equal(breakRes.timeframeUsed, '5m');
  assert.equal(breakRes.isTrendIntact, false);
  assert.equal(breakRes.isBreakingDown, true);

  // Fast flash crash (>=8% below entry on 1m breakdown) still triggers isBreakingDown even if 5m bar hasn't closed red
  const flashCrashRes = evaluateOptionTrend({
    candles: uptrendWith1mDip,
    ltp: 90,
    buyPrice: 100,
    forecastedMaxPrice: 140,
  });
  assert.equal(flashCrashRes.isBreakingDown, true, 'severe >=8% crash must trigger breakdown protection immediately');
  assert.equal(flashCrashRes.isSevereDrop, true);
});

test('evaluateOptionTrend ignores small 1m warmup dips and 1m upper wicks once 5m bars exist', () => {
  // 1m warmup: -2.0% dip below both prior lows must NOT flag breakdown (old -1.2% threshold did!)
  const smallWarmupDip = evaluateOptionTrend({
    candles: [candle(99, 100, 97.5, 98), candle(101, 102, 99, 100), candle(102, 103, 100, 101)],
    ltp: 98,
    buyPrice: 100,
    forecastedMaxPrice: 130,
  });
  assert.equal(smallWarmupDip.isBreakingDown, false, 'tiny -2% 1m dip must not trigger breakdown');

  // Build 15 clock-aligned 1m bars -> 3 5m bars.
  // Current 5m bar rises steadily from 102 -> 109 (strong green 5m body), and ONLY the last 1m bar has a tiny upper wick (109.5 -> 108.5).
  const baseMs = Date.parse('2026-12-24T10:00:00+05:30');
  const make15 = (groupPrices: Array<Array<[number, number, number, number]>>) => {
    const all: any[] = [];
    let minOffset = 0;
    for (const grp of groupPrices) {
      for (const [o, h, l, c] of grp) {
        all.push([new Date(baseMs + minOffset * 60_000).toISOString(), o, h, l, c, 1000]);
        minOffset++;
      }
    }
    return all.reverse();
  };

  const green5mWith1mWick = make15([
    [
      [96, 98, 95, 97], [97, 99, 96, 98], [98, 100, 97, 99], [99, 101, 98, 100], [100, 101, 99, 100],
    ],
    [
      [100, 101, 99, 100], [100, 102, 99, 101], [101, 102, 100, 101], [101, 103, 100, 102], [102, 103, 101, 102],
    ],
    [
      [102, 105, 101, 104], [104, 107, 103, 106], [106, 108, 105, 108], [108, 109, 107, 108.8], [108.8, 109.8, 108.2, 108.5],
    ],
  ]);
  const noFalseClimax = evaluateOptionTrend({
    candles: green5mWith1mWick,
    ltp: 108.5,
    buyPrice: 100,
    forecastedMaxPrice: 140,
  });
  assert.equal(noFalseClimax.has5mStructure, true);
  assert.equal(noFalseClimax.isClimaxReversal, false, 'single 1m wick inside a green 5m rally must not trigger climax exit');

  // Genuine 5m shooting-star wick: 5m bar spikes from 102 -> 114 and dumps back to 104.5 (>8% drop from 5m high)
  const fiveMinShootingStar = make15([
    [
      [96, 98, 95, 97], [97, 99, 96, 98], [98, 100, 97, 99], [99, 101, 98, 100], [100, 101, 99, 100],
    ],
    [
      [100, 101, 99, 100], [100, 102, 99, 101], [101, 102, 100, 101], [101, 103, 100, 102], [102, 103, 101, 102],
    ],
    [
      [104, 108, 103, 107], [107, 114, 106, 111], [111, 112, 107, 108], [108, 108, 105, 106], [106, 106, 104, 104.5],
    ],
  ]);
  const realClimax = evaluateOptionTrend({
    candles: fiveMinShootingStar,
    ltp: 104.5,
    buyPrice: 100,
    forecastedMaxPrice: 140,
  });
  assert.equal(realClimax.isClimaxReversal, true, 'genuine 5m shooting-star rejection must flag climax reversal');
  assert.ok(realClimax.dropFromRecentHighPct >= 8, `expected sharp drop from 5m high, got ${realClimax.dropFromRecentHighPct}%`);
});

test('evaluateOptionExitRules holds minor pullbacks during intact 5m trend and exits on 5m breakdown or severe drop', async () => {
  const { evaluateOptionExitRules } = await import('../services/bot/positionMonitor/optionExit/exitRules');
  const baseParams = {
    pos: { buyPrice: 100, symbol: 'NIFTY 25000 CE' },
    ltp: 112,
    qty: 65,
    pnlPercent: 12,
    peakLtp: 117.5,
    peakGainPct: 17.5,
    peakNetProfit: 1050,
    dropFromPeakPct: 4.68,
    dynamicPeakPullbackPct: 2.5,
    posPnL: 780,
    posNetPnL: 700,
    roundTripTax: 80,
    staticStopLossPrice: 90,
    dynamicStopLossPrice: 105,
    minZeroLossPrice: 101.5,
    maxAllowedRupeeLoss: 600,
    forecastedMaxPrice: 145,
    isStaticSlConfirmed: false,
    isStaticSlBreachedNow: false,
    isNetRiskCapConfirmed: false,
    isInitialWiggleProtected: false,
    tradeAgeSeconds: 240,
    openedMs: Date.now() - 240_000,
    isShortPosition: false,
    isMicroDeployedOpt: false,
    isSmallCapitalSafeZone: false,
    isOptionClimaxReversal: false,
    isOption1mBreakingDown: false,
    isOption1mTrendIntact: true,
    has5mStructure: true,
    is5mTrendIntact: true,
    isSevereDrop: false,
    isUnderlying5mStillAligned: false,
    isUnderlyingParametersReversing: true,
    underlyingReversalDetails: '1m flip',
    isEodSquareOff: false,
    shouldEarlyReversalExit: false,
  };

  // 4.68% minor pullback while 5m structure is intact -> HOLD!
  const holdRes = evaluateOptionExitRules(baseParams);
  assert.equal(holdRes.shouldSell, false, 'should not exit a 4.7% dip while 5m option trend stays intact');

  // Same dip once 5m structure actually breaks -> EXIT!
  const broken5mRes = evaluateOptionExitRules({
    ...baseParams,
    is5mTrendIntact: false,
    isOption1mTrendIntact: false,
  });
  assert.equal(broken5mRes.shouldSell, true, 'should exit once 5m structure breaks');
  assert.match(broken5mRes.sellReason, /5m trend broken/);

  // Severe 7.2% drop even before 5m bar finishes closing red -> EXIT!
  const severeDropRes = evaluateOptionExitRules({
    ...baseParams,
    ltp: 109,
    dropFromPeakPct: 7.23,
    posPnL: 585,
    posNetPnL: 505,
  });
  assert.equal(severeDropRes.shouldSell, true, 'should exit on severe drop magnitude even before 5m close');
});

