import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateLivePositionParameters } from '../services/bot/positionMonitor/optionExit/liveParameterAnalysis';
import { decideOptionExit } from '../services/bot/positionMonitor/optionExit/decideExit';
import { botConfig } from '../state';

test('evaluateLivePositionParameters expands target on strong rally with buyer dominance and Δ acceleration', () => {
  const audit = evaluateLivePositionParameters({
    pos: {
      buyPrice: 100,
      symbol: 'NIFTY 25000 CE',
      entryDelta: 0.48,
      entryIv: 15,
      entryBidAskRatio: 1.1,
    },
    ltp: 112,
    highestLtp: 112,
    pnlPercent: 12,
    tradeAgeSeconds: 140,
    isCallOption: true,
    isUnderlyingParametersReversing: false,
    isOption1mTrendIntact: true,
    isOptionClimaxReversal: false,
    isOption1mBreakingDown: false,
    liveChainMetrics: {
      delta: 0.57,
      gamma: 0.0018,
      theta: -7,
      iv: 16.5,
      oi: 120000,
      oiChange: -5000,
      volume: 45000,
      bidAskRatio: 1.45,
      callWallStrike: 25400,
      putWallStrike: 24800,
      underlyingLtp: 25040,
    },
  });

  assert.equal(audit.regime, 'STRONG_RALLY');
  assert.equal(audit.shouldExpandTarget, true);
  assert.equal(audit.targetExpansionMult, 1.12);
  assert.equal(audit.shouldEarlyReversalExit, false);
});

test('evaluateLivePositionParameters tightens SL near OI wall caution', () => {
  const audit = evaluateLivePositionParameters({
    pos: {
      buyPrice: 100,
      symbol: 'NIFTY 25000 CE',
      entryDelta: 0.5,
      entryIv: 16,
    },
    ltp: 114,
    highestLtp: 115,
    pnlPercent: 14,
    tradeAgeSeconds: 180,
    isCallOption: true,
    isUnderlyingParametersReversing: false,
    isOption1mTrendIntact: true,
    isOptionClimaxReversal: false,
    isOption1mBreakingDown: false,
    liveChainMetrics: {
      delta: 0.52,
      iv: 16,
      bidAskRatio: 1.05,
      callWallStrike: 25050,
      underlyingLtp: 25015,
    },
  });

  assert.equal(audit.regime, 'WALL_CAUTION');
  assert.equal(audit.metrics.nearOiWall, true);
  assert.equal(audit.shouldTightenSl, true);
  assert.equal(audit.slTightenFactor, 0.975);
});

test('evaluateLivePositionParameters triggers early reversal exit when IV crushes, seller wall forms, and trend breaks', () => {
  const audit = evaluateLivePositionParameters({
    pos: {
      buyPrice: 100,
      symbol: 'NIFTY 25000 CE',
      entryDelta: 0.48,
      entryIv: 20,
      entryBidAskRatio: 1.2,
    },
    ltp: 94,
    highestLtp: 101,
    pnlPercent: -6,
    tradeAgeSeconds: 95,
    isCallOption: true,
    isUnderlyingParametersReversing: true,
    isOption1mTrendIntact: false,
    isOptionClimaxReversal: true,
    isOption1mBreakingDown: true,
    liveChainMetrics: {
      delta: 0.38,
      iv: 14.5, // -27.5% IV drop
      bidAskRatio: 0.52, // Heavy seller wall
      callWallStrike: 25020,
      underlyingLtp: 24995,
    },
  });

  assert.equal(audit.regime, 'PARAMETER_REVERSAL');
  assert.equal(audit.shouldTightenSl, true);
  assert.equal(audit.shouldEarlyReversalExit, true);
});

test('decideOptionExit expands dynamic target and attaches liveParameterAudit on strong rally', async () => {
  botConfig.trailingStopLoss = true;
  const pos: any = {
    id: 'POS_RALLY_EXPAND',
    openedAtMs: Date.now() - 120_000,
    symbol: 'NIFTY 25000 CE',
    instrumentKey: 'NSE_FO|RALLY_TEST',
    quantity: 75,
    buyPrice: 100,
    currentLTP: 118,
    highestLTP: 118,
    target: 125,
    type: 'BUY',
    mode: 'PAPER_TRADING',
    isOption: true,
    entryIv: 15,
  };

  const dec = await decideOptionExit({
    pos,
    isEodSquareOff: false,
    isBtstHoldRecommended: false,
    latestUnderlyingSig: undefined,
    openedMs: pos.openedAtMs,
    optCandlesActive: [
      ['2026-12-09T10:20:00+05:30', 112, 119, 111, 118, 1200],
      ['2026-12-09T10:19:00+05:30', 106, 113, 105, 112, 1100],
    ],
    liveChainMetrics: {
      delta: 0.58,
      gamma: 0.0019,
      iv: 16.5,
      bidAskRatio: 1.5,
      callWallStrike: 25500,
      underlyingLtp: 25050,
    },
  });

  assert.equal(dec.shouldSell, false);
  assert.equal(pos.liveParameterAudit?.regime, 'STRONG_RALLY');
  assert.ok(
    pos.target > 125,
    `expected target to expand past 125 during strong rally, got ${pos.target}`,
  );
});

test('evaluateLivePositionParameters does not trigger premature theta WALL_CAUTION during first 2 minutes', () => {
  const freshTrade = evaluateLivePositionParameters({
    pos: {
      buyPrice: 60,
      symbol: 'NIFTY 25400 PE',
      entryDelta: -0.42,
      entryIv: 18,
      entryBidAskRatio: 1.0,
    },
    ltp: 60.5,
    highestLtp: 61.0,
    pnlPercent: 0.8,
    tradeAgeSeconds: 25,
    isCallOption: false,
    isUnderlyingParametersReversing: false,
    isOption1mTrendIntact: true,
    isOptionClimaxReversal: false,
    isOption1mBreakingDown: false,
    liveChainMetrics: {
      delta: -0.42,
      theta: -25,
      iv: 18,
      bidAskRatio: 1.0,
    },
  });
  assert.equal(freshTrade.regime, 'STEADY_HOLD');
  assert.equal(freshTrade.shouldTightenSl, false);
});

test('evaluateLivePositionParameters keeps 6.5% room on lone IV -9% cooling but tightens on multi-signal exhaustion', () => {
  // Single early warning (IV -9.5% only, trend intact) -> caution with 6.5% room, no target expansion
  const loneIvDrop = evaluateLivePositionParameters({
    pos: {
      buyPrice: 200,
      symbol: 'NIFTY 25500 CE',
      entryDelta: 0.5,
      entryIv: 20,
      entryVolume: 100000,
      entryOi: 50000,
    },
    ltp: 222,
    highestLtp: 223,
    pnlPercent: 11,
    tradeAgeSeconds: 200,
    isCallOption: true,
    isUnderlyingParametersReversing: false,
    isOption1mTrendIntact: true,
    isOptionClimaxReversal: false,
    isOption1mBreakingDown: false,
    liveChainMetrics: {
      delta: 0.53,
      iv: 18.1, // -9.5%
      volume: 120000, // healthy +20% cumulative volume growth
      oi: 51000, // +2% only
      bidAskRatio: 1.2,
      callWallStrike: 26000,
      underlyingLtp: 25520,
    },
  });
  assert.equal(loneIvDrop.regime, 'WALL_CAUTION');
  assert.equal(loneIvDrop.shouldExpandTarget, false);
  assert.equal(loneIvDrop.slTightenFactor, 0.935);

  // Combined Volume exhaustion + Fresh OI writing (+12% OI while off peak) + IV -9.5% cooling -> tight 0.975 lock
  const multiExhaustion = evaluateLivePositionParameters({
    pos: {
      buyPrice: 200,
      symbol: 'NIFTY 25500 CE',
      entryDelta: 0.5,
      entryIv: 20,
      entryVolume: 100000,
      entryOi: 50000,
    },
    ltp: 219,
    highestLtp: 225, // -2.7% pullback off peak
    pnlPercent: 9.5,
    tradeAgeSeconds: 240,
    isCallOption: true,
    isUnderlyingParametersReversing: false,
    isOption1mTrendIntact: true,
    isOptionClimaxReversal: false,
    isOption1mBreakingDown: false,
    liveChainMetrics: {
      delta: 0.51,
      iv: 18.1, // -9.5%
      volume: 100800, // only +0.8% growth in 4 minutes -> volume exhaustion
      oi: 56000, // +12% fresh OI writing while stalling off peak
      bidAskRatio: 1.0,
      callWallStrike: 26000,
      underlyingLtp: 25515,
    },
  });
  assert.equal(multiExhaustion.regime, 'WALL_CAUTION');
  assert.equal(multiExhaustion.shouldTightenSl, true);
  assert.equal(multiExhaustion.slTightenFactor, 0.975);
});

test('evaluateLivePositionParameters blocks early reversal exit on mild -5% dip while 5m structure is intact, allows on severe drop or broken 5m', () => {
  const shared = {
    pos: {
      buyPrice: 100,
      symbol: 'NIFTY 25000 CE',
      entryDelta: 0.48,
      entryIv: 20,
      entryBidAskRatio: 1.2,
    },
    highestLtp: 101,
    tradeAgeSeconds: 110,
    isCallOption: true,
    isUnderlyingParametersReversing: true,
    isOption1mTrendIntact: true,
    isOptionClimaxReversal: false,
    isOption1mBreakingDown: false,
    has5mStructure: true,
    liveChainMetrics: {
      delta: 0.4,
      iv: 18.0, // -10% cooling
      bidAskRatio: 0.55, // Seller wall
      callWallStrike: 25020,
      underlyingLtp: 24995,
    },
  };

  // Mild -5% dip with 5m structure still intact -> do NOT early-exit
  const holdIntact5m = evaluateLivePositionParameters({
    ...shared,
    ltp: 95,
    pnlPercent: -5,
    is5mTrendIntact: true,
    isSevereDrop: false,
  });
  assert.equal(holdIntact5m.shouldEarlyReversalExit, false);

  // Broken 5m structure at -5% -> allow early exit
  const exitBroken5m = evaluateLivePositionParameters({
    ...shared,
    ltp: 95,
    pnlPercent: -5,
    is5mTrendIntact: false,
    isOption1mTrendIntact: false,
    isSevereDrop: false,
  });
  assert.equal(exitBroken5m.shouldEarlyReversalExit, true);

  // Severe -9% drop -> allow early exit immediately even if 5m bar hasn't closed red
  const exitSevere = evaluateLivePositionParameters({
    ...shared,
    ltp: 91,
    pnlPercent: -9,
    is5mTrendIntact: true,
    isSevereDrop: true,
  });
  assert.equal(exitSevere.shouldEarlyReversalExit, true);
});

test('evaluateLivePositionParameters does not early-exit on solo order-book seller flicker while trend stays intact', () => {
  const flicker = evaluateLivePositionParameters({
    pos: {
      buyPrice: 395,
      symbol: 'SENSEX 82800 CE',
      entryDelta: 0.47,
      entryIv: 14.2,
      entryBidAskRatio: 1.0,
    },
    ltp: 377.8,
    highestLtp: 404.15,
    pnlPercent: -4.35,
    tradeAgeSeconds: 167,
    isCallOption: true,
    isUnderlyingParametersReversing: false,
    isOption1mTrendIntact: true,
    isOptionClimaxReversal: false,
    isOption1mBreakingDown: false,
    liveChainMetrics: {
      delta: 0.44,
      iv: 14.0,
      bidAskRatio: 0.25, // solo snapshot flicker
      callWallStrike: 83200,
      underlyingLtp: 82780,
    },
  });
  assert.equal(flicker.shouldEarlyReversalExit, false);
});

test('evaluateLivePositionParameters prevents Dec 28 T12 MIDCPNIFTY 14200 CE (-8.25%) shakeout while 5m structure stays intact', () => {
  const t12Dip = evaluateLivePositionParameters({
    pos: {
      buyPrice: 66.05,
      symbol: 'MIDCPNIFTY 14200 CE',
      entryDelta: 0.48,
      entryIv: 16.5,
      entryBidAskRatio: 1.0,
    },
    ltp: 60.6,
    highestLtp: 67.95,
    pnlPercent: -8.25,
    tradeAgeSeconds: 590,
    isCallOption: true,
    isUnderlyingParametersReversing: true,
    isOption1mTrendIntact: true,
    isOptionClimaxReversal: false,
    isOption1mBreakingDown: false,
    has5mStructure: true,
    is5mTrendIntact: true,
    isSevereDrop: false,
    liveChainMetrics: {
      delta: 0.41,
      iv: 16.3, // no IV crush
      bidAskRatio: 0.5, // seller wall
      callWallStrike: 14250,
      underlyingLtp: 14195,
    },
  });
  assert.equal(t12Dip.shouldEarlyReversalExit, false);
});
