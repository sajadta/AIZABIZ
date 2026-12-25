import test from 'node:test';
import assert from 'node:assert/strict';
import { computeTrailingStopLadder } from '../services/bot/positionMonitor/trailingLadder';
import { evaluateLivePositionParameters } from '../services/bot/positionMonitor/optionExit/liveParameterAnalysis';
import { evaluateOptionExitRules } from '../services/bot/positionMonitor/optionExit/exitRules';
import { syncExitReasonNetPnl } from '../services/bot/positionMonitor/optionExit';
import { scoreStrikeCandidate } from '../services/bot/entryScan/strikeScoring';
import { parseSafeTimestamp } from '../services/persistence';
import {
  buildTradeForensics,
  isSyntheticTestTrade,
} from '../routes/bot/supervisor/auditReport/tradeForensics';
import { getCapitalTierOptionConstraints } from '../lib/optionTradeRules/capitalTier';
import { computeOptionStopLossPlan } from '../services/bot/positionMonitor/stopLoss';

test('trailingLadder does not strangle high-premium SENSEX trades on tiny +2.5% to +5.3% moves', () => {
  // Exact replay of Dec 15 SENSEX 84700 PE: ₹488.80 -> peak ₹500.80 (+2.5%, +₹152.72 net)
  const dec15Sl = computeTrailingStopLadder({
    staticStopLossPrice: 456.3,
    isMicroDeployedOpt: false,
    avgOptionAtr: 6,
    ltp: 500.8,
    buyPrice: 488.8,
    posNetPnL: 152.72,
    peakNetProfit: 152.72,
    peakGainPct: 2.5,
    peakLtp: 500.8,
    breakEvenWithBrokerage: 493.15,
    minZeroLossPrice: 494.47,
  });
  assert.equal(dec15Sl, 456.3, 'should not lock tight stop at +2.5% peak noise');

  // Exact replay of Dec 21 SENSEX 83400 PE: ₹497.50 -> peak ₹523.70 (+5.3%, +₹435.99 net)
  const dec21Sl = computeTrailingStopLadder({
    staticStopLossPrice: 465.0,
    isMicroDeployedOpt: false,
    avgOptionAtr: 7,
    ltp: 523.7,
    buyPrice: 497.5,
    posNetPnL: 435.99,
    peakNetProfit: 435.99,
    peakGainPct: 5.3,
    peakLtp: 523.7,
    breakEvenWithBrokerage: 501.88,
    minZeroLossPrice: 503.2,
  });
  assert.ok(
    dec21Sl <= 503.2,
    `at +5.3% peak, SL should protect breakeven at most instead of choking at ₹511.06, got ${dec21Sl}`,
  );
});

test('liveParameterAnalysis gives 6.5% breathing room on standalone seller-wall blips while trend stays intact', () => {
  // Exact replay of Dec 21 NIFTY 25650 PE & Dec 23 BANKNIFTY 62500 CE:
  // standalone top-of-book seller blip with intact 1m trend & aligned underlying
  const audit = evaluateLivePositionParameters({
    pos: {
      buyPrice: 115.7,
      symbol: 'NIFTY 25650 PE',
      entryDelta: -0.49,
      entryIv: 15.5,
      entryBidAskRatio: 1.0,
    },
    ltp: 127.45,
    highestLtp: 127.45,
    pnlPercent: 10.16,
    tradeAgeSeconds: 120,
    isCallOption: false,
    isUnderlyingParametersReversing: false,
    isOption1mTrendIntact: true,
    isOptionClimaxReversal: false,
    isOption1mBreakingDown: false,
    liveChainMetrics: {
      delta: -0.52,
      iv: 15.6,
      bidAskRatio: 0.09,
      callWallStrike: 26000,
      putWallStrike: 25200,
      underlyingLtp: 25600,
    },
  });
  assert.equal(audit.regime, 'WALL_CAUTION');
  assert.equal(
    audit.slTightenFactor,
    0.935,
    'unconfirmed seller blip must keep 6.5% breathing room so winners are not choked early',
  );

  // When a 2nd confirmation arrives (e.g. near OI wall), SL must immediately tighten to 0.975
  const confirmed = evaluateLivePositionParameters({
    pos: {
      buyPrice: 513.45,
      symbol: 'BANKNIFTY 62500 CE',
      entryDelta: 0.52,
      entryIv: 15.0,
      entryBidAskRatio: 1.1,
    },
    ltp: 562.8,
    highestLtp: 562.8,
    pnlPercent: 9.61,
    tradeAgeSeconds: 116,
    isCallOption: true,
    isUnderlyingParametersReversing: false,
    isOption1mTrendIntact: true,
    isOptionClimaxReversal: false,
    isOption1mBreakingDown: false,
    liveChainMetrics: {
      delta: 0.56,
      iv: 15.2,
      bidAskRatio: 0.35,
      callWallStrike: 62550,
      putWallStrike: 62000,
      underlyingLtp: 62520,
    },
  });
  assert.equal(confirmed.regime, 'WALL_CAUTION');
  assert.equal(
    confirmed.slTightenFactor,
    0.975,
    'confirmed seller wall + OI wall must tighten SL immediately to protect profit',
  );
});

test('evaluateOptionExitRules enforces brokerage-aware NET risk cap instead of letting gross cap bleed extra brokerage', () => {
  // SENSEX 84500 CE: ₹528.50 x 20, maxAllowedRupeeLoss = 650, brokerage = 87.22
  // At ltp = 500.00 -> gross = -570, net = -657.22 (already exceeded ₹650 NET cap!)
  const res = evaluateOptionExitRules({
    pos: { buyPrice: 528.5, symbol: 'SENSEX 84500 CE' },
    ltp: 500.0,
    qty: 20,
    pnlPercent: -5.39,
    peakLtp: 532.2,
    peakGainPct: 0.7,
    peakNetProfit: 0,
    dropFromPeakPct: 6.05,
    posPnL: -570,
    posNetPnL: -657.22,
    roundTripTax: 87.22,
    staticStopLossPrice: 496.0,
    dynamicStopLossPrice: 496.0,
    minZeroLossPrice: 534.0,
    maxAllowedRupeeLoss: 650,
    forecastedMaxPrice: 660,
    isStaticSlConfirmed: false,
    isStaticSlBreachedNow: false,
    isInitialWiggleProtected: false,
    tradeAgeSeconds: 180,
    openedMs: Date.now() - 180_000,
    isShortPosition: false,
    isMicroDeployedOpt: false,
    isSmallCapitalSafeZone: false,
    isOptionClimaxReversal: false,
    isOption1mBreakingDown: false,
    isUnderlyingParametersReversing: false,
    underlyingReversalDetails: '',
    isEodSquareOff: false,
  });
  assert.equal(res.shouldSell, true);
  assert.match(res.sellReason, /STRICT NET RISK CAP STOP-LOSS/);
});

test('syncExitReasonNetPnl aligns reason string with final exit brokerage', () => {
  const stale =
    '[MAXIMUM PROFIT RATCHET LOCKED] Price reached peak of ₹127.45 (+10.2%) and hit trailing Stop-Loss at ₹124.26. Secured +₹466.32 NET PROFIT (+7.4%) after full brokerage!';
  const synced = syncExitReasonNetPnl(stale, 466.71, 7.398);
  assert.match(synced, /Secured \+₹466\.71 NET PROFIT \(\+7\.4%\)/);
});

test('scoreStrikeCandidate penalizes >85% capital concentration on accounts <= ₹20,000', () => {
  const tierCfg = {
    tier: 'STANDARD',
    minLtp: 5,
    minDelta: 0.2,
    maxBrokerageDragPct: 0.3,
    getMinReqNetProfit: () => 300,
  };
  const shared = {
    mode: 'PAPER_TRADING',
    tierCfg,
    effectiveCapital: 10000,
    fitsCapital: true,
    absDelta: 0.5,
    strikeBrokerageDragPct: 0.02,
    roiPotentialPct: 20,
    estimatedBrokerage: 87,
    expectedNetProfit: 900,
    configuredMinProfit: 300,
    bidAskSpreadPct: 0.4,
    iv: 16,
    volume: 100000,
    oi: 200000,
    closePrice: 480,
    distRatio: 0.002,
    isSmallCapitalAccount: false,
    cheapestSkippedStrikeForCap: null,
  };
  const concentrated = scoreStrikeCandidate({
    ...shared,
    ltp: 495,
    entryRequiredCashForStrike: 9950,
    totalRequiredWithBrokerage: 9987,
    strike: { strikePrice: 83400, optType: 'PE', lotSize: 20, delta: -0.5, gamma: 0.0003, theta: -75, oneLotCost: 9900 },
  });
  const balanced = scoreStrikeCandidate({
    ...shared,
    ltp: 115,
    closePrice: 110,
    entryRequiredCashForStrike: 7520,
    totalRequiredWithBrokerage: 7590,
    strike: { strikePrice: 25650, optType: 'PE', lotSize: 65, delta: -0.5, gamma: 0.0012, theta: -15, oneLotCost: 7475 },
  });
  assert.ok(
    balanced.score > concentrated.score + 200,
    `balanced (${balanced.score}) must strongly outscore concentrated (${concentrated.score})`,
  );
});

test('parseSafeTimestamp parses numeric millisecond strings and buildTradeForensics excludes [TEST EXIT] rows', () => {
  const parsed = parseSafeTimestamp('1797826028288');
  assert.ok(parsed, 'must parse numeric string epoch ms');
  assert.equal(parsed!.getTime(), 1797826028288);
  assert.equal(parseSafeTimestamp('9:37:08 am'), null);

  assert.equal(isSyntheticTestTrade({ exitReason: '[TEST EXIT]' }), true);
  assert.equal(isSyntheticTestTrade({ exitReason: '[MAXIMUM PROFIT RATCHET LOCKED]' }), false);

  const forensics = buildTradeForensics({
    maxCapitalPerTrade: 10000,
    historyList: [
      {
        id: 'POS_REAL_1',
        symbol: 'NIFTY 25650 PE',
        quantity: 65,
        buyPrice: 115.7,
        sellPrice: 124.26,
        highestLTP: 127.45,
        realizedPnL: 556.4,
        brokerageCharges: 89.69,
        netRealizedPnL: 466.71,
        exitReason: '[MAXIMUM PROFIT RATCHET LOCKED]',
        closeTime: '2026-12-21T04:09:08.796Z',
      },
      {
        id: 'POS_TEST_1',
        symbol: 'NIFTY 26500 CE',
        quantity: 65,
        buyPrice: 50,
        sellPrice: 75,
        highestLTP: 75,
        realizedPnL: 1625,
        brokerageCharges: 78,
        netRealizedPnL: 1547,
        exitReason: '[TEST EXIT]',
        closeTime: '2026-12-10T11:23:41.184Z',
      },
    ],
  });
  assert.equal(forensics.totalTrades, 1);
  assert.equal(forensics.excludedTestTradesCount, 1);
  assert.equal(forensics.netPnLTotal, 466.71);
});

test('capitalTier raises STANDARD liquidity and delta floors to block thin MIDCPNIFTY contracts', () => {
  const midcapTier = getCapitalTierOptionConstraints(13000, false, 'MIDCPNIFTY');
  assert.equal(midcapTier.tier, 'STANDARD');
  assert.ok(midcapTier.minDelta >= 0.44, `expected minDelta >= 0.44, got ${midcapTier.minDelta}`);
  assert.ok(
    midcapTier.minVolume > 84840 && midcapTier.minOi > 45120,
    `thin MIDCPNIFTY (vol 84840, OI 45120) must be blocked by STANDARD floors`,
  );

  const niftyTier = getCapitalTierOptionConstraints(13000, false, 'NIFTY');
  assert.ok(niftyTier.minVolume >= 300000);
  assert.ok(niftyTier.minOi >= 150000);
});

test('computeOptionStopLossPlan caps STANDARD max rupee loss at ₹390', () => {
  const plan = computeOptionStopLossPlan(104.95, 120, 12);
  assert.equal(plan.maxAllowedRupeeLoss, 390);
  assert.ok(plan.optionSlPoints * plan.qty <= 390.5);
});

test('evaluateOptionExitRules triggers 7m stagnation time-stop cut only when underlying reverses and momentum breaks', () => {
  const baseInput = {
    pos: { buyPrice: 104.95, symbol: 'MIDCPNIFTY 14450 PE' },
    ltp: 103.6,
    qty: 120,
    pnlPercent: -1.29,
    peakLtp: 105.3,
    peakGainPct: 0.33,
    peakNetProfit: 0,
    dropFromPeakPct: 1.61,
    posPnL: -162,
    posNetPnL: -261,
    roundTripTax: 99,
    staticStopLossPrice: 100.95,
    dynamicStopLossPrice: 100.95,
    minZeroLossPrice: 106.0,
    maxAllowedRupeeLoss: 480,
    forecastedMaxPrice: 138.68,
    isStaticSlConfirmed: false,
    isStaticSlBreachedNow: false,
    isInitialWiggleProtected: false,
    isShortPosition: false,
    isMicroDeployedOpt: false,
    isSmallCapitalSafeZone: false,
    isOptionClimaxReversal: false,
    isOption1mBreakingDown: false,
    isOption1mTrendIntact: false,
    isUnderlyingParametersReversing: false,
    underlyingReversalDetails: '',
    isEodSquareOff: false,
  };

  // At 185s with no underlying reversal, hold and let the trade breathe
  const earlyHold = evaluateOptionExitRules({
    ...baseInput,
    tradeAgeSeconds: 185,
    openedMs: Date.now() - 185_000,
  });
  assert.equal(earlyHold.shouldSell, false, 'should not cut stagnation trades at 3m without reversal');

  // At 425s (7m+) with underlying reversing and weak 1m trend, cut before full SL
  const res = evaluateOptionExitRules({
    ...baseInput,
    tradeAgeSeconds: 425,
    openedMs: Date.now() - 425_000,
    isUnderlyingParametersReversing: true,
    underlyingReversalDetails: 'Underlying turned bullish',
  });
  assert.equal(res.shouldSell, true);
  assert.match(res.sellReason, /\[STAGNATION TIME-STOP CUT\]/);

  const synced = syncExitReasonNetPnl(res.sellReason, -265.4, -1.35);
  assert.match(synced, /Cut early at Net -₹265\.40/);
});

test('syncExitReasonNetPnl converts smart stop wording into BREAKEVEN PROFIT LOCK when net >= 0', () => {
  const legacy = '[SMART STOP HIT] Price dropped below Auto-SL ₹451.46 (0.50%). Exited early to minimize loss.';
  const synced = syncExitReasonNetPnl(legacy, 0.53, 0.96);
  assert.match(synced, /^\[BREAKEVEN PROFIT LOCK\]/);
  assert.match(synced, /\+₹0\.53/);
});

test('scoreStrikeCandidate penalizes >80% capital concentration on accounts <= ₹25,000', () => {
  const tierCfg = {
    tier: 'STANDARD',
    minLtp: 25,
    minDelta: 0.44,
    maxBrokerageDragPct: 0.06,
    getMinReqNetProfit: () => 250,
  };
  const shared = {
    mode: 'PAPER_TRADING',
    tierCfg,
    effectiveCapital: 13500,
    fitsCapital: true,
    absDelta: 0.5,
    strikeBrokerageDragPct: 0.01,
    roiPotentialPct: 20,
    estimatedBrokerage: 90,
    expectedNetProfit: 900,
    configuredMinProfit: 250,
    bidAskSpreadPct: 0.4,
    iv: 15,
    volume: 500000,
    oi: 500000,
    closePrice: 100,
    distRatio: 0.002,
    isSmallCapitalAccount: false,
    cheapestSkippedStrikeForCap: null,
  };
  const overConcentrated = scoreStrikeCandidate({
    ...shared,
    ltp: 105,
    entryRequiredCashForStrike: 12600,
    totalRequiredWithBrokerage: 12699, // 94% of 13,500
    strike: { strikePrice: 14450, optType: 'PE', lotSize: 120, delta: -0.5, gamma: 0.0012, theta: -8, oneLotCost: 12600 },
  });
  const balanced = scoreStrikeCandidate({
    ...shared,
    ltp: 105,
    entryRequiredCashForStrike: 6825,
    totalRequiredWithBrokerage: 6915, // 51% of 13,500
    strike: { strikePrice: 25600, optType: 'PE', lotSize: 65, delta: -0.5, gamma: 0.0012, theta: -8, oneLotCost: 6825 },
  });
  assert.ok(balanced.score > overConcentrated.score + 200);
});

test('trailingLadder lets Dec 21 SENSEX 83300 PE (+5.1% spike) breathe at static SL below +6.5%/+₹350', () => {
  const sl = computeTrailingStopLadder({
    staticStopLossPrice: 429.15,
    isMicroDeployedOpt: false,
    avgOptionAtr: 8,
    ltp: 455.0,
    buyPrice: 447.15,
    posNetPnL: 71,
    peakNetProfit: 371,
    peakGainPct: 5.11,
    peakLtp: 470.0,
    breakEvenWithBrokerage: 451.46,
    minZeroLossPrice: 454.0,
    isPeakExhaustion: true,
    dynamicPeakPullbackPct: 2.5,
  });
  assert.equal(sl, 429.15, `expected static SL 429.15 below +6.5% so normal pullbacks do not choke rallies, got ${sl}`);
});

test('evaluateOptionExitRules does not let Rule 2 fire [SMART STOP HIT] on an unconfirmed 1-tick wick at static SL', () => {
  // Exact replay of Dec 22 SENSEX 82900 PE: buy 395.05, static SL 375.55, 1-tick wick to 374.60
  const res = evaluateOptionExitRules({
    pos: { buyPrice: 395.05, symbol: 'SENSEX 82900 PE' },
    ltp: 374.6,
    qty: 20,
    pnlPercent: -5.18,
    peakLtp: 395.05,
    peakGainPct: 0,
    peakNetProfit: 0,
    dropFromPeakPct: 5.18,
    posPnL: -409,
    posNetPnL: -492,
    roundTripTax: 83,
    staticStopLossPrice: 375.55,
    dynamicStopLossPrice: 375.55,
    minZeroLossPrice: 400.4,
    maxAllowedRupeeLoss: 390,
    forecastedMaxPrice: 520,
    isStaticSlConfirmed: false,
    isStaticSlBreachedNow: true,
    isInitialWiggleProtected: true,
    tradeAgeSeconds: 100,
    openedMs: Date.now() - 100_000,
    isShortPosition: false,
    isMicroDeployedOpt: false,
    isSmallCapitalSafeZone: false,
    isOptionClimaxReversal: false,
    isOption1mBreakingDown: false,
    isOption1mTrendIntact: true,
    isUnderlyingParametersReversing: false,
    underlyingReversalDetails: '',
    isEodSquareOff: false,
  });
  assert.equal(res.shouldSell, false, 'should wait for 3.5s breach confirmation instead of exiting on a 1-tick wick');
});

test('evaluateOptionExitRules holds unconfirmed 1-tick wick at netRiskCapExceeded and exits once confirmed or severe', () => {
  // Exact replay of Dec 22 SENSEX 82800 PE: buy 380.25, 1-tick low 364.90 (gross -307, net -390)
  const base = {
    pos: { buyPrice: 380.25, symbol: 'SENSEX 82800 PE' },
    ltp: 364.9,
    qty: 20,
    pnlPercent: -4.04,
    peakLtp: 392.9,
    peakGainPct: 3.33,
    peakNetProfit: 169.27,
    dropFromPeakPct: 7.13,
    posPnL: -307,
    posNetPnL: -390.5,
    roundTripTax: 83.5,
    staticStopLossPrice: 360.75,
    dynamicStopLossPrice: 360.75,
    minZeroLossPrice: 385.5,
    maxAllowedRupeeLoss: 390,
    forecastedMaxPrice: 494,
    isStaticSlConfirmed: false,
    isStaticSlBreachedNow: false,
    isInitialWiggleProtected: false,
    tradeAgeSeconds: 193,
    openedMs: Date.now() - 193_000,
    isShortPosition: false,
    isMicroDeployedOpt: false,
    isSmallCapitalSafeZone: false,
    isOptionClimaxReversal: false,
    isOption1mBreakingDown: false,
    isOption1mTrendIntact: true,
    isUnderlyingParametersReversing: false,
    underlyingReversalDetails: '',
    isEodSquareOff: false,
  };
  assert.equal(
    evaluateOptionExitRules({ ...base, isNetRiskCapConfirmed: false }).shouldSell,
    false,
    'unconfirmed 1-tick low must not trigger net risk cap exit',
  );
  assert.equal(
    evaluateOptionExitRules({ ...base, isNetRiskCapConfirmed: true }).shouldSell,
    true,
    'confirmed 3.5s breach must trigger net risk cap exit',
  );
  assert.equal(
    evaluateOptionExitRules({ ...base, posPnL: -370, posNetPnL: -453.5, isNetRiskCapConfirmed: false }).shouldSell,
    true,
    'severe >=1.15x breach must bypass wait for capital safety',
  );
});

test('evaluateOptionExitRules Rule 2 reports ratcheted buyPrice floor instead of static SL on soft cost-floor exit', () => {
  const res = evaluateOptionExitRules({
    pos: { buyPrice: 145.95, symbol: 'NIFTY 25400 PE' },
    ltp: 145.9,
    qty: 65,
    pnlPercent: -0.03,
    peakLtp: 152.5,
    peakGainPct: 4.49,
    peakNetProfit: 333,
    dropFromPeakPct: 4.33,
    posPnL: -3.25,
    posNetPnL: -95.8,
    roundTripTax: 92.55,
    staticStopLossPrice: 139.95,
    dynamicStopLossPrice: 145.95,
    minZeroLossPrice: 147.8,
    maxAllowedRupeeLoss: 390,
    forecastedMaxPrice: 186.8,
    isStaticSlConfirmed: false,
    isStaticSlBreachedNow: false,
    isInitialWiggleProtected: false,
    tradeAgeSeconds: 180,
    openedMs: Date.now() - 180_000,
    isShortPosition: false,
    isMicroDeployedOpt: false,
    isSmallCapitalSafeZone: false,
    isOptionClimaxReversal: false,
    isOption1mBreakingDown: false,
    isOption1mTrendIntact: true,
    isUnderlyingParametersReversing: false,
    underlyingReversalDetails: '',
    isEodSquareOff: false,
  });
  assert.equal(res.shouldSell, true);
  assert.match(res.sellReason, /0\.00%/, `expected 0.00% cost-floor exit reason, got: ${res.sellReason}`);
});

test('evaluateOptionExitRules lets intact ₹1L rallies run past small rupee peaks and 18m consolidation', () => {
  // Rule 3: ₹1L account (maxAllowedRupeeLoss = 1800), peakNet = +₹2,600 (~1.44R, +14% gain),
  // 7.6% healthy pullback while underlying & 1m trend remain fully intact -> HOLD!
  const rallyHold = evaluateOptionExitRules({
    pos: { buyPrice: 100, symbol: 'NIFTY 25300 PE' },
    ltp: 106,
    qty: 195,
    pnlPercent: 6.0,
    peakLtp: 114.8,
    peakGainPct: 14.8,
    peakNetProfit: 2740,
    dropFromPeakPct: 7.67,
    dynamicPeakPullbackPct: 2.5,
    posPnL: 1170,
    posNetPnL: 1020,
    roundTripTax: 150,
    staticStopLossPrice: 90.77,
    dynamicStopLossPrice: 102.0,
    minZeroLossPrice: 101.0,
    maxAllowedRupeeLoss: 1800,
    forecastedMaxPrice: 145,
    isStaticSlConfirmed: false,
    isStaticSlBreachedNow: false,
    isInitialWiggleProtected: false,
    tradeAgeSeconds: 240,
    openedMs: Date.now() - 240_000,
    isShortPosition: false,
    isMicroDeployedOpt: false,
    isSmallCapitalSafeZone: false,
    isOptionClimaxReversal: false,
    isOption1mBreakingDown: false,
    isOption1mTrendIntact: true,
    isUnderlyingParametersReversing: false,
    underlyingReversalDetails: '',
    isEodSquareOff: false,
  });
  assert.equal(rallyHold.shouldSell, false, 'Rule 3 must not harvest a healthy pullback while rally trend is intact');

  // Rule 6: Held 20m in profit on non-0DTE day while underlying & 1m trend remain intact -> HOLD!
  const stagHold = evaluateOptionExitRules({
    pos: { buyPrice: 100, symbol: 'NIFTY 25300 PE', expiryDate: '2099-12-31' },
    ltp: 103.5,
    qty: 130,
    pnlPercent: 3.5,
    peakLtp: 103.8,
    peakGainPct: 3.8,
    peakNetProfit: 390,
    dropFromPeakPct: 0.3,
    posPnL: 455,
    posNetPnL: 340,
    roundTripTax: 115,
    staticStopLossPrice: 86.15,
    dynamicStopLossPrice: 86.15,
    minZeroLossPrice: 101.2,
    maxAllowedRupeeLoss: 1800,
    forecastedMaxPrice: 140,
    isStaticSlConfirmed: false,
    isStaticSlBreachedNow: false,
    isInitialWiggleProtected: false,
    tradeAgeSeconds: 1200,
    openedMs: Date.now() - 1_200_000,
    isShortPosition: false,
    isMicroDeployedOpt: false,
    isSmallCapitalSafeZone: false,
    isOptionClimaxReversal: false,
    isOption1mBreakingDown: false,
    isOption1mTrendIntact: true,
    isUnderlyingParametersReversing: false,
    underlyingReversalDetails: '',
    isEodSquareOff: false,
  });
  assert.equal(stagHold.shouldSell, false, 'Rule 6 must not close non-0DTE trade while trend remains intact');
});
