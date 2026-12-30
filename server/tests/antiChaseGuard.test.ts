import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateAntiChaseGuard } from '../services/bot/entryScan/antiChaseGuard';

const makeUnderlying = (closes: number[], lastOpen?: number) =>
  closes.map((close, idx) => ({
    open: idx === closes.length - 1 && lastOpen !== undefined ? lastOpen : close,
    high: close + 2,
    low: close - 2,
    close,
  }));

const makeOptionBarsNewestFirst = (bars: Array<[number, number, number, number]>) => {
  const now = Date.now();
  return bars.map(([o, h, l, c], i) => [
    new Date(now - i * 60_000).toISOString(),
    o,
    h,
    l,
    c,
    10000,
  ]);
};

test('evaluateAntiChaseGuard allows healthy near-base pullback entries', () => {
  const res = evaluateAntiChaseGuard({
    liveOptLtp: 102,
    chainSnapshotLtp: 101,
    optRawCandles: makeOptionBarsNewestFirst([
      [101, 102.5, 100.5, 102],
      [100, 102, 99.5, 101],
      [99, 101, 98.5, 100],
      [98, 100, 97.5, 99],
    ]),
    underlyingCandles: makeUnderlying([25000, 25005, 25010, 25014], 25008),
    underlyingLiveLtp: 25014,
    isBullish: true,
    underlyingRsi: 58,
    underlyingAtr: 20,
    rvol: 1.2,
  });
  assert.equal(res.blocked, false);
});

test('evaluateAntiChaseGuard blocks sharp jump above chain snapshot even with 0 candles', () => {
  const res = evaluateAntiChaseGuard({
    liveOptLtp: 106,
    chainSnapshotLtp: 100,
    optRawCandles: [],
    underlyingCandles: makeUnderlying([25000, 25004, 25008], 25005),
    underlyingLiveLtp: 25008,
    isBullish: true,
    underlyingRsi: 55,
    underlyingAtr: 20,
  });
  assert.equal(res.blocked, true);
  assert.match(res.reason || '', /chain snapshot/i);
});

test('evaluateAntiChaseGuard blocks 15m vertical extension without pullback, allows after >=3% pullback', () => {
  // Climbed steadily from ₹100 (15m low) to ₹114 with zero pullback -> BLOCK
  const climbing = makeOptionBarsNewestFirst([
    [113, 114.2, 112.5, 114],
    [111, 113, 110.5, 113],
    [108, 111, 107.5, 111],
    [104, 108, 103.5, 108],
    [100, 104, 100, 104],
  ]);
  const blocked = evaluateAntiChaseGuard({
    liveOptLtp: 114,
    chainSnapshotLtp: 113,
    optRawCandles: climbing,
    underlyingCandles: makeUnderlying([25000, 25006, 25012, 25016], 25012),
    underlyingLiveLtp: 25016,
    isBullish: true,
    underlyingRsi: 62,
    underlyingAtr: 20,
  });
  assert.equal(blocked.blocked, true);
  assert.match(blocked.reason || '', /15m low/i);

  // Same 15m high ₹118, pulled back to ₹112 (-5.1% pullback) -> PASS
  const pulledBack = makeOptionBarsNewestFirst([
    [111.5, 112.5, 111, 112],
    [114, 118, 111, 111.5],
    [108, 114, 107.5, 114],
    [100, 108, 100, 108],
  ]);
  const allowed = evaluateAntiChaseGuard({
    liveOptLtp: 112,
    chainSnapshotLtp: 111.5,
    optRawCandles: pulledBack,
    underlyingCandles: makeUnderlying([25000, 25006, 25010, 25012], 25010),
    underlyingLiveLtp: 25012,
    isBullish: true,
    underlyingRsi: 59,
    underlyingAtr: 20,
  });
  assert.equal(allowed.blocked, false);
});

test('evaluateAntiChaseGuard blocks stretched underlying 1m/3m ATR impulse and extreme RSI', () => {
  const stretched1m = evaluateAntiChaseGuard({
    liveOptLtp: 101,
    chainSnapshotLtp: 100,
    optRawCandles: makeOptionBarsNewestFirst([
      [100, 101.2, 99.8, 101],
      [99.5, 100.5, 99.2, 100],
    ]),
    underlyingCandles: makeUnderlying([25000, 25005, 25010, 25042], 25010),
    underlyingLiveLtp: 25042, // +32 pts = 1.6x ATR(20)
    isBullish: true,
    underlyingRsi: 64,
    underlyingAtr: 20,
  });
  assert.equal(stretched1m.blocked, true);
  assert.match(stretched1m.reason || '', /1m candle already stretched/i);

  const overboughtRsi = evaluateAntiChaseGuard({
    liveOptLtp: 101,
    chainSnapshotLtp: 100,
    optRawCandles: makeOptionBarsNewestFirst([
      [100, 101.2, 99.8, 101],
      [99.5, 100.5, 99.2, 100],
    ]),
    underlyingCandles: makeUnderlying([25000, 25004, 25008, 25012], 25008),
    underlyingLiveLtp: 25012,
    isBullish: true,
    underlyingRsi: 76.5,
    underlyingAtr: 20,
  });
  assert.equal(overboughtRsi.blocked, true);
  assert.match(overboughtRsi.reason || '', /RSI overbought/i);
});

test('evaluateAntiChaseGuard blocks buying into prior swing-high double-top without breakout volume', () => {
  // Recent 5 bars rose from 100 to 108 (+8%), hitting a prior swing high of ₹109 set 10m ago
  const bars: Array<[number, number, number, number]> = [
    [107.5, 108.5, 107.2, 108.2],
    [106.5, 107.8, 106.2, 107.5],
    [105, 106.8, 104.8, 106.5],
    [103, 105.2, 102.5, 105],
    [101, 103.2, 100.8, 103],
    [100.5, 101.5, 100, 101],
    [101.5, 102.5, 101, 101.5],
    [103, 104, 102, 103],
    [104, 106, 103.5, 104.5],
    [106, 108, 105.5, 106.5],
    [107, 109.0, 106.5, 107.5], // prior swing high = ₹109
    [104, 107.5, 103.5, 107],
    [101, 104.5, 100.5, 104],
  ];
  const blocked = evaluateAntiChaseGuard({
    liveOptLtp: 108.2,
    chainSnapshotLtp: 107.5,
    optRawCandles: makeOptionBarsNewestFirst(bars),
    underlyingCandles: makeUnderlying([25000, 25003, 25006, 25009], 25006),
    underlyingLiveLtp: 25009,
    isBullish: true,
    underlyingRsi: 61,
    underlyingAtr: 20,
    rvol: 1.05,
  });
  assert.equal(blocked.blocked, true);
  assert.match(blocked.reason || '', /prior swing high/i);

  // High breakout volume (RVOL 1.6) is allowed to pass
  const breakout = evaluateAntiChaseGuard({
    liveOptLtp: 108.2,
    chainSnapshotLtp: 107.5,
    optRawCandles: makeOptionBarsNewestFirst(bars),
    underlyingCandles: makeUnderlying([25000, 25003, 25006, 25009], 25006),
    underlyingLiveLtp: 25009,
    isBullish: true,
    underlyingRsi: 61,
    underlyingAtr: 20,
    rvol: 1.6,
  });
  assert.equal(breakout.blocked, false);
});

test('evaluateAntiChaseGuard blocks Dec 24 NIFTY 25450 PE parabolic 15m surge even after a 5.4% dip', () => {
  // Exact Dec 24 replay: 13:24 low ₹136.55 -> 13:32 high ₹207.95 -> 13:35 entry ₹196.65 (+44.0% off 15m low, 5.4% pullback)
  const bars = makeOptionBarsNewestFirst([
    [195.2, 198.0, 190.4, 196.65],
    [196.1, 196.7, 187.9, 195.2],
    [206.15, 206.95, 195.55, 197.1],
    [196.45, 207.95, 190.65, 206.65],
    [188.5, 198.0, 185.0, 196.75],
    [172.0, 189.3, 170.05, 188.45],
    [165.65, 172.65, 165.6, 171.5],
    [155.9, 166.0, 154.75, 165.1],
    [151.0, 157.5, 149.0, 156.15],
    [146.75, 151.5, 146.0, 151.4],
    [138.8, 146.85, 138.45, 146.85],
    [141.65, 142.0, 136.55, 139.05],
  ]);
  const res = evaluateAntiChaseGuard({
    liveOptLtp: 196.65,
    chainSnapshotLtp: 195.5,
    optRawCandles: bars,
    underlyingCandles: makeUnderlying([25310, 25305, 25295, 25288], 25294),
    underlyingLiveLtp: 25288,
    isBullish: false,
    underlyingRsi: 38,
    underlyingAtr: 22,
    rvol: 1.2,
  });
  assert.equal(res.blocked, true);
  assert.match(res.reason || '', /parabolic 15m surge/i);
});

test('evaluateAntiChaseGuard blocks buying at 30m maximum price zone without pullback or high breakout volume', () => {
  // Steady climb over 18 minutes from ₹100 to ₹114 (+14% 30m swing, sitting at 98% of range, only 0.2% off high)
  const bars: Array<[number, number, number, number]> = [];
  for (let i = 0; i < 18; i++) {
    const p = 114 - i * 0.78;
    bars.push([p - 0.3, p + 0.2, p - 0.5, p]);
  }
  const blocked = evaluateAntiChaseGuard({
    liveOptLtp: 113.9,
    chainSnapshotLtp: 113.2,
    optRawCandles: makeOptionBarsNewestFirst(bars),
    underlyingCandles: makeUnderlying([25000, 25002, 25004, 25006], 25004),
    underlyingLiveLtp: 25006,
    isBullish: true,
    underlyingRsi: 60,
    underlyingAtr: 20,
    rvol: 1.1,
  });
  assert.equal(blocked.blocked, true);
  assert.match(blocked.reason || '', /30m maximum price zone|15m low/i);

  // Underlying pushed >= 2.2x ATR in 5m and sits at 20m high (top 10%) -> BLOCK
  const uCloses = Array.from({ length: 18 }, (_, i) => (i < 13 ? 25000 + i : 25013 + (i - 12) * 10));
  const uBlocked = evaluateAntiChaseGuard({
    liveOptLtp: 102,
    chainSnapshotLtp: 101.5,
    optRawCandles: makeOptionBarsNewestFirst([
      [101.5, 102.2, 101, 102],
      [101, 101.8, 100.5, 101.5],
    ]),
    underlyingCandles: makeUnderlying(uCloses, uCloses[uCloses.length - 1] - 4),
    underlyingLiveLtp: uCloses[uCloses.length - 1],
    isBullish: true,
    underlyingRsi: 65,
    underlyingAtr: 18,
    rvol: 1.2,
  });
  assert.equal(uBlocked.blocked, true);
  assert.match(uBlocked.reason || '', /20m extreme|3m impulse/i);
});
