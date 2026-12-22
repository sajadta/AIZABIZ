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
