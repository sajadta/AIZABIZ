import test from 'node:test';
import assert from 'node:assert/strict';
import type { CandleData } from '../../src/types';
import { getCapitalTierOptionConstraints } from '../lib/optionTradeRules';
import { evaluateCandidateCosting } from '../services/bot/entryScan/candidateCosting';
import { resolveUnderlyingSpotLtp } from '../services/bot/positionMonitor/optionExit';
import { applyCoreScoring } from '../../src/utils/indicators/signals/coreScoring';
import { applyOptionLayer } from '../../src/utils/indicators/signals/optionLayer';
import { applyLevelConfluence } from '../../src/utils/indicators/signals/levelConfluence';
import { buildMtfTrend } from '../../src/utils/indicators/signals/mtfTrend';
import { buildOptionPremiumPlan } from '../../src/utils/indicators/signals/optionPremiumPlan';
import {
  buildTargetForecast,
  computeBoundedRunwayPoints,
} from '../../src/utils/indicators/signals/targetForecast';

test('resolveUnderlyingSpotLtp ignores option premium (320) on reanalyzed signals and resolves real index spot', () => {
  const optionReanalyzedSignal = {
    instrumentKey: 'BSE_FO|824699',
    underlyingInstrumentKey: 'BSE_INDEX|SENSEX',
    price: 320,
    recommendedOptionStrike: {
      strikePrice: 84000,
      optionType: 'CE',
      ltp: 320,
      underlyingSpot: 83680,
    },
    institutionalQuantAnalysis: {
      underlyingSpotLtp: 83680,
    },
  };

  assert.equal(
    resolveUnderlyingSpotLtp('BSE_INDEX|SENSEX', optionReanalyzedSignal),
    83680,
    'Must read underlyingSpot instead of option price 320',
  );

  assert.equal(
    resolveUnderlyingSpotLtp('BSE_INDEX|SENSEX', optionReanalyzedSignal, {
      'BSE_INDEX|SENSEX': { last_price: 83745 },
    }),
    83745,
    'Live index quote in liveQuotesMap must take priority',
  );

  assert.equal(
    resolveUnderlyingSpotLtp('BSE_INDEX|SENSEX', {
      instrumentKey: 'BSE_FO|824699',
      price: 111.55,
    }),
    0,
    'Option-keyed signal without spot fields must never return option premium as index LTP',
  );
});

test('computeBoundedRunwayPoints, buildTargetForecast & buildOptionPremiumPlan prevent 2500-pt multi-day wall target inflation and inverted mins', () => {
  // Reproduces SENSEX 81900 PE archive bug: spot 83500, nearestSupport 81000 (2500 pts away), atr14 = 27
  const runway = computeBoundedRunwayPoints({
    isBullish: false,
    atr14: 27,
    currentLtp: 83500,
    nearestResistance: 84000,
    nearestSupport: 81000,
  });
  assert.ok(runway <= 460 && runway >= 48, `Expected bounded intraday runway, got ${runway}`);

  const forecast = buildTargetForecast({
    isBullish: false,
    atr14: 27,
    nearestResistance: 84000,
    nearestSupport: 81000,
    optEntry: 140.35,
    optT1: 185,
    currentLtp: 83500,
    delta: 0.45,
    gamma: 0.0008,
    lotSize: 20,
  });
  assert.ok(
    forecast.estimatedMaxOptionPrice < 400,
    `Forecast max option price must be realistic (<400), got ${forecast.estimatedMaxOptionPrice}`,
  );
  const [lowStr, highStr] = forecast.estimatedMinutesToTarget.replace(' mins', '').split('–');
  assert.ok(
    Number(lowStr) < Number(highStr),
    `Time-to-target low must always be < high, got ${forecast.estimatedMinutesToTarget}`,
  );

  const plan = buildOptionPremiumPlan({
    optSymbol: 'SENSEX 83400 PE',
    indexPrefix: 'SENSEX',
    isBullish: false,
    atr14: 27,
    currentLtp: 83500,
    nearestSupport: 81000,
    nearestResistance: 84000,
    realOptionPrice: 140.35,
    optionMetrics: {
      strikePrice: 83400,
      optionType: 'PE',
      ltp: 140.35,
      expiry: '2026-12-17',
      lotSize: 20,
      delta: -0.42,
      theta: -14,
      iv: 16,
    },
    stopLoss: 83600,
    target1: 83300,
    target2: 83200,
    target3: 83000,
    rationale: '',
    rationaleMalayalam: '',
  });
  assert.ok(plan.optT1 < 400, `Realistic optT1 must replace 529.84 anomaly, got ${plan.optT1}`);
});

test('₹3,705.55 capital falls cleanly into COMPACT tier (minDelta 0.28) and candidateCosting blocks 0.13-delta / high-theta / beyond-wall traps', () => {
  const tier = getCapitalTierOptionConstraints(3705.55, true, 'SENSEX');
  assert.equal(tier.tier, 'COMPACT');
  assert.equal(tier.minDelta, 0.28);
  assert.equal(tier.minLtp, 20);

  const sharedParams = {
    signal: {
      indicators: { rvol: 1.05 },
      institutionalQuantAnalysis: { atr14: 30, nearestResistance: 84000, nearestSupport: 83000 },
    },
    isBullish: true,
    liveLtp: 83500,
    liveOptLtp: 111.55,
    lotSz: 20,
    compactCapCeiling: 3705.55,
    effectiveCapital: 3705.55,
    tierCfg: tier,
    calcEntryAffordableLots: () => 1,
    momentumOk: true,
    callWallStrike: 84000,
    putWallStrike: 81000,
    expiryDate: '2026-12-17',
  };

  // Reproduces SENSEX 85700 CE archive trap: delta 0.1347, theta -28.62 (25.7%), strike > callWallStrike (84000)
  const deepOtmTrapPassed = evaluateCandidateCosting({
    ...sharedParams,
    cand: {
      strikePrice: 85700,
      delta: 0.1347,
      gamma: 0.0001,
      theta: -28.62,
      iv: 15,
      bidAskRatio: 1.4,
    },
  });
  assert.equal(deepOtmTrapPassed, false, '0.13-delta beyond-wall high-theta strike must be blocked');

  // Reproduces healthy inside-wall near-ATM contract: 83600 CE with delta 0.44, theta -14
  const cleanNearAtmPassed = evaluateCandidateCosting({
    ...sharedParams,
    liveOptLtp: 150,
    cand: {
      strikePrice: 83600,
      delta: 0.44,
      gamma: 0.0005,
      theta: -14,
      iv: 15,
      bidAskRatio: 1.35,
    },
  });
  assert.equal(cleanNearAtmPassed, true, 'Healthy near-ATM inside-wall option must pass');
});

test('applyCoreScoring does not award +15 MACD points to both bull and bear when macdHist > 0 ticks down slightly', () => {
  const baseCandle: CandleData = {
    timeStr: '10:30',
    timestamp: Date.UTC(2026, 11, 11, 5, 0),
    open: 25000,
    high: 25015,
    low: 24995,
    close: 25010,
    volume: 10000,
  };
  const candles = Array.from({ length: 10 }, (_, idx) => ({
    ...baseCandle,
    timestamp: baseCandle.timestamp + idx * 60_000,
  }));

  const readings: any = {
    supertrend: { signal: 'BUY', value: 24970 },
    emaCross: { signal: 'BULLISH', ema9: 25008, ema21: 24998, ema50: 24980 },
    rsi: { value: 60, condition: 'BULLISH' },
    macd: { macd: 5, signal: 3, hist: 2.0, cross: 'BULLISH' },
    vwap: { value: 24990, position: 'ABOVE' },
    adx: { value: 24, condition: 'STRONG_TREND' },
  };

  const res = applyCoreScoring({
    candles,
    last: candles[candles.length - 1],
    prev: candles[candles.length - 2],
    readings,
    ema9: 25008,
    ema21: 24998,
    rsi: 60,
    macdHist: 2.0,
    prevMacdHist: 2.2, // Positive MACD ticking down slightly must NOT credit +15 bearish points!
    adxValue: 24,
    atr14: 15,
    currentLtp: 25010,
  });

  assert.equal(res.bearishPoints, 0, `Bearish points must stay 0, got ${res.bearishPoints}`);
});

test('applyOptionLayer ignores dummy ltp=0 metrics and penalizes seller walls', () => {
  const dummyPass1 = applyOptionLayer({
    bullishPoints: 68,
    bearishPoints: 40,
    corpScore: -18,
    rvol: 1.2,
    optionMetrics: {
      strikePrice: 25000,
      optionType: 'PE',
      ltp: 0,
      expiry: 'Current Weekly',
      lotSize: 65,
    },
  });
  assert.equal(dummyPass1.bullishPoints, 68);
  assert.equal(dummyPass1.bearishPoints, 40, 'Dummy ltp=0 option must not add +14 phantom points');

  const sellerWallPe = applyOptionLayer({
    bullishPoints: 30,
    bearishPoints: 72,
    corpScore: -20,
    rvol: 1.2,
    optionMetrics: {
      strikePrice: 25000,
      optionType: 'PE',
      ltp: 120,
      expiry: '2026-12-17',
      lotSize: 65,
      delta: -0.5,
      gamma: 0.001,
      theta: -8,
      iv: 15,
      bidAskRatio: 0.45,
      pcr: 1.45,
    },
  });
  assert.ok(
    sellerWallPe.bearishPoints < 80,
    `Seller wall + high PCR (1.45) must penalize PE score, got ${sellerWallPe.bearishPoints}`,
  );
});

test('applyLevelConfluence stops crediting PE demand as bullish breakout power', () => {
  const res = applyLevelConfluence({
    optionMetrics: {
      ltp: 130,
      optionType: 'PE',
      oiChange: -4000,
      bidAskRatio: 1.6,
      fiveYearRegimeTrend: 'RANGE_CONSOLIDATION',
    },
    swingHighs: [25010],
    swingLows: [24900],
    currentLtp: 25005,
    atr14: 20,
    rvol: 1.0,
    macdHist: -0.5,
    move1m: 1,
    move2m: 0,
    prevClose: 25000,
    tf15m: 'NEUTRAL',
    supertrendSignal: 'BUY',
    vwapPrice: 24995,
    chartStructureEn: 'Normal',
    chartStructureMl: 'Normal',
  });
  assert.equal(
    res.bullishPointsDelta,
    0,
    'PE bidAskRatio/oiChange must NOT grant bull resistance-breakout bonus',
  );
});

test('buildMtfTrend rejects intra-bar 15m shooting-star V-reversal instead of locking BULLISH', () => {
  const startMs = Date.UTC(2026, 11, 11, 3, 45);
  const candles: CandleData[] = [];
  // Two steady rising 15m bars (bars 0..29)
  for (let i = 0; i < 30; i++) {
    const close = 83000 + i * 5;
    candles.push({
      timeStr: '',
      timestamp: startMs + i * 60_000,
      open: close - 3,
      high: close + 2,
      low: close - 4,
      close,
      volume: 1000,
    });
  }
  // Third 15m bar opens at 83150, spikes to 83240, then dumps down to 83160 (closing in bottom 11% of bar!)
  candles.push({
    timeStr: '',
    timestamp: startMs + 30 * 60_000,
    open: 83150,
    high: 83240,
    low: 83150,
    close: 83230,
    volume: 1500,
  });
  candles.push({
    timeStr: '',
    timestamp: startMs + 31 * 60_000,
    open: 83230,
    high: 83235,
    low: 83155,
    close: 83160,
    volume: 2000,
  });

  const trend = buildMtfTrend(candles, 83160, 15);
  assert.notEqual(
    trend,
    'BULLISH',
    'Severe shooting-star dump inside active 15m bar must not stay locked BULLISH',
  );
});
