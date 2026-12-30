import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSelfLearningProfile,
  classifyPremiumBand,
  computeAizaQuantPulse,
  evaluateAizaEntryGate,
  lookupLearnedEdgeMultiplier,
} from '../services/quant/aizaQuantPulse';
import {
  computeOptimalPremiumRange,
  evaluateBestStrikeRadar,
} from '../services/quant/bestStrikeRadar';

test('buildSelfLearningProfile excludes [TEST EXIT] rows and computes real bucket stats', () => {
  const trades = [
    {
      symbol: 'NIFTY 25300 CE',
      buyPrice: 110,
      netRealizedPnL: 850,
      highestNetPnl: 1200,
      openTime: '2026-12-24T04:10:00.000Z',
      closeTime: '2026-12-24T04:30:00.000Z',
      exitReason: 'Target hit',
    },
    {
      symbol: 'NIFTY 25400 CE',
      buyPrice: 125,
      netRealizedPnL: 620,
      highestNetPnl: 900,
      openTime: '2026-12-24T04:20:00.000Z',
      closeTime: '2026-12-24T04:45:00.000Z',
      exitReason: 'Trailing SL lock',
    },
    {
      symbol: 'MIDCPNIFTY 14250 PE',
      buyPrice: 95,
      netRealizedPnL: -540,
      highestNetPnl: 150,
      openTime: '2026-12-24T08:30:00.000Z',
      closeTime: '2026-12-24T08:45:00.000Z',
      exitReason: 'SL hit',
    },
    {
      symbol: 'MIDCPNIFTY 14300 PE',
      buyPrice: 88,
      netRealizedPnL: -410,
      highestNetPnl: 120,
      openTime: '2026-12-24T08:50:00.000Z',
      closeTime: '2026-12-24T09:10:00.000Z',
      exitReason: 'SL hit',
    },
    {
      symbol: 'SENSEX 82000 CE',
      buyPrice: 200,
      netRealizedPnL: 9999,
      closeTime: '2026-12-24T09:15:00.000Z',
      exitReason: '[TEST EXIT] diagnostic',
    },
  ];

  const profile = buildSelfLearningProfile(trades, 'PAPER_TRADING');
  assert.equal(profile.sampleSize, 4);
  assert.equal(profile.wins, 2);
  assert.equal(profile.losses, 2);
  assert.equal(profile.winRatePct, 50);
  assert.equal(profile.totalNetPnL, 520);
  assert.equal(profile.bestIndex, 'NIFTY 50');
  assert.equal(profile.weakestIndex, 'MIDCPNIFTY');
  assert.equal(profile.calibrationVersion, 'AQP-v4.50');
  assert.equal(classifyPremiumBand(110), 'SWEET_60_160');

  const weightSum =
    profile.pillarWeights.trendStructure +
    profile.pillarWeights.momentumVelocity +
    profile.pillarWeights.institutionalFlow +
    profile.pillarWeights.trapShield +
    profile.pillarWeights.macroEdge;
  assert.ok(Math.abs(weightSum - 1) < 0.01);
});

test('computeAizaQuantPulse boosts aligned trend/flow/macro and penalizes conflict & traps', () => {
  const aligned = computeAizaQuantPulse({
    symbol: 'NIFTY 50',
    optionSide: 'CE',
    optionPremium: 115,
    supertrendSignal: 'BUY',
    ema9: 25320,
    ema21: 25280,
    ema50: 25200,
    price: 25330,
    tf5m: 'BULLISH',
    tf15m: 'BULLISH',
    tf30m: 'BULLISH',
    rsi: 64,
    macdHist: 12,
    prevMacdHist: 8,
    atr: 22,
    adx: 28,
    move1m: 14,
    move5m: 38,
    vwapPosition: 'ABOVE',
    rvol: 1.7,
    corporateHeavyweightScore: 45,
    oiBias: 'BULLISH',
    upperWickRatio: 0.1,
    lowerWickRatio: 0.2,
    eventRiskLevel: 'LOW',
    indiaVix: 13.2,
    macroScore: 45,
  });

  assert.equal(aligned.direction, 'STRONG_CE');
  assert.equal(aligned.regime, 'TRENDING');
  assert.equal(aligned.trapRisk, 'LOW');
  assert.equal(aligned.blockedByTrap, false);
  assert.ok(aligned.score > 50);
  assert.ok(aligned.alphaMultiplier > 1.05);

  const trapped = computeAizaQuantPulse({
    symbol: 'NIFTY 50',
    optionSide: 'CE',
    optionPremium: 115,
    supertrendSignal: 'BUY',
    ema9: 25320,
    ema21: 25280,
    price: 25330,
    tf5m: 'BULLISH',
    tf15m: 'BULLISH',
    rsi: 58,
    macdHist: 5,
    prevMacdHist: 6,
    atr: 20,
    adx: 13,
    vwapPosition: 'BELOW',
    corporateHeavyweightScore: -40,
    oiBias: 'BEARISH',
    upperWickRatio: 0.72,
    eventRiskLevel: 'HIGH',
    indiaVix: 25,
    macroScore: -50,
  });

  assert.equal(trapped.blockedByTrap, true);
  assert.equal(trapped.trapRisk, 'EXTREME');
  assert.ok(trapped.conflictPenalty >= 18);
  assert.equal(trapped.regime, 'HIGH_VIX_EVENT');
});

test('evaluateBestStrikeRadar selects capital-optimal high-ROI option and skips unaffordable strikes', () => {
  const optRange = computeOptimalPremiumRange(100000);
  assert.equal(optRange.label, '₹60–₹160');

  const trades = Array.from({ length: 10 }, (_, i) => ({
    symbol: i < 6 ? 'NIFTY 25300 CE' : 'MIDCPNIFTY 14200 PE',
    buyPrice: 120,
    netRealizedPnL: i < 6 ? 700 : -450,
    openTime: '2026-12-24T04:15:00.000Z',
    closeTime: '2026-12-24T04:40:00.000Z',
    exitReason: i < 6 ? 'Target hit' : 'SL hit',
  }));
  const profile = buildSelfLearningProfile(trades, 'PAPER_TRADING');
  assert.ok(lookupLearnedEdgeMultiplier(profile, 'NIFTY 50', 'CE', 120) > 1.0);
  assert.ok(lookupLearnedEdgeMultiplier(profile, 'MIDCPNIFTY', 'PE', 120) < 1.0);

  const radar = evaluateBestStrikeRadar({
    availableCapital: 100000,
    profile,
    candidates: [
      {
        symbol: 'NIFTY 50',
        optionSymbol: 'NIFTY 25300 CE',
        signalType: 'BUY',
        optionPrice: 125,
        lotSize: 65,
        quantity: 260,
        requiredCash: 32600,
        expectedNetProfit: 4800,
        absDelta: 0.54,
        theta: -9,
        bidAskSpreadPct: 0.25,
        pulseScore: 68,
      },
      {
        symbol: 'MIDCPNIFTY',
        optionSymbol: 'MIDCPNIFTY 14200 PE',
        signalType: 'BUY',
        optionPrice: 35,
        lotSize: 120,
        quantity: 240,
        requiredCash: 8500,
        expectedNetProfit: 650,
        absDelta: 0.24,
        theta: -7,
        bidAskSpreadPct: 1.4,
        pulseScore: -20,
      },
      {
        symbol: 'BANKNIFTY',
        optionSymbol: 'BANKNIFTY 54000 CE',
        signalType: 'BUY',
        optionPrice: 520,
        lotSize: 30,
        quantity: 240,
        requiredCash: 125000,
        expectedNetProfit: 12000,
        absDelta: 0.65,
      },
    ],
  });

  assert.equal(radar.rankedOpportunities.length, 2); // unaffordable BANKNIFTY skipped
  assert.equal(radar.bestPick?.optionSymbol, 'NIFTY 25300 CE');
  assert.equal(radar.bestPick?.isBestPick, true);
  assert.ok((radar.bestPick?.radarScore ?? 0) > (radar.rankedOpportunities[1]?.radarScore ?? 0));
});

test('evaluateAizaEntryGate blocks counter-pulse, weak-edge unconfirmed, and expensive low-conviction entries while boosting ₹60–₹160', () => {
  const weakPulse = {
    symbol: 'SENSEX',
    score: -24,
    direction: 'PE' as const,
    confidence: 52,
    regime: 'TRANSITION' as const,
    trapRisk: 'LOW' as const,
    conflictPenalty: 0,
    alphaMultiplier: 0.9,
    blockedByTrap: false,
    pillars: {
      trendStructure: -25,
      momentumVelocity: -20,
      institutionalFlow: -15,
      trapShieldPenalty: 0,
      macroLearnedEdge: -10,
    },
    learnedEdgeMultiplier: 0.85,
    summaryEn: 'PE',
    summaryMl: 'PE',
  };

  // Expensive ₹512 SENSEX PE without A+ pulse gets blocked
  const highPremBlocked = evaluateAizaEntryGate({
    pulse: weakPulse,
    optionSide: 'PE',
    optionPremium: 512,
    effectiveCapital: 100000,
    sampleSize: 49,
  });
  assert.equal(highPremBlocked.allowed, false);
  assert.match(highPremBlocked.reason, /High-premium/);

  // Weak learned edge (0.85x) without A+ conviction gets blocked even at ₹120
  const weakEdgeBlocked = evaluateAizaEntryGate({
    pulse: weakPulse,
    optionSide: 'PE',
    optionPremium: 120,
    effectiveCapital: 100000,
    sampleSize: 49,
  });
  assert.equal(weakEdgeBlocked.allowed, false);
  assert.match(weakEdgeBlocked.reason, /Weak learned edge/);

  // Counter-pulse CE blocked when pulse is bearish (-24)
  const counterBlocked = evaluateAizaEntryGate({
    pulse: weakPulse,
    optionSide: 'CE',
    optionPremium: 120,
    effectiveCapital: 100000,
    sampleSize: 49,
  });
  assert.equal(counterBlocked.allowed, false);
  assert.match(counterBlocked.reason, /Counter-pulse/);

  // Strong aligned NIFTY CE in ₹60–₹160 sweet spot passes with 1.12x multiplier
  const strongCe = {
    ...weakPulse,
    symbol: 'NIFTY 50',
    score: 54,
    direction: 'STRONG_CE' as const,
    confidence: 74,
    learnedEdgeMultiplier: 1.14,
  };
  const goodEntry = evaluateAizaEntryGate({
    pulse: strongCe,
    optionSide: 'CE',
    optionPremium: 128,
    effectiveCapital: 100000,
    sampleSize: 49,
  });
  assert.equal(goodEntry.allowed, true);
  assert.equal(goodEntry.premiumMultiplier, 1.12);

  // Seller-dominated bid/ask depth (<0.75x) blocked immediately at entry
  const sellerBlocked = evaluateAizaEntryGate({
    pulse: strongCe,
    optionSide: 'CE',
    optionPremium: 128,
    effectiveCapital: 100000,
    sampleSize: 49,
    bidAskRatio: 0.62,
  });
  assert.equal(sellerBlocked.allowed, false);
  assert.match(sellerBlocked.reason, /buyer depth/);

  // Midday chop (11:30 IST = 690 mins) blocks mediocre pulse (<28)
  const middayPulse = { ...strongCe, score: 22, confidence: 53, learnedEdgeMultiplier: 1.02 };
  const middayBlocked = evaluateAizaEntryGate({
    pulse: middayPulse,
    optionSide: 'CE',
    optionPremium: 128,
    effectiveCapital: 100000,
    sampleSize: 49,
    istMinutes: 690,
    bidAskRatio: 1.1,
  });
  assert.equal(middayBlocked.allowed, false);
  assert.match(middayBlocked.reason, /Midday\/late chop/);

  // Weak base index edge (MIDCPNIFTY 0.87x) blocked without A+ conviction even if combined edge > 0.88
  const weakIdxBlocked = evaluateAizaEntryGate({
    pulse: { ...strongCe, score: 29, confidence: 57, learnedEdgeMultiplier: 0.93 },
    optionSide: 'CE',
    optionPremium: 80,
    effectiveCapital: 100000,
    sampleSize: 49,
    istMinutes: 690,
    bidAskRatio: 1.2,
    indexEdgeMultiplier: 0.87,
  });
  assert.equal(weakIdxBlocked.allowed, false);
  assert.match(weakIdxBlocked.reason, /Weak learned edge/);

  // Spoofed/thin order book (e.g. Dec 24 NIFTY 25550 PE at 36.11x bid/ask) -> BLOCK
  const spoofBookBlocked = evaluateAizaEntryGate({
    pulse: strongCe,
    optionSide: 'CE',
    optionPremium: 120,
    effectiveCapital: 100000,
    sampleSize: 53,
    bidAskRatio: 36.11,
  });
  assert.equal(spoofBookBlocked.allowed, false);
  assert.match(spoofBookBlocked.reason, /skew/i);

  // Deep-ITM delta (>0.63) -> BLOCK
  const deepItmBlocked = evaluateAizaEntryGate({
    pulse: strongCe,
    optionSide: 'CE',
    optionPremium: 140,
    effectiveCapital: 100000,
    sampleSize: 53,
    bidAskRatio: 1.3,
    absDelta: 0.7,
  });
  assert.equal(deepItmBlocked.allowed, false);
  assert.match(deepItmBlocked.reason, /Delta/);

  // Daily brokerage churn guard: after 6 trades today, ordinary pulse is blocked, A+ pulse passes
  const churnBlocked = evaluateAizaEntryGate({
    pulse: { ...strongCe, score: 31, confidence: 58, learnedEdgeMultiplier: 1.02 },
    optionSide: 'CE',
    optionPremium: 120,
    effectiveCapital: 100000,
    sampleSize: 55,
    bidAskRatio: 1.3,
    absDelta: 0.5,
    todayClosedTradeCount: 6,
  });
  assert.equal(churnBlocked.allowed, false);
  assert.match(churnBlocked.reason, /churn guard/i);

  const churnAllowedAPlus = evaluateAizaEntryGate({
    pulse: { ...strongCe, score: 48, confidence: 68, trapRisk: 'LOW' as const },
    optionSide: 'CE',
    optionPremium: 120,
    effectiveCapital: 100000,
    sampleSize: 55,
    bidAskRatio: 1.3,
    absDelta: 0.5,
    todayClosedTradeCount: 6,
  });
  assert.equal(churnAllowedAPlus.allowed, true);
});
