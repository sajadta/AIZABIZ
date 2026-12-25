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

test('decideOptionExit locks profit tightly at 98.5% of peak on NIFTY 25500 PE double-top test at ₹221.50', async () => {
  const optCandles = [
    // Most recent 5 bars surging into prior double-top resistance
    candle(219, 222, 218, 220.5),
    candle(217, 221.5, 216, 219),
    candle(215, 218, 214, 217),
    candle(212, 216, 211, 215),
    candle(209, 213, 208, 212),
    // Prior swing high (e.g. 11:25 am resistance wall at ₹221.50)
    candle(218, 221.5, 214, 217),
    ...Array.from({ length: 18 }, () => candle(204, 213, 202, 206)),
  ];
  const pos: any = {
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
  await decideOptionExit({
    pos,
    isEodSquareOff: false,
    isBtstHoldRecommended: false,
    latestUnderlyingSig: undefined,
    openedMs: pos.openedAtMs,
    optCandlesActive: optCandles,
    liveChainMetrics: {
      delta: -0.52,
      iv: 16.2,
      bidAskRatio: 1.1,
      callWallStrike: 26000,
      putWallStrike: 25000,
      underlyingLtp: 25490,
    },
  });
  assert.equal(
    pos.stopLoss,
    218.67,
    `expected double-top wall lock at ₹218.67 (222 * 0.985), got ₹${pos.stopLoss}`,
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
});
