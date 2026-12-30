import test from 'node:test';
import assert from 'node:assert/strict';
import { computeAdaptiveProfitLock } from '../services/bot/positionMonitor/optionExit/adaptiveProfitLock';
import { evaluateLivePositionParameters } from '../services/bot/positionMonitor/optionExit/liveParameterAnalysis';
import { evaluateAizaEntryGate, type AizaQuantPulseResult } from '../services/quant/aizaQuantPulse';
import type { LiveParameterAuditResult } from '../services/bot/positionMonitor/optionExit/liveParameterAnalysis';

const makeAudit = (
  regime: LiveParameterAuditResult['regime'],
  bidAskRatio = 1.0,
  ivChangePct = 0,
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
    delta: 0.5,
    gamma: 0.0014,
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
    nearOiWall: false,
  },
  updatedAt: '1:00:00 pm',
});

test('Dec 30 NIFTY 25150 PE (+7.20%, +₹1,058 net) keeps >=28% peak-net floor even with wide ATR', () => {
  const res = computeAdaptiveProfitLock({
    isMicroDeployedOpt: false,
    buyPrice: 125,
    ltp: 132.5,
    qty: 130,
    roundTripTax: 109.57,
    maxAllowedRupeeLoss: 1738,
    breakEvenWithBrokerage: 125.84,
    minZeroLossPrice: 126.12,
    avgOptionAtr: 5.0,
    peakLtp: 134,
    peakGainPct: 7.2,
    peakNetProfit: 1058.47,
    posNetPnL: 865.43,
    dropFromPeakPct: 1.12,
    isOptionClimaxReversal: false,
    isOption1mBreakingDown: false,
    isOption1mTrendIntact: true,
    has5mStructure: true,
    is5mTrendIntact: true,
    isUnderlyingParametersReversing: false,
    isUnderlying5mStillAligned: true,
    liveParameterAudit: makeAudit('STRONG_RALLY', 1.25, 2),
  });
  assert.equal(res.active, true);
  assert.equal(res.mode, 'GROWTH_SPACE');
  assert.ok(
    res.lockedProfitFloorRupees >= 290,
    `expected >=28% floor (~₹296 net) instead of ₹36, got ₹${res.lockedProfitFloorRupees}`,
  );
  assert.ok(res.lockFraction >= 0.27);
});

test('Dec 30 NIFTY 25200 PE (+4.33%, +₹499 net = 4.9x brokerage) arms COST_FLOOR on moderate caution (35–59% risk)', () => {
  const res = computeAdaptiveProfitLock({
    isMicroDeployedOpt: false,
    buyPrice: 214.75,
    ltp: 219.5,
    qty: 65,
    roundTripTax: 101.21,
    maxAllowedRupeeLoss: 1738,
    breakEvenWithBrokerage: 216.31,
    minZeroLossPrice: 216.78,
    avgOptionAtr: 4.0,
    peakLtp: 224.05,
    peakGainPct: 4.33,
    peakNetProfit: 499.49,
    posNetPnL: 207.54,
    dropFromPeakPct: 2.03,
    isOptionClimaxReversal: false,
    isOption1mBreakingDown: false,
    isOption1mTrendIntact: true,
    has5mStructure: true,
    is5mTrendIntact: true,
    isUnderlyingParametersReversing: true,
    isUnderlying5mStillAligned: false,
    liveParameterAudit: makeAudit('WALL_CAUTION', 0.62, -9),
  });
  assert.equal(res.active, true);
  assert.ok(
    res.dropProbabilityPct >= 35 && res.dropProbabilityPct < 60,
    `expected moderate caution 35..59%, got ${res.dropProbabilityPct}%`,
  );
  assert.equal(res.mode, 'COST_FLOOR');
  assert.equal(res.adaptiveStopLossPrice, 214.75);
});

test('Dec 30 SENSEX 82200 PE triple-confirmed breakdown holds on noise and exits early only when underlying reverses', () => {
  const baseInput = {
    pos: {
      buyPrice: 414.9,
      symbol: 'SENSEX 82200 PE',
      entryDelta: -0.5,
      entryIv: 20,
      entryBidAskRatio: 1.1,
    },
    ltp: 394.98, // -4.8%
    highestLtp: 418.7,
    pnlPercent: -4.8,
    tradeAgeSeconds: 95,
    isCallOption: false,
    isOption1mTrendIntact: false,
    isOptionClimaxReversal: false,
    isOption1mBreakingDown: true,
    has5mStructure: true,
    is5mTrendIntact: true,
    isSevereDrop: false,
    liveChainMetrics: {
      delta: -0.45,
      iv: 17.5, // -12.5% IV cooling
      bidAskRatio: 0.6, // Seller wall
      putWallStrike: 82000,
      underlyingLtp: 82250,
    },
  };

  // Underlying still bearish (+0.04% noise tick): hold through micro-dip for the rally
  const holdOnNoise = evaluateLivePositionParameters({
    ...baseInput,
    isUnderlyingParametersReversing: false,
  });
  assert.equal(holdOnNoise.regime, 'PARAMETER_REVERSAL');
  assert.equal(holdOnNoise.shouldEarlyReversalExit, false);

  // Underlying genuinely reversing: cut loss early at -4.8% instead of waiting for -10.5%
  const exitOnReversal = evaluateLivePositionParameters({
    ...baseInput,
    isUnderlyingParametersReversing: true,
  });
  assert.equal(exitOnReversal.regime, 'PARAMETER_REVERSAL');
  assert.equal(exitOnReversal.shouldEarlyReversalExit, true);
});

test('Brokerage churn guard tightens entry quality starting at 4 closed trades today', () => {
  const basePulse: AizaQuantPulseResult = {
    symbol: 'NIFTY 50',
    score: -30,
    direction: 'BEARISH',
    grade: 'B',
    confidence: 55,
    regime: 'TRENDING_BEAR',
    trapRisk: 'MEDIUM',
    blockedByTrap: false,
    positionSizeMultiplier: 1,
    learnedEdgeMultiplier: 1,
    reasons: [],
    pillars: {
      trendScore: -30,
      momentumScore: -25,
      volatilityScore: 10,
      breadthScore: -20,
      optionsFlowScore: -20,
    },
    updatedAt: '12:30:00 pm',
  } as unknown as AizaQuantPulseResult;

  const marginalAt4 = evaluateAizaEntryGate({
    pulse: basePulse,
    optionSide: 'PE',
    optionPremium: 120,
    effectiveCapital: 100000,
    sampleSize: 20,
    istMinutes: 750,
    todayClosedTradeCount: 4,
  });
  assert.equal(marginalAt4.allowed, false);

  const strongAt4 = evaluateAizaEntryGate({
    pulse: { ...basePulse, score: -36, confidence: 60 },
    optionSide: 'PE',
    optionPremium: 120,
    effectiveCapital: 100000,
    sampleSize: 20,
    istMinutes: 750,
    todayClosedTradeCount: 4,
  });
  assert.equal(strongAt4.allowed, true);
});
