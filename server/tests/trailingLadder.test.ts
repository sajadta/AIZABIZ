import test from 'node:test';
import assert from 'node:assert/strict';
import { computeTrailingStopLadder } from '../services/bot/positionMonitor/trailingLadder';

const base = {
  staticStopLossPrice: 90,
  isMicroDeployedOpt: false,
  avgOptionAtr: 2,
  ltp: 108,
  buyPrice: 100,
  posNetPnL: 40,
  peakGainPct: 5,
  peakLtp: 108,
  breakEvenWithBrokerage: 100.4,
  minZeroLossPrice: 101.2,
};

test('computeTrailingStopLadder keeps the static stop while the trade is flat', () => {
  assert.equal(computeTrailingStopLadder(base), 90);
});

test('computeTrailingStopLadder locks breakeven after reaching the Tier-0 threshold', () => {
  const breathing = computeTrailingStopLadder({ ...base, peakGainPct: 9, posNetPnL: 80 });
  assert.equal(breathing, 90, 'should keep static stop below +10% / +₹500 so early pullbacks do not choke rallies');
  const sl = computeTrailingStopLadder({ ...base, peakGainPct: 10.2, ltp: 110.2, peakLtp: 110.2, posNetPnL: 510 });
  assert.ok(sl >= 100.4, `expected breakeven lock, got ${sl}`);
});

test('computeTrailingStopLadder never sets a stop at or above the live price', () => {
  // Cheap option: brokerage makes breakeven exceed LTP, so the stop must stay below it.
  const sl = computeTrailingStopLadder({
    ...base,
    buyPrice: 20,
    staticStopLossPrice: 18,
    breakEvenWithBrokerage: 20.6,
    minZeroLossPrice: 21,
    ltp: 20.4,
    peakGainPct: 9,
    peakLtp: 20.4,
  });
  assert.ok(sl <= 20.25, `stop ${sl} should stay below LTP 20.4`);
});

test('computeTrailingStopLadder ratchets harder as the peak gain grows', () => {
  const tier1 = computeTrailingStopLadder({ ...base, peakGainPct: 30, peakLtp: 132, ltp: 130 });
  const tier2 = computeTrailingStopLadder({ ...base, peakGainPct: 40, peakLtp: 142, ltp: 140 });
  const tier3 = computeTrailingStopLadder({ ...base, peakGainPct: 60, peakLtp: 162, ltp: 160 });
  assert.ok(tier2 > tier1, `tier2 ${tier2} should exceed tier1 ${tier1}`);
  assert.ok(tier3 > tier2, `tier3 ${tier3} should exceed tier2 ${tier2}`);
});

test('computeTrailingStopLadder uses lower net triggers for micro-capital options', () => {
  const micro = computeTrailingStopLadder({ ...base, isMicroDeployedOpt: true, posNetPnL: 50 });
  const full = computeTrailingStopLadder({ ...base, isMicroDeployedOpt: false, posNetPnL: 50 });
  assert.ok(micro >= full, `micro ${micro} should lock at least as much as full ${full}`);
});

test('computeTrailingStopLadder locks substantial profit in the 14-22% rally band and tightens on peak exhaustion', () => {
  const midRally = computeTrailingStopLadder({
    ...base,
    peakGainPct: 18,
    peakLtp: 118,
    ltp: 118,
    posNetPnL: 850,
  });
  assert.ok(midRally > 105, `expected mid-rally lock > 105 (not frozen at breakeven), got ${midRally}`);

  const exhausted = computeTrailingStopLadder({
    ...base,
    peakGainPct: 18,
    peakLtp: 118,
    ltp: 116,
    posNetPnL: 750,
    isPeakExhaustion: true,
    dynamicPeakPullbackPct: 2.2,
  });
  assert.ok(exhausted >= 112 && exhausted < 115, `expected runner-friendly peak-exhaustion lock in [112, 115), got ${exhausted}`);
});

test('computeTrailingStopLadder uses rupee peakNetProfit to ratchet high-premium options even below 12%', () => {
  const highPremiumSl = computeTrailingStopLadder({
    staticStopLossPrice: 332,
    isMicroDeployedOpt: false,
    avgOptionAtr: 6,
    ltp: 428.7,
    buyPrice: 395.5,
    posNetPnL: 580,
    peakNetProfit: 650,
    peakGainPct: 9.0,
    peakLtp: 428.7,
    breakEvenWithBrokerage: 398.5,
    minZeroLossPrice: 401.0,
    maxAllowedRupeeLoss: 650,
  });
  assert.ok(
    highPremiumSl >= 412,
    `expected rupee-aware ratchet >= 412 instead of stalling near 401, got ${highPremiumSl}`,
  );
});

test('computeTrailingStopLadder lifts stop to entry buyPrice only after +6.5% & +₹350 net peak (lets early rallies breathe)', () => {
  // Dec 23 NIFTY 25400 PE replay: buy=145.95, peak=152.50 (+4.49%, peakNet=+₹333) — stays at static SL to breathe
  const niftyEarly = computeTrailingStopLadder({
    staticStopLossPrice: 128.44,
    isMicroDeployedOpt: false,
    avgOptionAtr: 2.5,
    ltp: 151.0,
    buyPrice: 145.95,
    posNetPnL: 240,
    peakNetProfit: 333,
    peakGainPct: 4.49,
    peakLtp: 152.5,
    breakEvenWithBrokerage: 147.3,
    minZeroLossPrice: 148.5,
  });
  assert.equal(niftyEarly, 128.44, 'NIFTY 25400 PE should keep static SL below +6.5%/+₹350');

  // Dec 22 SENSEX 82700 PE replay: buy=399.80, peak=417.05 (+4.31%, peakNet=+₹262) — stays at static SL to breathe
  const sensexEarly = computeTrailingStopLadder({
    staticStopLossPrice: 351.82,
    isMicroDeployedOpt: false,
    avgOptionAtr: 6.0,
    ltp: 410.0,
    buyPrice: 399.8,
    posNetPnL: 120,
    peakNetProfit: 262,
    peakGainPct: 4.31,
    peakLtp: 417.05,
    breakEvenWithBrokerage: 404.1,
    minZeroLossPrice: 408.0,
  });
  assert.equal(sensexEarly, 351.82, 'SENSEX 82700 PE should keep static SL below +6.5%/+₹350');

  // Once it reaches +6.8% & +₹380 net (~0.58R on ₹650 risk), soft cost floor lifts SL to entry buyPrice
  const niftyCostFloor = computeTrailingStopLadder({
    staticStopLossPrice: 128.44,
    isMicroDeployedOpt: false,
    avgOptionAtr: 2.5,
    ltp: 154.5,
    buyPrice: 145.95,
    posNetPnL: 340,
    peakNetProfit: 380,
    peakGainPct: 6.8,
    peakLtp: 155.88,
    breakEvenWithBrokerage: 147.3,
    minZeroLossPrice: 148.5,
    maxAllowedRupeeLoss: 650,
  });
  assert.equal(niftyCostFloor, 145.95, 'NIFTY 25400 PE should lock soft cost floor at entry buyPrice after +6.8%/+0.58R');
});

test('computeTrailingStopLadder avoids premature Tier-0 breakeven+brokerage choke before +10.0% / +₹500', () => {
  // Dec 23 NIFTY 25550 CE replay: buy=107.50, peak=113.80 (+5.86%, peakNet=+₹322), breakeven+brok=108.86
  const early = computeTrailingStopLadder({
    staticStopLossPrice: 94.6,
    isMicroDeployedOpt: false,
    avgOptionAtr: 2.0,
    ltp: 112.0,
    buyPrice: 107.5,
    posNetPnL: 205,
    peakNetProfit: 322,
    peakGainPct: 5.86,
    peakLtp: 113.8,
    breakEvenWithBrokerage: 108.86,
    minZeroLossPrice: 109.5,
  });
  assert.equal(early, 94.6, 'should hold static SL (94.60) below +6.5% / +₹350');

  // At +7.2% / +₹390 net (~0.60R on ₹650 risk), holds entry cost floor instead of choking at breakeven+brokerage
  const costFloor = computeTrailingStopLadder({
    staticStopLossPrice: 94.6,
    isMicroDeployedOpt: false,
    avgOptionAtr: 2.0,
    ltp: 114.2,
    buyPrice: 107.5,
    posNetPnL: 340,
    peakNetProfit: 390,
    peakGainPct: 7.2,
    peakLtp: 115.24,
    breakEvenWithBrokerage: 108.86,
    minZeroLossPrice: 109.5,
    maxAllowedRupeeLoss: 650,
  });
  assert.equal(costFloor, 107.5, 'should hold entry cost floor (107.50) instead of choking at 108.86');

  // Once it reaches +10.2% / +₹520 net, Tier-0/1 breakeven+brokerage lock engages cleanly
  const locked = computeTrailingStopLadder({
    staticStopLossPrice: 94.6,
    isMicroDeployedOpt: false,
    avgOptionAtr: 2.0,
    ltp: 118.2,
    buyPrice: 107.5,
    posNetPnL: 495,
    peakNetProfit: 520,
    peakGainPct: 10.2,
    peakLtp: 118.5,
    breakEvenWithBrokerage: 108.86,
    minZeroLossPrice: 109.5,
    maxAllowedRupeeLoss: 650,
  });
  assert.ok(locked >= 109.5, `expected Tier-0/1 lock >= 109.50 at +10.2%, got ${locked}`);
});

test('computeTrailingStopLadder protects Dec 24 MIDCPNIFTY 14275 PE (+0.91R peak) at entry cost without choking BANKNIFTY 63300 PE (+6.3%)', () => {
  // Dec 24 MIDCPNIFTY 14275 PE: buy=98.60, peak=103.60 (+5.07%, peakNet=+₹1,641.68), maxAllowedRupeeLoss=1800
  const midcapSl = computeTrailingStopLadder({
    staticStopLossPrice: 93.7,
    isMicroDeployedOpt: false,
    avgOptionAtr: 2.0,
    ltp: 102.0,
    buyPrice: 98.6,
    posNetPnL: 1070,
    peakNetProfit: 1641.68,
    peakGainPct: 5.07,
    peakLtp: 103.6,
    breakEvenWithBrokerage: 99.02,
    minZeroLossPrice: 99.3,
    maxAllowedRupeeLoss: 1800,
  });
  assert.equal(midcapSl, 98.6, 'near-1R winner must lift SL to entry cost floor (₹98.60) instead of reversing to -₹1,808');

  // Dec 24 BANKNIFTY 63300 PE: buy=489.30, peak=520.10 (+6.30%, peakNet=+₹2,591.58), maxAllowedRupeeLoss=1800
  const bankniftySl = computeTrailingStopLadder({
    staticStopLossPrice: 469.3,
    isMicroDeployedOpt: false,
    avgOptionAtr: 10.0,
    ltp: 517.15,
    buyPrice: 489.3,
    posNetPnL: 2327,
    peakNetProfit: 2591.58,
    peakGainPct: 6.3,
    peakLtp: 520.1,
    breakEvenWithBrokerage: 491.29,
    minZeroLossPrice: 492.0,
    isPeakExhaustion: true,
    dynamicPeakPullbackPct: 2.5,
    maxAllowedRupeeLoss: 1800,
  });
  assert.equal(bankniftySl, 491.29, 'BANKNIFTY +6.3% (1.44R) must lock breakeven+brok (491.29) instead of premature 72% choke at 512.04');
});

test('computeTrailingStopLadder prevents 71-85s MIDCPNIFTY runner choke at +7.7% to +8.3% while keeping zero-loss protection', () => {
  // Dec 28 MIDCPNIFTY 14175 CE: buy=77.95, peak=84.45 (+8.34%, peakNet=+₹1,450), maxAllowedRupeeLoss=1800
  const midcapCeSl = computeTrailingStopLadder({
    staticStopLossPrice: 70.45,
    isMicroDeployedOpt: false,
    avgOptionAtr: 2.0,
    ltp: 82.0,
    buyPrice: 77.95,
    posNetPnL: 850,
    peakNetProfit: 1450,
    peakGainPct: 8.34,
    peakLtp: 84.45,
    breakEvenWithBrokerage: 78.45,
    minZeroLossPrice: 78.6,
    maxAllowedRupeeLoss: 1800,
  });
  assert.equal(midcapCeSl, 78.6, 'MIDCPNIFTY CE at +8.34% must hold loose zero-loss floor (78.60) instead of tight ratchet choke at 81.14');

  // Dec 28 MIDCPNIFTY 14175 PE: buy=75.15, peak=80.90 (+7.65%, peakNet=+₹1,266), maxAllowedRupeeLoss=1800
  const midcapPeSl = computeTrailingStopLadder({
    staticStopLossPrice: 67.65,
    isMicroDeployedOpt: false,
    avgOptionAtr: 2.0,
    ltp: 79.0,
    buyPrice: 75.15,
    posNetPnL: 800,
    peakNetProfit: 1266,
    peakGainPct: 7.65,
    peakLtp: 80.9,
    breakEvenWithBrokerage: 75.65,
    minZeroLossPrice: 75.78,
    maxAllowedRupeeLoss: 1800,
  });
  assert.equal(midcapPeSl, 75.78, 'MIDCPNIFTY PE at +7.65% must hold loose zero-loss floor (75.78) without tight ratchet');

  // Once it reaches +10.2%, tight profit ratchet engages to lock real runner gains
  const midcapLocked = computeTrailingStopLadder({
    staticStopLossPrice: 70.45,
    isMicroDeployedOpt: false,
    avgOptionAtr: 2.0,
    ltp: 85.9,
    buyPrice: 77.95,
    posNetPnL: 1800,
    peakNetProfit: 1800,
    peakGainPct: 10.2,
    peakLtp: 85.9,
    breakEvenWithBrokerage: 78.45,
    minZeroLossPrice: 78.6,
    maxAllowedRupeeLoss: 1800,
  });
  assert.ok(midcapLocked >= 81.0, `expected profit ratchet >= 81.0 at +10.2%, got ${midcapLocked}`);
});

