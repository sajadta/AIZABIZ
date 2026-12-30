import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildChartOrderModalData,
  matchesUnderlyingForSignal,
} from '../../src/components/app/tabs/chartOrderRules';
import {
  validatePaperOrderInput,
  isCorruptedDoubleOptionSymbol,
} from '../lib/optionTradeRules/paperOrder';
import { sanitizeLoadedState } from '../services/persistenceSanitize';
import { botConfig, paperPositions, paperOrders, paperTradeHistory } from '../state';
import { handleShortOptionExit } from '../services/bot/positionMonitor/shortOptionExit';
import { confirmStaticStopLossBreach } from '../services/bot/positionMonitor/optionExit/slBreach';
import { computeOptionStopLossPlan } from '../services/bot/positionMonitor/stopLoss';
import { computeAdaptiveProfitLock } from '../services/bot/positionMonitor/optionExit/adaptiveProfitLock';
import { decideOptionExit } from '../services/bot/positionMonitor/optionExit/decideExit';

test('buildChartOrderModalData keeps exact single option contract and live price on NIFTY 50 25400 CE chart', () => {
  const bankNiftySignal: any = {
    id: 'SIG_BN',
    symbol: 'BANKNIFTY',
    name: 'BANKNIFTY',
    signalType: 'HOLD',
    recommendedOptionStrike: {
      optionSymbol: 'BANKNIFTY 63100 PE',
      ltp: 280,
      instrumentKey: 'NSE_FO|99999',
      lotSize: 30,
    },
  };

  const optionChainData: any = {
    underlyingSymbol: 'NIFTY 50',
    underlyingLTP: 25350,
    lotSize: 65,
    strikes: [
      { strikePrice: 23500, callLTP: 0, putLTP: 0, callInstrumentKey: 'NSE_FO|43921', lotSize: 65 },
      { strikePrice: 25400, callLTP: 158.25, putLTP: 142.1, callInstrumentKey: 'NSE_FO|64019', lotSize: 65 },
    ],
  };

  const res = buildChartOrderModalData({
    type: 'BUY',
    sym: 'NIFTY 50 25400 CE',
    prc: 158.25,
    selectedSymbol: 'NIFTY 50 25400 CE',
    selectedInstrumentKey: 'NSE_FO|64019',
    activeSignal: bankNiftySignal,
    optionChainData,
  });

  assert.equal(res.error, undefined);
  assert.equal(res.data.symbol, 'NIFTY 25400 CE');
  assert.equal(isCorruptedDoubleOptionSymbol(res.data.symbol), false);
  assert.equal(res.data.price, 158.25);
  assert.equal(res.data.instrumentKey, 'NSE_FO|64019');
  assert.equal(res.data.quantity, 65);
});

test('matchesUnderlyingForSignal never maps BANKNIFTY signal onto NIFTY 50 chart or NIFTY 25400 CE', () => {
  const bnSig: any = { symbol: 'BANKNIFTY', name: 'BANKNIFTY' };
  const niftySig: any = { symbol: 'NIFTY 50', name: 'NIFTY 50' };

  assert.equal(matchesUnderlyingForSignal('NIFTY 50 25400 CE', bnSig), false);
  assert.equal(matchesUnderlyingForSignal('NIFTY 50', bnSig), false);
  assert.equal(matchesUnderlyingForSignal('NIFTY 50 25400 CE', niftySig), true);
  assert.equal(matchesUnderlyingForSignal('NIFTY 50', niftySig), true);
});

test('buildChartOrderModalData refuses dummy Rs 100 fallback when Spot Index option LTP is missing', () => {
  const res = buildChartOrderModalData({
    type: 'BUY',
    sym: 'NIFTY 50',
    prc: 25350,
    selectedSymbol: 'NIFTY 50',
    optionChainData: {
      underlyingSymbol: 'NIFTY 50',
      underlyingLtp: 25350,
      lotSize: 65,
      strikes: [
        { strikePrice: 25350, callLTP: 0, putLTP: 0, callOI: 0, putOI: 0, lotSize: 65 },
      ],
    },
  });

  assert.ok(res.error, 'should surface error instead of substituting dummy ₹100');
  assert.equal(res.data.price, 0);
});

test('validatePaperOrderInput blocks double-strike symbols, stale ₹100 fallback quotes, and penny option short-sells', () => {
  const doubleStrike = validatePaperOrderInput({
    symbol: 'NIFTY 25400 CE 23500 CE',
    resolvedKey: 'NSE_FO|43921',
    price: 100,
    txType: 'BUY',
    quantity: 65,
  });
  assert.equal(doubleStrike.valid, false);
  assert.match(String(doubleStrike.error), /multi-strike/i);

  const stale100Fallback = validatePaperOrderInput({
    symbol: 'NIFTY 25400 CE',
    resolvedKey: 'NSE_FO|64019',
    price: 100,
    txType: 'BUY',
    quantity: 65,
    isClosing: false,
    liveQuoteLtp: 161.7,
  });
  assert.equal(stale100Fallback.valid, false);
  assert.match(String(stale100Fallback.error), /161\.70/);

  const pennyShortOpen = validatePaperOrderInput({
    symbol: 'NIFTY 25200 CE',
    resolvedKey: 'NSE_FO|55555',
    price: 0.25,
    txType: 'SELL',
    quantity: 65,
    isClosing: false,
    roundTripCharges: 71.0,
  });
  assert.equal(pennyShortOpen.valid, false);

  const pennyLongClose = validatePaperOrderInput({
    symbol: 'NIFTY 25200 CE',
    resolvedKey: 'NSE_FO|55555',
    price: 0.25,
    txType: 'SELL',
    quantity: 65,
    isClosing: true,
    roundTripCharges: 71.0,
  });
  assert.equal(pennyLongClose.valid, true);
});

test('sanitizeLoadedState removes corrupted double-strike open position and cancels its unclosed order', () => {
  paperPositions.length = 0;
  paperOrders.length = 0;
  paperTradeHistory.length = 0;

  paperPositions.push(
    {
      id: 'POS1798608125902',
      symbol: 'NIFTY 25400 CE 23500 CE',
      instrumentKey: 'NSE_FO|43921',
      quantity: 65,
      buyPrice: 100,
      currentLTP: 161.7,
      mode: 'PAPER_TRADING',
    },
    {
      id: 'POS_VALID_1',
      symbol: 'NIFTY 25400 CE',
      instrumentKey: 'NSE_FO|64019',
      quantity: 65,
      buyPrice: 158.25,
      currentLTP: 160,
      mode: 'PAPER_TRADING',
    },
  );
  paperOrders.push({
    id: 'ORD1798608125902',
    positionId: 'POS1798608125902',
    symbol: 'NIFTY 25400 CE 23500 CE',
    quantity: 65,
    price: 100,
    status: 'COMPLETE',
  });

  sanitizeLoadedState();

  assert.equal(paperPositions.length, 1);
  assert.equal(paperPositions[0].id, 'POS_VALID_1');
  assert.equal(paperOrders[0].status, 'CANCELLED');

  paperPositions.length = 0;
  paperOrders.length = 0;
});

test('handleShortOptionExit sets sub-rupee target properly and avoids 0-second negative-net THETA TARGET HIT exits', async () => {
  const pos: any = {
    id: 'POS_PENNY_SHORT',
    symbol: 'NIFTY 25200 CE',
    instrumentKey: 'NSE_FO|55555',
    type: 'SELL',
    transactionType: 'SELL',
    isOption: true,
    buyPrice: 0.3,
    currentLTP: 0.3,
    quantity: 65,
    mode: 'PAPER_TRADING',
    productType: 'INTRADAY',
  };

  const exited = await handleShortOptionExit(pos, {
    token: '',
    isEodSquareOff: false,
    isBtstHoldRecommended: false,
  });

  assert.equal(exited, false, '0-second short at ₹0.30 must NOT falsely exit on fake ₹1.00 target');
  assert.equal(pos.target, 0.17, 'decay target should be 55% of ₹0.30 = ₹0.17, not ₹1.00');
});

test('confirmStaticStopLossBreach prevents 1.3s flash exit on <10s entry from 1-tick underlying flicker', () => {
  const now = Date.now();
  const pos: any = { id: 'POS_FRESH_SL', openedAtMs: now - 1100 };
  const tracker: any = {};

  // Tick 1: sets breach start
  const tick1 = confirmStaticStopLossBreach({
    pos,
    trackerObj: tracker,
    isStaticSlBreachedNow: true,
    isUnderlyingParametersReversing: true,
    posPnL: -640,
    maxAllowedRupeeLoss: 800,
    openedMs: pos.openedAtMs,
  });
  assert.equal(tick1, false);

  // Tick 2 at 1.3s age (200ms after breach start): previously exited immediately; must hold!
  pos._slBreachAtMs = now - 200;
  const tick2 = confirmStaticStopLossBreach({
    pos,
    trackerObj: tracker,
    isStaticSlBreachedNow: true,
    isUnderlyingParametersReversing: true,
    posPnL: -640,
    maxAllowedRupeeLoss: 800,
    openedMs: pos.openedAtMs,
  });
  assert.equal(tick2, false, 'must wait >= 2s anti-wick confirmation on fresh <10s trades');

  // Tick 3 after >= 2s sustained breach -> confirmed
  pos._slBreachAtMs = now - 2100;
  const tick3 = confirmStaticStopLossBreach({
    pos,
    trackerObj: tracker,
    isStaticSlBreachedNow: true,
    isUnderlyingParametersReversing: true,
    posPnL: -640,
    maxAllowedRupeeLoss: 800,
    openedMs: pos.openedAtMs,
  });
  assert.equal(tick3, true);
});

test('computeOptionStopLossPlan preserves healthy 1.8% SL room (₹1,800) on 2-lot ₹1L SENSEX positions', () => {
  const plan = computeOptionStopLossPlan(405, 40, 12, 100000);
  assert.equal(plan.maxAllowedRupeeLoss, 1800);
  assert.equal(plan.staticStopLossPrice, 360);
});

test('decideOptionExit holds transient <6s reversal noise on mild -5.25% dip (Dec 29 SENSEX 82400 PE) then exits if sustained', async () => {
  botConfig.trailingStopLoss = true;
  botConfig.stopLossPercent = 12;

  const pos: any = {
    id: 'POS_SENSEX_SHAKEOUT',
    openedAtMs: Date.now() - 360_000,
    symbol: 'SENSEX 82400 PE',
    instrumentKey: 'BSE_FO|82400PE',
    quantity: 40,
    buyPrice: 405,
    currentLTP: 383.75, // -5.25%
    highestLTP: 406,
    type: 'BUY',
    mode: 'PAPER_TRADING',
    isOption: true,
    entryDelta: -0.48,
    entryIv: 18,
  };

  const reversingSig: any = {
    signalType: 'BUY',
    mtfConfirmation: { timeframe5m: 'BULLISH' },
    indicators: { emaCross: { ema9: 82500, ema21: 82400 }, supertrend: { signal: 'BUY' }, rsi: { value: 58 }, macd: { hist: 12 } },
  };

  const candles = [
    ['2026-12-29T11:55:00+05:30', 392, 394, 383, 383.75, 500],
    ['2026-12-29T11:54:00+05:30', 398, 400, 391, 392, 500],
    ['2026-12-29T11:53:00+05:30', 403, 405, 397, 398, 500],
  ];

  const decFirst = await decideOptionExit({
    pos,
    isEodSquareOff: false,
    isBtstHoldRecommended: false,
    latestUnderlyingSig: reversingSig,
    openedMs: pos.openedAtMs,
    optCandlesActive: candles,
    liveChainMetrics: { delta: -0.45, iv: 17.5, bidAskRatio: 0.4, underlyingLtp: 82420 },
  });

  assert.equal(decFirst.shouldSell, false, 'transient first tick reversal at -5.25% must hold for 6s persistence check');

  // Sustained past 6s -> now exit confirms
  pos._paramReversalSinceMs = Date.now() - 6500;
  const decSustained = await decideOptionExit({
    pos,
    isEodSquareOff: false,
    isBtstHoldRecommended: false,
    latestUnderlyingSig: reversingSig,
    openedMs: pos.openedAtMs,
    optCandlesActive: candles,
    liveChainMetrics: { delta: -0.45, iv: 17.5, bidAskRatio: 0.4, underlyingLtp: 82420 },
  });
  assert.equal(decSustained.shouldSell, true, 'sustained >=6s parameter reversal should exit');
});

test('computeAdaptiveProfitLock lifts GROWTH_SPACE soft floor above 22% on >=0.65R runners like Dec 29 SENSEX 82700 PE (+₹1,276.55)', () => {
  const res = computeAdaptiveProfitLock({
    isMicroDeployedOpt: false,
    buyPrice: 462.5,
    ltp: 506.0,
    qty: 40,
    roundTripTax: 103.45,
    maxAllowedRupeeLoss: 1800,
    breakEvenWithBrokerage: 465.09,
    minZeroLossPrice: 465.87,
    avgOptionAtr: 8.0,
    peakLtp: 510.0,
    peakGainPct: 10.27,
    peakNetProfit: 1796.55,
    posNetPnL: 1636.55,
    dropFromPeakPct: 0.78,
    isOptionClimaxReversal: false,
    isOption1mBreakingDown: false,
    isOption1mTrendIntact: true,
    has5mStructure: true,
    is5mTrendIntact: true,
    isUnderlyingParametersReversing: false,
    isUnderlying5mStillAligned: true,
    isUnderlyingAtExtremeExhaustion: false,
  });

  assert.equal(res.active, true);
  assert.equal(res.mode, 'GROWTH_SPACE');
  assert.ok(res.lockFraction >= 0.28, `expected > 22% scaled soft floor on 1.0R winner, got ${res.lockFraction}`);
  assert.ok(res.lockedProfitFloorRupees >= 500, `expected locked floor >= ₹500, got ₹${res.lockedProfitFloorRupees}`);
});

test('validateManualOrderDraft blocks unpriced ₹0.00 drafts and corrupted multi-strike option drafts', async () => {
  const { validateManualOrderDraft } = await import('../../src/components/order/orderRules');
  const unpriced = validateManualOrderDraft({
    symbol: 'NIFTY 25400 CE',
    effectivePrice: 0,
    isSpotIndex: false,
    isOptionOrFo: true,
    transactionType: 'BUY',
    productType: 'INTRADAY',
    mode: 'PAPER_TRADING',
    estimatedMargin: 0,
    effectiveAvailableBalance: 100000,
    language: 'en',
  });
  assert.equal(unpriced.blocked, true);

  const doubleOpt = validateManualOrderDraft({
    symbol: 'NIFTY 25400 CE 23500 CE',
    effectivePrice: 158.25,
    isSpotIndex: false,
    isOptionOrFo: true,
    transactionType: 'BUY',
    productType: 'INTRADAY',
    mode: 'PAPER_TRADING',
    estimatedMargin: 10300,
    effectiveAvailableBalance: 100000,
    language: 'en',
  });
  assert.equal(doubleOpt.blocked, true);
});

test('computeAdaptiveProfitLock does NOT arm premature COST_FLOOR on Dec 30 SENSEX +5.6% STEADY_HOLD pop', () => {
  const res = computeAdaptiveProfitLock({
    isMicroDeployedOpt: false,
    buyPrice: 274.85,
    ltp: 282.0,
    qty: 20,
    roundTripTax: 79.85,
    maxAllowedRupeeLoss: 900,
    breakEvenWithBrokerage: 278.84,
    minZeroLossPrice: 279.67,
    avgOptionAtr: 8.5,
    peakLtp: 290.25,
    peakGainPct: 5.6,
    peakNetProfit: 227.67,
    posNetPnL: 63.15,
    dropFromPeakPct: 2.84,
    isOptionClimaxReversal: false,
    isOption1mBreakingDown: false,
    isOption1mTrendIntact: true,
    has5mStructure: true,
    is5mTrendIntact: true,
    isUnderlyingParametersReversing: false,
    isUnderlying5mStillAligned: true,
    isUnderlyingAtExtremeExhaustion: false,
    liveParameterAudit: {
      regime: 'STEADY_HOLD',
      regimeMl: 'STEADY_HOLD',
      shouldExpandTarget: false,
      targetExpansionMult: 1.0,
      shouldTightenSl: false,
      slTightenFactor: 1.0,
      shouldEarlyReversalExit: false,
      reasonEn: 'Steady Hold',
      reasonMl: 'Steady Hold',
      metrics: {
        delta: 0.48,
        gamma: 0.001,
        theta: -12,
        iv: 15,
        ivChangePct: 0,
        oi: 100000,
        oiChange: 0,
        volume: 500000,
        bidAskRatio: 1.0,
        callWallStrike: 83000,
        putWallStrike: 82000,
        underlyingLtp: 82476.18,
        nearOiWall: false,
      },
      updatedAt: '11:00:49 am',
    },
  });

  assert.equal(res.active, false);
  assert.equal(res.mode, 'INACTIVE');
  assert.equal(res.adaptiveStopLossPrice, 0);
});

test('decideOptionExit applies 1.8s anti-wick confirmation when cost-floor SL sits at buyPrice under intact structure', async () => {
  botConfig.trailingStopLoss = true;
  botConfig.stopLossPercent = 12;

  const pos: any = {
    id: 'POS_COST_FLOOR_WICK',
    openedAtMs: Date.now() - 120_000,
    symbol: 'SENSEX 82500 CE',
    instrumentKey: 'BSE_FO|821777',
    quantity: 20,
    buyPrice: 274.85,
    currentLTP: 274.85,
    highestLTP: 290.25,
    lockedStopLossPrice: 274.85,
    type: 'BUY',
    mode: 'PAPER_TRADING',
    isOption: true,
    entryDelta: 0.48,
    entryIv: 15,
  };

  const healthySig: any = {
    signalType: 'BUY',
    mtfConfirmation: { timeframe5m: 'BULLISH' },
    indicators: { emaCross: { ema9: 82550, ema21: 82400 }, supertrend: { signal: 'BUY' }, rsi: { value: 60 }, macd: { hist: 15 } },
  };

  const candles = [
    ['2026-12-30T11:00:00+05:30', 284, 286, 274.5, 278, 500],
    ['2026-12-30T10:59:00+05:30', 275, 290.25, 274.85, 284, 500],
  ];

  const decFirstTick = await decideOptionExit({
    pos,
    isEodSquareOff: false,
    isBtstHoldRecommended: false,
    latestUnderlyingSig: healthySig,
    openedMs: pos.openedAtMs,
    optCandlesActive: candles,
    liveChainMetrics: { delta: 0.48, iv: 15, bidAskRatio: 1.05, underlyingLtp: 82480 },
  });

  assert.equal(decFirstTick.shouldSell, false, 'first tick touch of buyPrice cost-floor SL should hold 1.8s anti-wick');
});

test('closePaperOptionPosition deletes livePositionStateTracker keys so locked SL never leaks to re-entries', async () => {
  const { livePositionStateTracker } = await import('../state');
  const { closePaperOptionPosition } = await import('../services/bot/positionMonitor/optionExit/closePaperOptionPosition');

  paperPositions.length = 0;
  paperOrders.length = 0;
  const pos: any = {
    id: 'POS_TRACKER_CLEANUP',
    symbol: 'SENSEX 82500 CE',
    instrumentKey: 'BSE_FO|821777',
    productType: 'INTRADAY',
    quantity: 20,
    buyPrice: 274.85,
    currentLTP: 290,
    highestLTP: 295,
    mode: 'PAPER_TRADING',
  };
  paperPositions.push(pos);
  livePositionStateTracker['BSE_FO|821777|I'] = { lockedStopLossPrice: 280, highestLTP: 295 } as any;
  livePositionStateTracker['BSE_FO|821777'] = { lockedStopLossPrice: 280, highestLTP: 295 } as any;
  livePositionStateTracker['POS_TRACKER_CLEANUP'] = { lockedStopLossPrice: 280, highestLTP: 295 } as any;

  closePaperOptionPosition({
    pos,
    finalExecExitPrice: 290,
    finalGrossPnL: 303,
    finalBrokerage: 80,
    finalNetPnL: 223,
    sellReason: 'Target hit',
  });

  assert.equal(livePositionStateTracker['BSE_FO|821777|I'], undefined);
  assert.equal(livePositionStateTracker['BSE_FO|821777'], undefined);
  assert.equal(livePositionStateTracker['POS_TRACKER_CLEANUP'], undefined);

  paperPositions.length = 0;
  paperOrders.length = 0;
});

test('translateExitReason distinguishes Smart Stop at Cost (0% gross / brokerage loss) from Breakeven Exit', async () => {
  const { translateExitReason } = await import('../../src/components/orderbook/tradeUtils');
  const mlLabel = translateExitReason(
    '[SMART STOP HIT] Price dropped below Auto-SL ₹274.85 (0.00%). Exited early to minimize loss.',
    'ml',
    -79.85,
    0,
  );
  const enLabel = translateExitReason(
    '[SMART STOP HIT] Price dropped below Auto-SL ₹274.85 (0.00%). Exited early to minimize loss.',
    'en',
    -79.85,
    0,
  );
  const enTinyPosGross = translateExitReason(
    '[SMART STOP HIT] Price dropped below Auto-SL ₹274.85 (0.00%).',
    'en',
    -78.85,
    1.0,
  );

  assert.match(mlLabel, /സ്റ്റോപ്പ്-ലോസ്/);
  assert.match(enLabel, /Stop-Loss at Cost/i);
  assert.match(enTinyPosGross, /Stop-Loss at Cost/i);
});

