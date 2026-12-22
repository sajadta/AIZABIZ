import test from 'node:test';
import assert from 'node:assert/strict';
import type { CandleData } from '../../src/types';
import {
  analyzeTradingSignals,
  enrichCandlesWithIndicators,
} from '../../src/utils/indicators';
import { validateSizedCandidateSanity } from '../services/bot/entryScan/preTradeSanity';
import { computeAlphaScore } from '../services/bot/entryScan/alphaScore';
import {
  computePaperBalance,
  computePaperNetRealizedPnL,
} from '../services/bot/entryScan/capitalSizing';
import { isBlockedByCapitalGuard } from '../services/bot/entryScan/entryCapitalGuard';
import { resolveDynamicTargetPrice } from '../services/bot/positionMonitor/optionExit/dynamicTarget';
import { botConfig, paperPositions, paperTradeHistory } from '../state';
import type { SizedOptionCandidate } from '../services/bot/entryScan/tradeTypes';
import { setPaperInitialCapital } from '../services/persistence';

function makeValidBuyCandidate(overrides: Partial<SizedOptionCandidate> = {}): SizedOptionCandidate {
  return {
    idx: { key: 'NSE_INDEX|Nifty 50', symbol: 'NIFTY 50' },
    signal: {
      symbol: 'NIFTY 25000 CE',
      signalType: 'BUY' as const,
      confidenceScore: 86,
      price: 120,
      stopLoss: 102,
      target1: 155,
      target2: 178,
      target3: 205,
      riskRewardRatio: '1:1.9',
      rationale: '',
      rationaleMalayalam: '',
      timestamp: Date.now(),
      indicators: { rvol: 1.25 },
      institutionalQuantAnalysis: {
        underlyingSpotLtp: 25015,
        estimatedMaxOptionPrice: 185,
        estimatedMinutesToTarget: '18–42 mins',
      },
    },
    bestCandidate: {
      strikePrice: 25000,
      optType: 'CE' as const,
      ltp: 120,
      lotSize: 65,
      delta: 0.48,
      bidAskRatio: 1.35,
      callWallStrike: 25200,
      putWallStrike: 24800,
      underlyingSpot: 25015,
    },
    optionSymbol: 'NIFTY 25000 CE',
    optionPrice: 120,
    optInstrumentKey: 'NSE_FO|54321',
    lotSize: 65,
    targetQuantity: 65,
    affordableLots: 1,
    totalTradeCost: 7800,
    totalTradeBrokerage: 62,
    entryRequiredCash: 7830,
    totalRequiredCashWithBrokerage: 7862,
    effectiveStopLoss: 102,
    effectiveTarget1: 155,
    isBullish: true,
    isOptionSellingEntry: false,
    execTransactionType: 'BUY' as const,
    execOrderType: 'LIMIT' as const,
    limitPriceWithSlippageGuard: 120.6,
    alphaOpportunityScore: 1800,
    expectedNetProfit: 2213,
    profitYield: 0.28,
    ...overrides,
  };
}

test('validateSizedCandidateSanity accepts valid BUY and OPTION_SELLING setups and blocks corrupted invariants', () => {
  assert.deepEqual(validateSizedCandidateSanity(makeValidBuyCandidate()), { valid: true });

  const validSell = makeValidBuyCandidate({
    optionSymbol: 'NIFTY 25000 PE',
    isOptionSellingEntry: true,
    execTransactionType: 'SELL',
    effectiveStopLoss: 153.6,
    effectiveTarget1: 66,
    limitPriceWithSlippageGuard: 119.4,
  });
  assert.deepEqual(validateSizedCandidateSanity(validSell), { valid: true });

  // Blocks INDEX instrument order
  assert.equal(
    validateSizedCandidateSanity(
      makeValidBuyCandidate({ optInstrumentKey: 'NSE_INDEX|Nifty 50' }),
    ).valid,
    false,
  );

  // Blocks inverted BUY SL >= entry
  assert.equal(
    validateSizedCandidateSanity(makeValidBuyCandidate({ effectiveStopLoss: 125 })).valid,
    false,
  );

  // Blocks inverted BUY Target <= entry
  assert.equal(
    validateSizedCandidateSanity(makeValidBuyCandidate({ effectiveTarget1: 118 })).valid,
    false,
  );

  // Blocks inverted OPTION_SELLING SL <= entry
  assert.equal(
    validateSizedCandidateSanity(
      makeValidBuyCandidate({
        isOptionSellingEntry: true,
        effectiveStopLoss: 110,
        effectiveTarget1: 66,
      }),
    ).valid,
    false,
  );

  // Blocks option-premium leak into underlyingSpotLtp (<= 500)
  const corruptedSpot = makeValidBuyCandidate();
  corruptedSpot.bestCandidate.underlyingSpot = 320;
  corruptedSpot.signal.institutionalQuantAnalysis.underlyingSpotLtp = 320;
  assert.equal(validateSizedCandidateSanity(corruptedSpot).valid, false);

  // Blocks inverted time-to-target string ("84–25 mins")
  const invertedTime = makeValidBuyCandidate();
  invertedTime.signal.institutionalQuantAnalysis.estimatedMinutesToTarget = '84–25 mins';
  assert.equal(validateSizedCandidateSanity(invertedTime).valid, false);

  // Blocks lot/quantity mismatch
  assert.equal(
    validateSizedCandidateSanity(makeValidBuyCandidate({ targetQuantity: 50, lotSize: 65 })).valid,
    false,
  );

  // Blocks heavy seller wall
  const sellerWall = makeValidBuyCandidate();
  sellerWall.bestCandidate.bidAskRatio = 0.45;
  assert.equal(validateSizedCandidateSanity(sellerWall).valid, false);

  // Blocks beyond-OI-wall strike without RVOL surge
  const beyondWall = makeValidBuyCandidate();
  beyondWall.bestCandidate.strikePrice = 25300;
  beyondWall.bestCandidate.callWallStrike = 25200;
  beyondWall.signal.indicators.rvol = 1.05;
  assert.equal(validateSizedCandidateSanity(beyondWall).valid, false);

  // Blocks non-positive net profit
  assert.equal(
    validateSizedCandidateSanity(makeValidBuyCandidate({ expectedNetProfit: -40 })).valid,
    false,
  );
});

test('computeAlphaScore handles OPTION_SELLING positive reward direction cleanly', () => {
  const res = computeAlphaScore({
    expectedNetProfit: undefined,
    effectiveTarget1: 66,
    optionPrice: 120,
    targetQuantity: 65,
    totalTradeBrokerage: 62,
    totalRequiredCash: 7862,
    hasMtfConfirmation: true,
    rvol: 1.2,
    confidenceScore: 84,
    isOptionSellingEntry: true,
  });
  // (120 - 66) * 65 - 62 = 3448
  assert.equal(res.expectedNetProfit, 3448);
  assert.ok(res.alphaOpportunityScore > 0);
});

test('Single Source of Truth paper balance handles netRealizedPnL=0 and paperBalanceResetAt in capital guard', () => {
  const prevMode = botConfig.mode;
  const prevReset = botConfig.paperBalanceResetAt;
  const prevHistory = [...paperTradeHistory];
  const prevOpen = [...paperPositions];

  try {
    // Verify 0 netRealizedPnL does not falsy-fallback to gross realizedPnL=74
    const exactZeroNet = computePaperNetRealizedPnL({
      paperBalanceResetAt: 0,
      paperTradeHistory: [
        {
          mode: 'PAPER_TRADING',
          closeTime: '2026-12-11T05:00:00.000Z',
          realizedPnL: 74,
          brokerageCharges: 74,
          netRealizedPnL: 0,
        },
      ],
    });
    assert.equal(exactZeroNet, 0);

    const bal = computePaperBalance({
      initialCapital: 5000,
      paperBalanceResetAt: 0,
      openPaperPositions: [],
      paperTradeHistory: [{ mode: 'PAPER_TRADING', realizedPnL: 74, netRealizedPnL: 0 }],
    });
    assert.equal(bal, 5000);

    // Verify entryCapitalGuard matches computePaperBalance after paperBalanceResetAt reset
    setPaperInitialCapital(5000);
    botConfig.mode = 'PAPER_TRADING';
    paperPositions.length = 0;
    paperTradeHistory.length = 0;
    paperTradeHistory.push({
      id: 'OLD_LOSS',
      mode: 'PAPER_TRADING',
      closeTime: '2026-12-10T09:30:00.000Z',
      netRealizedPnL: -3500,
    });

    // Before reset, effective balance is 1500 so ₹3200 trade is blocked
    botConfig.paperBalanceResetAt = 0;
    assert.equal(
      isBlockedByCapitalGuard(
        { optionSymbol: 'NIFTY 25000 CE', totalRequiredCashWithBrokerage: 3200 },
        0,
      ),
      true,
    );

    // After reset at 2026-12-11, pre-reset -3500 is ignored so full ₹5000 funds ₹3200 trade
    botConfig.paperBalanceResetAt = new Date('2026-12-11T00:00:00.000Z').getTime();
    assert.equal(
      isBlockedByCapitalGuard(
        { optionSymbol: 'NIFTY 25000 CE', totalRequiredCashWithBrokerage: 3200 },
        0,
      ),
      false,
    );
  } finally {
    botConfig.mode = prevMode;
    botConfig.paperBalanceResetAt = prevReset;
    paperTradeHistory.length = 0;
    paperTradeHistory.push(...prevHistory);
    paperPositions.length = 0;
    paperPositions.push(...prevOpen);
  }
});

test('resolveDynamicTargetPrice ignores different instrumentKey even when entry prices are close', () => {
  const pos = {
    instrumentKey: 'NSE_FO|11111',
    buyPrice: 120,
    target: 150,
  };
  const unrelatedSignal = {
    instrumentKey: 'NSE_FO|99999',
    price: 122, // within 45% of 120, but different contract key!
    institutionalQuantAnalysis: { estimatedMaxOptionPrice: 310 },
  };
  const resolved = resolveDynamicTargetPrice({
    pos,
    latestUnderlyingSig: unrelatedSignal,
    forecastedMaxPrice: 150,
    ltp: 125,
    isUnderlyingParametersReversing: false,
  });
  assert.equal(resolved, 150, 'Must never pull estimatedMaxOptionPrice from another contract');
});

function buildSyntheticBars(
  startMs: number,
  closes: number[],
  wiggle = 6,
  baseVolume = 12000,
): CandleData[] {
  const raw = closes.map((close, i) => {
    const prev = i > 0 ? closes[i - 1] : close;
    const isBullBar = close >= prev;
    const high = Math.max(prev, close) + wiggle * (isBullBar ? 0.5 : 0.8);
    const low = Math.min(prev, close) - wiggle * (isBullBar ? 0.8 : 0.5);
    return {
      timestamp: startMs + i * 60_000,
      timeStr: `${i}`,
      open: prev,
      high: Number(high.toFixed(2)),
      low: Number(low.toFixed(2)),
      close: Number(close.toFixed(2)),
      volume: baseVolume + (i % 5) * 800,
    };
  });
  return enrichCandlesWithIndicators(raw);
}

test('Market-Replay Simulation: Trend-Following Bull/Bear, Mid-Day Chop Discipline, and V-Reversal Unblock', () => {
  const baseMs = Date.UTC(2026, 11, 11, 3, 45); // 09:15 IST

  // 1. Clean Bullish Trend Replay (55 bars rising steadily + accelerated final bars)
  const bullCloses: number[] = [];
  for (let i = 0; i < 60; i++) {
    bullCloses.push(24800 + i * 6 + (i >= 52 ? (i - 51) * 4 : 0));
  }
  const bullEnriched = buildSyntheticBars(baseMs, bullCloses, 5, 18000);
  let bullSignals = 0;
  let falseSellInBullTrend = 0;
  for (let end = 50; end <= bullEnriched.length; end++) {
    const slice = bullEnriched.slice(0, end);
    const ltp = slice[slice.length - 1].close;
    const sig = analyzeTradingSignals(
      'NIFTY 50',
      'NIFTY 50',
      'NSE_INDEX|Nifty 50',
      slice,
      ltp,
      'PROFIT_MAX_100_PERCENT_MATRIX',
      undefined,
      {
        strikePrice: Math.round(ltp / 50) * 50,
        optionType: 'CE',
        ltp: 115,
        expiry: '2026-12-17',
        lotSize: 65,
        delta: 0.48,
        gamma: 0.0008,
        theta: -9,
        iv: 14,
        bidAskRatio: 1.4,
        corporateHeavyweightScore: 30,
        globalMacroScore: 8,
      },
    );
    assert.ok(sig, 'analyzeTradingSignals must return a TradingSignal for >= 20 candles');
    if (sig.signalType === 'BUY') {
      bullSignals++;
      assert.ok((sig.institutionalQuantAnalysis?.underlyingSpotLtp || 0) > 20000);
      assert.ok(sig.stopLoss < sig.price && sig.target1 > sig.price);
    }
    if (sig.signalType === 'SELL') falseSellInBullTrend++;
  }
  assert.ok(
    bullSignals >= 1,
    `Expected at least 1 BUY signal on sustained bull replay, got ${bullSignals}`,
  );
  assert.equal(falseSellInBullTrend, 0, 'Must never emit SELL inside sustained bullish uptrend');

  // 2. Clean Bearish Breakdown Replay
  const bearCloses: number[] = [];
  for (let i = 0; i < 60; i++) {
    bearCloses.push(25200 - i * 6 - (i >= 52 ? (i - 51) * 4 : 0));
  }
  const bearEnriched = buildSyntheticBars(baseMs, bearCloses, 5, 18000);
  let bearSignals = 0;
  let falseBuyInBearTrend = 0;
  for (let end = 50; end <= bearEnriched.length; end++) {
    const slice = bearEnriched.slice(0, end);
    const ltp = slice[slice.length - 1].close;
    const sig = analyzeTradingSignals(
      'NIFTY 50',
      'NIFTY 50',
      'NSE_INDEX|Nifty 50',
      slice,
      ltp,
      'PROFIT_MAX_100_PERCENT_MATRIX',
      undefined,
      {
        strikePrice: Math.round(ltp / 50) * 50,
        optionType: 'PE',
        ltp: 115,
        expiry: '2026-12-17',
        lotSize: 65,
        delta: -0.48,
        gamma: 0.0008,
        theta: -9,
        iv: 14,
        bidAskRatio: 1.4,
        corporateHeavyweightScore: -30,
        globalMacroScore: -8,
      },
    );
    assert.ok(sig);
    if (sig.signalType === 'SELL') {
      bearSignals++;
      assert.ok((sig.institutionalQuantAnalysis?.underlyingSpotLtp || 0) > 20000);
    }
    if (sig.signalType === 'BUY') falseBuyInBearTrend++;
  }
  assert.ok(
    bearSignals >= 1,
    `Expected at least 1 SELL signal on sustained bear replay, got ${bearSignals}`,
  );
  assert.equal(falseBuyInBearTrend, 0, 'Must never buy dead-cat bounces in sustained bearish trend');

  // 3. Narrow Sideways Chop Replay (oscillating around 25000 by +-4 pts)
  const chopCloses = Array.from({ length: 65 }, (_, i) => 25000 + (i % 2 === 0 ? 4 : -4));
  const chopEnriched = buildSyntheticBars(baseMs, chopCloses, 2, 7000);
  let chopActiveTrades = 0;
  for (let end = 50; end <= chopEnriched.length; end++) {
    const slice = chopEnriched.slice(0, end);
    const ltp = slice[slice.length - 1].close;
    const sig = analyzeTradingSignals(
      'NIFTY 50',
      'NIFTY 50',
      'NSE_INDEX|Nifty 50',
      slice,
      ltp,
      'PROFIT_MAX_100_PERCENT_MATRIX',
      undefined,
      {
        strikePrice: 25000,
        optionType: 'CE',
        ltp: 0,
        expiry: '2026-12-17',
        lotSize: 65,
        corporateHeavyweightScore: 0,
        globalMacroScore: 0,
      },
    );
    if (sig && (sig.signalType === 'BUY' || sig.signalType === 'SELL')) {
      chopActiveTrades++;
    }
  }
  assert.equal(
    chopActiveTrades,
    0,
    `Chop zone consolidation must stay HOLD (0 entries), got ${chopActiveTrades}`,
  );

  // 4. V-Reversal from Rally Peak into Sharp 5-Bar Dump: must NOT fire a high-confidence CE BUY at top/dump
  const vRevCloses: number[] = [];
  for (let i = 0; i < 50; i++) vRevCloses.push(24800 + i * 5);
  // Sharp rejection dump in last 5 bars
  vRevCloses.push(25055, 25025, 24995, 24965, 24935);
  const vRevEnriched = buildSyntheticBars(baseMs, vRevCloses, 5, 16000);
  const vRevLtp = vRevEnriched[vRevEnriched.length - 1].close;
  const vRevSignal = analyzeTradingSignals(
    'NIFTY 50',
    'NIFTY 50',
    'NSE_INDEX|Nifty 50',
    vRevEnriched,
    vRevLtp,
    'PROFIT_MAX_100_PERCENT_MATRIX',
    undefined,
    {
      strikePrice: 25000,
      optionType: 'CE',
      ltp: 0,
      expiry: '2026-12-17',
      lotSize: 65,
      corporateHeavyweightScore: -15,
      globalMacroScore: 0,
    },
  );
  assert.ok(vRevSignal);
  assert.notEqual(
    vRevSignal.signalType,
    'BUY',
    'V-Reversal breakdown must never emit BUY (CE) trap',
  );
});
