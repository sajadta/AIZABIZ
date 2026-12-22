import test from 'node:test';
import assert from 'node:assert/strict';
import type { CandleData } from '../../src/types';
import { analyzeTradingSignals } from '../../src/utils/indicators/signals';
import { applyCoreScoring } from '../../src/utils/indicators/signals/coreScoring';
import { decideSignalDirection } from '../../src/utils/indicators/signals/signalDecision';
import {
  getIndexStrikeStep,
  isPositionForIndex,
} from '../lib/instruments';
import {
  estimateShortOptionMarginPerLot,
  resolveEffectiveOptionExecution,
} from '../lib/optionTradeRules';
import { buildSimulatedOptionChain } from '../routes/market/simulatedOptionChain';
import { evaluateChainCandidates } from '../services/bot/entryScan/chainCandidates';
import { reanalyzeVerifiedSignal } from '../services/bot/entryScan/reanalyzeSignal';

function makeTrendingCandles(count = 40): CandleData[] {
  const startTs = Date.UTC(2026, 11, 16, 4, 15, 0); // 09:45 IST
  const candles: CandleData[] = [];
  for (let i = 0; i < count; i++) {
    const close = 25000 + i * 5;
    const prevC = i === 0 ? 24995 : candles[i - 1].close;
    candles.push({
      time: new Date(startTs + i * 60_000).toISOString(),
      timestamp: startTs + i * 60_000,
      open: prevC,
      high: Math.max(prevC, close) + 4,
      low: Math.min(prevC, close) - 3,
      close,
      volume: 12000,
      ema9: close - 8,
      ema21: close - 18,
      ema50: close - 35,
      rsi: 62,
      supertrend: close - 25,
      supertrendDir: 'BUY',
      macdHist: 1.8,
      adx: 26,
    });
  }
  return candles;
}

test('selectedStrategy genuinely alters scoring weights and directional gates across all 4 strategies', () => {
  const candles = makeTrendingCandles();
  const last = candles[candles.length - 1];
  const prev = candles[candles.length - 2];

  const stSignalConflictingEma = decideSignalDirection({
    symbol: 'NIFTY 50',
    currentLtp: 25195,
    supertrendVal: 25150,
    vwapVal: 25100,
    rvol: 1.4,
    adxVal: 26,
    corpScore: 20,
    bullishPoints: 76,
    bearishPoints: 30,
    tf15m: 'BULLISH',
    isSidewaysChopRegime: false,
    isCorporateMtfBullBlocked: false,
    isCorporateMtfBearBlocked: false,
    isStrongTechUptrend: true,
    isStrongTechDowntrend: false,
    strategy: 'SUPERTREND_EMA_CONFLUENCE',
    supertrendSignal: 'BUY',
    emaCrossSignal: 'BEARISH',
    rsiValue: 62,
  });
  assert.equal(
    stSignalConflictingEma.signalType,
    'HOLD',
    'SUPERTREND_EMA_CONFLUENCE must stay HOLD when SuperTrend and EMA cross conflict',
  );

  const rsiFlatSignal = decideSignalDirection({
    symbol: 'NIFTY 50',
    currentLtp: 25195,
    supertrendVal: 25150,
    vwapVal: 25100,
    rvol: 1.3,
    adxVal: 26,
    corpScore: 20,
    bullishPoints: 75,
    bearishPoints: 30,
    tf15m: 'BULLISH',
    isSidewaysChopRegime: false,
    isCorporateMtfBullBlocked: false,
    isCorporateMtfBearBlocked: false,
    isStrongTechUptrend: true,
    isStrongTechDowntrend: false,
    strategy: 'RSI_MOMENTUM_BREAKOUT',
    supertrendSignal: 'BUY',
    emaCrossSignal: 'BULLISH',
    rsiValue: 50,
  });
  assert.equal(
    rsiFlatSignal.signalType,
    'HOLD',
    'RSI_MOMENTUM_BREAKOUT must block weak neutral RSI=50 setups',
  );

  const baseReadings: any = {
    supertrend: { signal: 'BUY', value: last.close - 25 },
    emaCross: { signal: 'BULLISH', ema9: last.ema9, ema21: last.ema21, ema50: last.ema50 },
    rsi: { value: 64, condition: 'BULLISH' },
    macd: { macd: 5, signal: 3, hist: 1.8, cross: 'BULLISH' },
    vwap: { value: 25100, position: 'ABOVE' },
    adx: { value: 26, condition: 'STRONG_TREND' },
  };
  const matrixScore = applyCoreScoring({
    candles,
    last,
    prev,
    readings: baseReadings,
    ema9: Number(last.ema9),
    ema21: Number(last.ema21),
    rsi: 64,
    macdHist: 1.8,
    prevMacdHist: 1.2,
    adxValue: 26,
    atr14: 15,
    currentLtp: last.close,
    strategy: 'PROFIT_MAX_100_PERCENT_MATRIX',
  });
  const stAlignedScore = applyCoreScoring({
    candles,
    last,
    prev,
    readings: baseReadings,
    ema9: Number(last.ema9),
    ema21: Number(last.ema21),
    rsi: 64,
    macdHist: 1.8,
    prevMacdHist: 1.2,
    adxValue: 26,
    atr14: 15,
    currentLtp: last.close,
    strategy: 'SUPERTREND_EMA_CONFLUENCE',
  });
  assert.ok(
    stAlignedScore.bullishPoints > matrixScore.bullishPoints,
    'SUPERTREND_EMA_CONFLUENCE must reward aligned SuperTrend + EMA stronger than default matrix',
  );

  const sig = analyzeTradingSignals(
    'NIFTY 50',
    'NIFTY 50',
    'NSE_INDEX|Nifty 50',
    candles,
    last.close,
    'RSI_MOMENTUM_BREAKOUT',
  );
  assert.ok(sig);
  assert.equal(sig?.strategyName, 'RSI Momentum Breakout');
});

test('HYBRID_AUTO_REGIME respects market regime and SPAN margin instead of undersized short orders', () => {
  const smallCapRange = resolveEffectiveOptionExecution({
    optionStrategyMode: 'HYBRID_AUTO_REGIME',
    marketRegimeMode: 'LOW_VIX_RANGE_GUARD',
    effectiveCapital: 10000,
    adxValue: 13,
  });
  assert.equal(smallCapRange.isOptionSellingMode, false);
  assert.equal(smallCapRange.executionSide, 'OPTION_BUYING');

  const highCapRange = resolveEffectiveOptionExecution({
    optionStrategyMode: 'HYBRID_AUTO_REGIME',
    marketRegimeMode: 'LOW_VIX_RANGE_GUARD',
    effectiveCapital: 150000,
    adxValue: 13,
  });
  assert.equal(highCapRange.isOptionSellingMode, true);
  assert.equal(highCapRange.executionSide, 'OPTION_SELLING');

  const niftyShortMargin = estimateShortOptionMarginPerLot(25400, 65);
  assert.ok(niftyShortMargin >= 110000, `Expected >=1.1L short margin, got ${niftyShortMargin}`);
});

test('isPositionForIndex eliminates NIFTY 50 vs BANKNIFTY / FINNIFTY prefix collision', () => {
  const niftyOpenPos = { symbol: 'NIFTY 25400 CE', instrumentKey: 'NSE_FO|NIFTY25400CE' };

  assert.equal(
    isPositionForIndex(niftyOpenPos, { key: 'NSE_INDEX|Nifty 50', symbol: 'NIFTY 50' }),
    true,
  );
  assert.equal(
    isPositionForIndex(niftyOpenPos, { key: 'NSE_INDEX|Nifty Bank', symbol: 'NIFTY BANK' }),
    false,
    'Open NIFTY CE must NEVER block concurrent BANKNIFTY entries',
  );
  assert.equal(
    isPositionForIndex(niftyOpenPos, {
      key: 'NSE_INDEX|Nifty Fin Service',
      symbol: 'NIFTY FIN SERVICE',
    }),
    false,
    'Open NIFTY CE must NEVER block concurrent FINNIFTY entries',
  );
  assert.equal(getIndexStrikeStep('NIFTY BANK'), 100);
  assert.equal(getIndexStrikeStep('SENSEX'), 100);
  assert.equal(getIndexStrikeStep('NIFTY MID SELECT'), 25);
  assert.equal(getIndexStrikeStep('NIFTY 50'), 50);
});

test('evaluateChainCandidates enforces effectiveCapital ceiling in 6,501-14,999 tier and updates topOptionCandidateForIndex', async () => {
  const candles = makeTrendingCandles();
  const baseSig = {
    signalType: 'BUY',
    confidenceScore: 82,
    confidence: 82,
    indicators: { rvol: 1.5, adx: { value: 26 } },
    institutionalQuantAnalysis: {
      atr14: 25,
      nearestSupport: 25080,
      nearestResistance: 25300,
      marketRegimeMode: 'TRENDING_OPTION_BUYING',
    },
  };

  // Without token, verifyOptionCandidates still runs costing/selection if needed; test affordability ceiling directly
  // by running evaluateChainCandidates with ₹10,000 effectiveCapital: expensive ₹220 (₹14,300/lot) must be skipped, affordable ₹110 (₹7,150/lot) picked!
  const result = await evaluateChainCandidates({
    token: '',
    idx: { key: 'NSE_INDEX|Nifty 50', symbol: 'NIFTY 50' },
    idxKey: 'NSE_INDEX|Nifty 50',
    chainData: {
      data: [
        {
          strike_price: 25150,
          call_options: {
            instrument_key: 'NSE_FO|EXPENSIVE_25150CE',
            option_greeks: { delta: 0.56, gamma: 0.0014, theta: -7, iv: 15 },
            market_data: {
              ltp: 220, // 220 * 65 = ₹14,300 > ₹10,000 (would falsely pass old ₹15k ceiling!)
              oi: 250000,
              prev_oi: 240000,
              volume: 500000,
              bid_price: 219.5,
              ask_price: 220.5,
              bid_qty: 1200,
              ask_qty: 900,
            },
          },
          put_options: { market_data: { ltp: 100 } },
        },
        {
          strike_price: 25200,
          call_options: {
            instrument_key: 'NSE_FO|AFFORDABLE_25200CE',
            option_greeks: { delta: 0.48, gamma: 0.0015, theta: -6, iv: 15 },
            market_data: {
              ltp: 110, // 110 * 65 = ₹7,150 fits within ₹10,000!
              oi: 300000,
              prev_oi: 280000,
              volume: 650000,
              bid_price: 109.8,
              ask_price: 110.2,
              bid_qty: 1500,
              ask_qty: 1000,
            },
          },
          put_options: { market_data: { ltp: 140 } },
        },
      ],
    },
    expiryDate: '2026-12-24',
    liveIdxLotSize: 65,
    liveLtp: 25195,
    effectiveCapital: 10000,
    enriched: candles,
    fiveYearMetrics: undefined,
    corporateHeavyweightScore: 25,
    corporateHeavyweightSummary: 'Bullish',
    globalMacroAlignment: 'BULLISH',
    liveIndiaVix: 14,
    activeSessionTrades: [],
    signal: baseSig,
    bestCandidate: null,
    topOptionCandidateForIndex: null,
    cheapestSkippedStrikeForCap: null,
    verifiedRealOptionStrike: false,
  });

  assert.ok(result.bestCandidate, 'Must select the affordable ₹7,150 strike inside ₹10,000');
  assert.equal(result.bestCandidate.strikePrice, 25200);
  assert.equal(result.topOptionCandidateForIndex.strikePrice, 25200);
  assert.ok(result.cheapestSkippedStrikeForCap, 'Expensive ₹14,300 strike must be skipped as unaffordable');
  assert.equal(result.cheapestSkippedStrikeForCap.strikePrice, 25150);
});

test('reanalyzeVerifiedSignal refuses verifiedRealOptionStrike when signal downgrades to HOLD', () => {
  const chopCandles = makeTrendingCandles(30).map((c) => ({
    ...c,
    adx: 12, // triggers sideways chop HOLD inside analyzeTradingSignals
    ema9: 25000,
    ema21: 25000,
    rsi: 50,
    macdHist: 0,
    volume: 100,
  }));

  const res = reanalyzeVerifiedSignal({
    bestCandidate: {
      strikePrice: 25150,
      ltp: 110,
      delta: 0.48,
      gamma: 0.0014,
      theta: -7,
      iv: 15,
      oi: 100000,
      oiChange: 5000,
      bidAskRatio: 1.3,
      volume: 300000,
      instrumentKey: 'NSE_FO|NIFTY25150CE',
      oneLotCost: 7150,
      estimatedBrokerage: 72,
      totalRequiredWithBrokerage: 7222,
      expectedNetProfit: 1200,
      possibleLots: 1,
    },
    idx: { key: 'NSE_INDEX|Nifty 50', symbol: 'NIFTY 50' },
    idxKey: 'NSE_INDEX|Nifty 50',
    enriched: chopCandles,
    liveLtp: 25000,
    expiryDate: '2026-12-24',
    optType: 'CE',
    lotSz: 65,
    effectiveCapital: 10000,
    chainPcr: 1.2,
    callWallStrike: 25300,
    putWallStrike: 24900,
    corporateHeavyweightScore: 0,
    corporateHeavyweightSummary: 'Neutral',
    globalMacroAlignment: 'MIXED',
    fiveYearMetrics: undefined,
    liveIndiaVix: 14,
  });

  assert.equal(res.signal.signalType, 'HOLD');
  assert.equal(res.verifiedRealOptionStrike, false);
});

test('buildSimulatedOptionChain uses current exchange lot sizes and BSE_FO keys for SENSEX/BANKEX', () => {
  const niftyChain = buildSimulatedOptionChain('NIFTY 50');
  assert.equal(niftyChain.lotSize, 65);
  assert.ok(niftyChain.strikes[0].callInstrumentKey.startsWith('NSE_FO|NIFTY'));

  const sensexChain = buildSimulatedOptionChain('SENSEX');
  assert.equal(sensexChain.lotSize, 20);
  assert.ok(sensexChain.strikes[0].callInstrumentKey.startsWith('BSE_FO|SENSEX'));

  const bankexChain = buildSimulatedOptionChain('BANKEX');
  assert.equal(bankexChain.lotSize, 30);
  assert.ok(bankexChain.strikes[0].callInstrumentKey.startsWith('BSE_FO|BANKEX'));
});
