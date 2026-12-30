import test from 'node:test';
import assert from 'node:assert/strict';
import { computeAdaptiveProfitLock } from '../services/bot/positionMonitor/optionExit/adaptiveProfitLock';
import type { LiveParameterAuditResult } from '../services/bot/positionMonitor/optionExit/liveParameterAnalysis';

const makeAudit = (
  regime: LiveParameterAuditResult['regime'],
  bidAskRatio = 1.0,
  ivChangePct = 0,
  nearOiWall = false,
): LiveParameterAuditResult => ({
  regime,
  regimeMl: regime,
  shouldExpandTarget: regime === 'STRONG_RALLY',
  targetExpansionMult: 1.1,
  shouldTightenSl: regime === 'PARAMETER_REVERSAL' || regime === 'WALL_CAUTION',
  slTightenFactor: 0.975,
  shouldEarlyReversalExit: false,
  reasonEn: regime,
  reasonMl: regime,
  metrics: {
    delta: 0.55,
    gamma: 0.0015,
    theta: -8,
    iv: 16,
    ivChangePct,
    oi: 100000,
    oiChange: 1000,
    volume: 500000,
    bidAskRatio,
    callWallStrike: 25400,
    putWallStrike: 25000,
    underlyingLtp: 25200,
    nearOiWall,
  },
  updatedAt: '12:00:00 pm',
});

// Example profit fixture on a ₹1L account (1R max risk = ₹1,800; 120 qty, buy ₹100, peak ₹105.80 -> +₹600 net = 0.33R)
const base600 = {
  isMicroDeployedOpt: false,
  buyPrice: 100,
  ltp: 105.8,
  qty: 120,
  roundTripTax: 96,
  maxAllowedRupeeLoss: 1800,
  breakEvenWithBrokerage: 100.8,
  minZeroLossPrice: 101.04,
  avgOptionAtr: 2.0,
  peakLtp: 105.8,
  peakGainPct: 5.8,
  peakNetProfit: 600,
  posNetPnL: 600,
  dropFromPeakPct: 0,
  isOptionClimaxReversal: false,
  isOption1mBreakingDown: false,
  isOption1mTrendIntact: true,
  has5mStructure: true,
  is5mTrendIntact: true,
  isUnderlyingParametersReversing: false,
  isUnderlying5mStillAligned: true,
  isUnderlyingAtExtremeExhaustion: false,
  liveParameterAudit: makeAudit('STRONG_RALLY', 1.35, 3),
};

test('computeAdaptiveProfitLock gives full growth space below 0.50R when uptrend & parameters remain strong', () => {
  const res = computeAdaptiveProfitLock(base600);
  assert.equal(res.active, true);
  assert.equal(res.mode, 'GROWTH_SPACE');
  assert.ok(res.dropProbabilityPct < 35, `expected low drop risk, got ${res.dropProbabilityPct}`);
  assert.equal(res.adaptiveStopLossPrice, base600.minZeroLossPrice);
});

test('computeAdaptiveProfitLock lifts GROWTH_SPACE soft floor to 22% on T11 FINNIFTY 28200 CE (+₹913 / 0.51R)', () => {
  const res = computeAdaptiveProfitLock({
    isMicroDeployedOpt: false,
    buyPrice: 182.75,
    ltp: 190.5,
    qty: 120,
    roundTripTax: 123,
    maxAllowedRupeeLoss: 1800,
    breakEvenWithBrokerage: 183.78,
    minZeroLossPrice: 184.1,
    avgOptionAtr: 2.8,
    peakLtp: 191.4,
    peakGainPct: 4.73,
    peakNetProfit: 913,
    posNetPnL: 807,
    dropFromPeakPct: 0.47,
    isOptionClimaxReversal: false,
    isOption1mBreakingDown: false,
    isOption1mTrendIntact: true,
    has5mStructure: true,
    is5mTrendIntact: true,
    isUnderlyingParametersReversing: false,
    isUnderlying5mStillAligned: true,
    liveParameterAudit: makeAudit('STRONG_RALLY', 1.2, 2),
  });
  assert.equal(res.active, true);
  assert.equal(res.mode, 'GROWTH_SPACE');
  assert.equal(res.lockFraction, 0.22);
  assert.ok(
    res.lockedProfitFloorRupees >= 195 && res.lockedProfitFloorRupees <= 210,
    `expected ~22% soft floor (~₹201 net) instead of ₹39, got ₹${res.lockedProfitFloorRupees}`,
  );
});

test('computeAdaptiveProfitLock hugs SL close to ₹600 when candles/direction/parameters turn bearish', () => {
  const res = computeAdaptiveProfitLock({
    ...base600,
    ltp: 105.2,
    posNetPnL: 528,
    dropFromPeakPct: 0.6,
    isOptionClimaxReversal: true,
    isOption1mTrendIntact: false,
    is5mTrendIntact: false,
    isUnderlyingParametersReversing: true,
    isUnderlying5mStillAligned: false,
    liveParameterAudit: makeAudit('PARAMETER_REVERSAL', 0.48, -12, true),
  });
  assert.equal(res.active, true);
  assert.equal(res.mode, 'TIGHT_LOCK');
  assert.ok(res.dropProbabilityPct >= 75, `expected high drop risk >=75, got ${res.dropProbabilityPct}`);
  assert.ok(
    res.lockedProfitFloorRupees >= 430 && res.lockedProfitFloorRupees <= 510,
    `expected SL locked near ₹600 (~₹432–₹492 net), got ₹${res.lockedProfitFloorRupees}`,
  );
});

test('computeAdaptiveProfitLock protects ~45% of ₹600 on mixed/caution signals', () => {
  const res = computeAdaptiveProfitLock({
    ...base600,
    ltp: 104.2,
    posNetPnL: 408,
    dropFromPeakPct: 1.5,
    isOptionClimaxReversal: true,
    isUnderlyingParametersReversing: true,
    isUnderlying5mStillAligned: false,
    liveParameterAudit: makeAudit('WALL_CAUTION', 0.9, -4, true),
  });
  assert.equal(res.active, true);
  assert.equal(res.mode, 'BALANCED_PROTECT');
  assert.ok(
    res.dropProbabilityPct >= 35 && res.dropProbabilityPct < 60,
    `expected balanced drop risk in [35,60), got ${res.dropProbabilityPct}`,
  );
  assert.ok(
    res.lockedProfitFloorRupees >= 240 && res.lockedProfitFloorRupees <= 300,
    `expected ~45% lock (~₹270 net), got ₹${res.lockedProfitFloorRupees}`,
  );
});

test('computeAdaptiveProfitLock prevents Dec 28 MIDCPNIFTY 14225 CE (+₹907 -> -₹1,869) profit-to-loss reversal', () => {
  const res = computeAdaptiveProfitLock({
    isMicroDeployedOpt: false,
    buyPrice: 70.25,
    ltp: 73.5,
    qty: 240,
    roundTripTax: 107,
    breakEvenWithBrokerage: 70.7,
    minZeroLossPrice: 70.85,
    avgOptionAtr: 1.8,
    peakLtp: 74.5,
    peakGainPct: 6.05,
    peakNetProfit: 907,
    posNetPnL: 673,
    dropFromPeakPct: 1.34,
    isOptionClimaxReversal: false,
    isOption1mBreakingDown: false,
    isOption1mTrendIntact: true,
    isUnderlyingParametersReversing: false,
    liveParameterAudit: makeAudit('STEADY_HOLD', 0.72, 0),
  });
  assert.equal(res.active, true);
  assert.ok(
    res.adaptiveStopLossPrice >= 70.85,
    `MIDCPNIFTY 14225 CE (+₹907 peak) must lift SL >= zero-loss ₹70.85 instead of falling to -₹1,869, got ${res.adaptiveStopLossPrice}`,
  );
});

test('computeAdaptiveProfitLock scales dynamically across ₹5k, ₹1L, and ₹5L accounts with no fixed ₹600 trigger', () => {
  // Small ₹5k account: ₹180 profit IS a big milestone (~0.6R) -> activates and locks tightly on reversal
  const microTrade = computeAdaptiveProfitLock({
    isMicroDeployedOpt: true,
    buyPrice: 30,
    ltp: 32.0,
    qty: 100,
    roundTripTax: 30,
    maxAllowedRupeeLoss: 300,
    breakEvenWithBrokerage: 30.3,
    minZeroLossPrice: 30.4,
    avgOptionAtr: 0.7,
    peakLtp: 32.1,
    peakGainPct: 7.0,
    peakNetProfit: 180,
    posNetPnL: 170,
    dropFromPeakPct: 0.3,
    isOptionClimaxReversal: true,
    isOption1mBreakingDown: true,
    isOption1mTrendIntact: false,
    isUnderlyingParametersReversing: true,
    liveParameterAudit: makeAudit('PARAMETER_REVERSAL', 0.5, -12, true),
  });
  assert.equal(microTrade.active, true);
  assert.equal(microTrade.mode, 'TIGHT_LOCK');
  assert.ok(microTrade.lockedProfitFloorRupees >= 120, `expected micro lock near ₹180, got ₹${microTrade.lockedProfitFloorRupees}`);

  // Large ₹5L account: ₹600 profit is only 0.6% / 0.075R noise -> stays INACTIVE (no premature choke!)
  const largeTradeSmallNoise = computeAdaptiveProfitLock({
    isMicroDeployedOpt: false,
    buyPrice: 100,
    ltp: 100.85,
    qty: 1000,
    roundTripTax: 250,
    maxAllowedRupeeLoss: 8000,
    breakEvenWithBrokerage: 100.25,
    minZeroLossPrice: 100.35,
    avgOptionAtr: 2.0,
    peakLtp: 100.85,
    peakGainPct: 0.85,
    peakNetProfit: 600,
    posNetPnL: 600,
    dropFromPeakPct: 0,
    isOptionClimaxReversal: false,
    isOption1mBreakingDown: false,
    isOption1mTrendIntact: true,
    isUnderlyingParametersReversing: false,
    liveParameterAudit: makeAudit('STRONG_RALLY', 1.3, 2),
  });
  assert.equal(largeTradeSmallNoise.active, false);

  // Same ₹5L account at +₹4,750 profit (+5.0%) with reversal -> activates and locks ~₹3,400–₹4,100!
  const largeTradeRealProfit = computeAdaptiveProfitLock({
    isMicroDeployedOpt: false,
    buyPrice: 100,
    ltp: 104.8,
    qty: 1000,
    roundTripTax: 250,
    maxAllowedRupeeLoss: 8000,
    breakEvenWithBrokerage: 100.25,
    minZeroLossPrice: 100.35,
    avgOptionAtr: 2.0,
    peakLtp: 105.0,
    peakGainPct: 5.0,
    peakNetProfit: 4750,
    posNetPnL: 4550,
    dropFromPeakPct: 0.2,
    isOptionClimaxReversal: true,
    isOption1mBreakingDown: true,
    isOption1mTrendIntact: false,
    isUnderlyingParametersReversing: true,
    liveParameterAudit: makeAudit('PARAMETER_REVERSAL', 0.48, -14, true),
  });
  assert.equal(largeTradeRealProfit.active, true);
  assert.equal(largeTradeRealProfit.mode, 'TIGHT_LOCK');
  assert.ok(
    largeTradeRealProfit.lockedProfitFloorRupees >= 3400,
    `expected large account lock near ₹4,750 peak, got ₹${largeTradeRealProfit.lockedProfitFloorRupees}`,
  );
});

test('computeAdaptiveProfitLock adjusts dynamically to live IV, OI, Volume, Delta, and Theta even before candle breakdown', () => {
  // Deteriorating live option-chain parameters (IV drop, Volume exhaustion, Adverse OI writing, Theta decay)
  const weakParamsAudit = {
    ...makeAudit('WALL_CAUTION', 0.6, -12, false),
    metrics: {
      ...makeAudit('WALL_CAUTION', 0.6, -12, false).metrics,
      delta: 0.42,
      volumeExhausting: true,
      volumeGainPct: 0.4,
      oiAdverseBuildup: true,
      oiChangePctSinceEntry: 14.5,
      ivExpanding: false,
      thetaDecayHeavy: true,
    },
  };
  const tightened = computeAdaptiveProfitLock({
    ...base600,
    ltp: 105.6,
    posNetPnL: 576,
    peakNetProfit: 600,
    dropFromPeakPct: 0.2,
    isOption1mTrendIntact: true,
    is5mTrendIntact: true,
    isOption1mBreakingDown: false,
    isOptionClimaxReversal: false,
    isUnderlyingParametersReversing: false,
    isUnderlying5mStillAligned: true,
    liveParameterAudit: weakParamsAudit,
  });
  assert.equal(tightened.active, true);
  assert.equal(tightened.mode, 'TIGHT_LOCK');
  assert.ok(
    tightened.dropProbabilityPct >= 60,
    `expected IV/OI/Volume/Theta deterioration to push drop risk >=60, got ${tightened.dropProbabilityPct}`,
  );
  assert.ok(
    tightened.lockedProfitFloorRupees >= 430,
    `expected SL locked tight near peak on IV/OI/Volume deterioration, got ₹${tightened.lockedProfitFloorRupees}`,
  );
  assert.ok(Number(tightened.analyzedAtMs || 0) > 0);

  // Expanding IV + surging volume + strong delta -> stays in GROWTH_SPACE
  const strongParamsAudit = {
    ...makeAudit('STRONG_RALLY', 1.4, 8, false),
    metrics: {
      ...makeAudit('STRONG_RALLY', 1.4, 8, false).metrics,
      delta: 0.58,
      volumeExhausting: false,
      volumeGainPct: 28,
      oiAdverseBuildup: false,
      ivExpanding: true,
      thetaDecayHeavy: false,
    },
  };
  const spacious = computeAdaptiveProfitLock({
    ...base600,
    liveParameterAudit: strongParamsAudit,
  });
  assert.equal(spacious.mode, 'GROWTH_SPACE');
  assert.ok(spacious.dropProbabilityPct < 35);
  assert.ok(Number(spacious.analyzedAtMs || 0) > 0);
});

test('computeAdaptiveProfitLock gives volatile Dec 29 SENSEX 82500 PE >= 1.6x ATR breathing room to survive ₹389.10 wick while staying zero-loss', () => {
  const res = computeAdaptiveProfitLock({
    isMicroDeployedOpt: false,
    buyPrice: 382.45,
    ltp: 402.05,
    qty: 40,
    roundTripTax: 96.47,
    maxAllowedRupeeLoss: 1700,
    breakEvenWithBrokerage: 384.86,
    minZeroLossPrice: 385.59,
    avgOptionAtr: 13.3,
    peakLtp: 407.15,
    peakGainPct: 6.46,
    peakNetProfit: 890.45,
    posNetPnL: 687.53,
    dropFromPeakPct: 1.25,
    isOptionClimaxReversal: false,
    isOption1mBreakingDown: false,
    isOption1mTrendIntact: true,
    has5mStructure: true,
    is5mTrendIntact: true,
    isUnderlyingParametersReversing: false,
    isUnderlying5mStillAligned: true,
    isUnderlyingAtExtremeExhaustion: false,
    liveParameterAudit: makeAudit('STRONG_RALLY', 1.2, 2, false),
  });
  assert.equal(res.active, true);
  assert.equal(res.mode, 'GROWTH_SPACE');
  assert.ok(
    res.adaptiveStopLossPrice >= 385.59 && res.adaptiveStopLossPrice < 389.1,
    `expected zero-loss SL safely below 11:18 wick (₹389.10) instead of ₹389.79, got ${res.adaptiveStopLossPrice}`,
  );
  assert.ok(
    res.lockFraction < 0.22,
    `expected ATR-capped lockFraction < 0.22 to match actual floor, got ${res.lockFraction}`,
  );
});
