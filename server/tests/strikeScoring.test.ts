import test from 'node:test';
import assert from 'node:assert/strict';
import { scoreStrikeCandidate } from '../services/bot/entryScan/strikeScoring';
import { evaluateCandidateCosting } from '../services/bot/entryScan/candidateCosting';
import { evaluateOptionEntrySetup } from '../services/bot/entryScan/optionEntrySetup';

const tierCfg = {
  tier: 'STANDARD',
  minLtp: 5,
  minDelta: 0.2,
  maxBrokerageDragPct: 0.3,
  getMinReqNetProfit: () => 300,
};

const base = {
  mode: 'PAPER_TRADING',
  tierCfg,
  effectiveCapital: 10000,
  entryRequiredCashForStrike: 3000,
  totalRequiredWithBrokerage: 3100,
  fitsCapital: true,
  ltp: 60,
  absDelta: 0.5,
  strikeBrokerageDragPct: 0.05,
  roiPotentialPct: 30,
  estimatedBrokerage: 72,
  expectedNetProfit: 900,
  configuredMinProfit: 300,
  bidAskSpreadPct: 0.4,
  iv: 20,
  volume: 20000,
  oi: 80000,
  closePrice: 55,
  distRatio: 0.002,
  isSmallCapitalAccount: false,
  strike: {
    strikePrice: 25000,
    optType: 'CE',
    lotSize: 75,
    delta: 0.5,
    gamma: 0.001,
    theta: -8,
    oneLotCost: 3000,
  },
  cheapestSkippedStrikeForCap: null,
};

test('scoreStrikeCandidate rewards an affordable near-ATM strike', () => {
  const res = scoreStrikeCandidate(base);
  assert.equal(res.skip, false);
  assert.ok(res.score > 500, `expected a strong score, got ${res.score}`);
});

test('scoreStrikeCandidate skips a strike that exceeds available capital', () => {
  const res = scoreStrikeCandidate({ ...base, fitsCapital: false, effectiveCapital: 1000 });
  assert.equal(res.skip, true);
});

test('scoreStrikeCandidate records the cheapest affordable-quality strike skipped for capital', () => {
  const res = scoreStrikeCandidate({ ...base, fitsCapital: false, effectiveCapital: 1000 });
  assert.equal(res.skip, true);
  assert.ok(res.cheapestSkippedStrikeForCap);
  assert.equal(res.cheapestSkippedStrikeForCap.strikePrice, 25000);
  assert.equal(res.cheapestSkippedStrikeForCap.totalRequiredWithBrokerage, 3100);
});

test('scoreStrikeCandidate blocks illiquid strikes with excessive brokerage drag', () => {
  const res = scoreStrikeCandidate({ ...base, strikeBrokerageDragPct: 0.9 });
  assert.equal(res.skip, true);
});

test('scoreStrikeCandidate penalises deep-OTM distance from spot', () => {
  const near = scoreStrikeCandidate(base);
  const far = scoreStrikeCandidate({ ...base, distRatio: 0.05 });
  assert.ok(far.score < near.score, 'far strike should score lower');
});

test('scoreStrikeCandidate penalises low ROI setups', () => {
  const good = scoreStrikeCandidate(base);
  const poor = scoreStrikeCandidate({ ...base, roiPotentialPct: 3 });
  assert.ok(poor.score < good.score);
});

test('scoreStrikeCandidate prioritizes lower-premium sweet spot (₹28-₹165) over heavy >₹340 contracts', () => {
  const sweetSpot = scoreStrikeCandidate({
    ...base,
    ltp: 85,
    totalRequiredWithBrokerage: 4200,
    gamma: 0.0016,
    theta: -5,
    bidAskRatio: 1.25,
  });
  const pricey = scoreStrikeCandidate({
    ...base,
    ltp: 360,
    totalRequiredWithBrokerage: 7200,
    gamma: 0.0016,
    theta: -5,
    bidAskRatio: 1.25,
  });
  assert.ok(
    sweetSpot.score > pricey.score + 150,
    `sweet spot (${sweetSpot.score}) should strongly outscore heavy contract (${pricey.score})`,
  );
});

test('evaluateCandidateCosting blocks IV crush, seller walls, severe theta bleed, and OI wall pins', () => {
  const baseCandParams = {
    signal: {
      indicators: { rvol: 1.0 },
      institutionalQuantAnalysis: { atr14: 30, nearestResistance: 25200, nearestSupport: 24800 },
    },
    isBullish: true,
    liveLtp: 25000,
    liveOptLtp: 80,
    lotSz: 65,
    compactCapCeiling: 10000,
    effectiveCapital: 10000,
    tierCfg: {
      ...tierCfg,
      getMinReqNetProfit: () => 250,
    },
    calcEntryAffordableLots: () => 1,
    momentumOk: true,
    callWallStrike: 25300,
    putWallStrike: 24700,
    expiryDate: '2026-12-10',
  };

  const healthyCand = { delta: 0.5, gamma: 0.0014, theta: -8, iv: 18, bidAskRatio: 1.25 };
  assert.equal(evaluateCandidateCosting({ ...baseCandParams, cand: { ...healthyCand } }), true);

  const ivCrushCand = { ...healthyCand, delta: 0.45, iv: 54 };
  assert.equal(evaluateCandidateCosting({ ...baseCandParams, cand: ivCrushCand }), false);

  const sellerWallCand = { ...healthyCand, bidAskRatio: 0.5 };
  assert.equal(evaluateCandidateCosting({ ...baseCandParams, cand: sellerWallCand }), false);

  const thetaBleedCand = { ...healthyCand, delta: 0.42, theta: -26 };
  assert.equal(evaluateCandidateCosting({ ...baseCandParams, cand: thetaBleedCand }), false);

  const callWallPinned = evaluateCandidateCosting({
    ...baseCandParams,
    cand: { ...healthyCand },
    callWallStrike: 25030, // 0.12% away with rvol < 1.2
  });
  assert.equal(callWallPinned, false);
});

test('evaluateCandidateCosting permits liquid near-ATM 0DTE options despite high annualized expiry theta', () => {
  const istToday = new Date(Date.now() + 330 * 60 * 1000).toISOString().slice(0, 10);
  const base0DteParams = {
    signal: {
      indicators: { rvol: 1.2 },
      institutionalQuantAnalysis: { atr14: 28, nearestResistance: 26100, nearestSupport: 25650 },
    },
    isBullish: false,
    liveLtp: 25865,
    liveOptLtp: 59,
    lotSz: 65,
    compactCapCeiling: 10000,
    effectiveCapital: 10000,
    tierCfg: {
      ...tierCfg,
      getMinReqNetProfit: () => 250,
    },
    calcEntryAffordableLots: () => 1,
    momentumOk: true,
    callWallStrike: 26100,
    putWallStrike: 25600,
    expiryDate: istToday,
  };

  const atm0DteCand = {
    strikePrice: 25850,
    delta: -0.45,
    gamma: 0.0022,
    theta: -153,
    iv: 27.2,
    bidAskRatio: 0.43,
    isTopOfBookOnly: true,
    volume: 189000000,
    bidAskSpreadPct: 0.25,
  };
  assert.equal(evaluateCandidateCosting({ ...base0DteParams, cand: { ...atm0DteCand } }), true);

  const deepOtm0DteLottery = {
    ...atm0DteCand,
    delta: -0.2,
    theta: -120,
  };
  assert.equal(
    evaluateCandidateCosting({ ...base0DteParams, liveOptLtp: 24, cand: deepOtm0DteLottery }),
    false,
  );
});

test('evaluateOptionEntrySetup allows clean breakout at candle high while blocking vertical spikes', () => {
  const cleanBreakout = evaluateOptionEntrySetup({
    liveOptLtp: 70.5,
    optLow0: 68.0,
    optLow1: 64.5,
    optLow2: 63.0,
    optOpen0: 68.2,
    optClose1: 68.0,
    optClose2: 65.5,
    optShortVwap: 67.5,
    optClosePos: 1.0,
    optUpperWickRatio: 0,
    singleMinuteSpikePct: 3.37,
    isFlatRangeBar: false,
    isOptionRisingNow: true,
    isUnderlyingConfirming: true,
  });
  assert.equal(cleanBreakout.isCleanBreakoutEntry, true);
  assert.equal(cleanBreakout.baseOk, true);

  const verticalSpikeChase = evaluateOptionEntrySetup({
    liveOptLtp: 82.0,
    optLow0: 68.0,
    optLow1: 64.5,
    optLow2: 63.0,
    optOpen0: 68.2,
    optClose1: 68.0,
    optClose2: 65.5,
    optShortVwap: 67.5,
    optClosePos: 1.0,
    optUpperWickRatio: 0,
    singleMinuteSpikePct: 20.2,
    isFlatRangeBar: false,
    isOptionRisingNow: true,
    isUnderlyingConfirming: true,
  });
  assert.equal(verticalSpikeChase.isCleanBreakoutEntry, false);
  assert.equal(verticalSpikeChase.baseOk, false);
});

test('scoreStrikeCandidate favors low-drag liquid ATM contract over cheap high-drag lottery strike', () => {
  const sensexAtm = scoreStrikeCandidate({
    ...base,
    ltp: 439,
    absDelta: 0.5,
    effectiveCapital: 9784,
    totalRequiredWithBrokerage: 8860,
    strikeBrokerageDragPct: 0.009,
    expectedNetProfit: 1400,
    roiPotentialPct: 20,
  });
  const cheapLottery = scoreStrikeCandidate({
    ...base,
    ltp: 29.2,
    absDelta: 0.28,
    effectiveCapital: 9784,
    totalRequiredWithBrokerage: 1974,
    strikeBrokerageDragPct: 0.04,
    expectedNetProfit: 380,
    roiPotentialPct: 20,
  });
  assert.ok(
    sensexAtm.score > cheapLottery.score + 200,
    `low-drag ATM (${sensexAtm.score}) should strongly outscore cheap high-drag strike (${cheapLottery.score})`,
  );
});

test('scoreStrikeCandidate prefers NIFTY sweet-spot (7.1% SL room) over SENSEX whipsaw-tight lot (4.4% SL room)', () => {
  const niftySweetSpot = scoreStrikeCandidate({
    ...base,
    ltp: 85,
    absDelta: 0.5,
    effectiveCapital: 9784,
    totalRequiredWithBrokerage: 5525,
    strikeBrokerageDragPct: 0.014,
    expectedNetProfit: 950,
    roiPotentialPct: 20,
  });
  const sensexTightSl = scoreStrikeCandidate({
    ...base,
    ltp: 439,
    absDelta: 0.5,
    effectiveCapital: 9784,
    totalRequiredWithBrokerage: 8860,
    strikeBrokerageDragPct: 0.009,
    expectedNetProfit: 1400,
    roiPotentialPct: 20,
  });
  assert.ok(
    niftySweetSpot.score > sensexTightSl.score + 200,
    `NIFTY sweet spot (${niftySweetSpot.score}) should beat tight-SL SENSEX (${sensexTightSl.score})`,
  );
});

test('evaluateCandidateCosting hard-blocks oversized 1-lot trades with under 6.0% SL room on <= ₹25,000 accounts', () => {
  const baseParams = {
    signal: {
      indicators: { rvol: 1.2 },
      institutionalQuantAnalysis: { atr14: 28, nearestResistance: 14600, nearestSupport: 14000 },
    },
    isBullish: false,
    liveLtp: 14280,
    compactCapCeiling: 20000,
    effectiveCapital: 20000,
    tierCfg: {
      ...tierCfg,
      getMinReqNetProfit: () => 250,
    },
    calcEntryAffordableLots: () => 1,
    momentumOk: true,
    callWallStrike: 14600,
    putWallStrike: 13900,
    expiryDate: '2026-12-29',
  };
  const healthyCand = { delta: -0.5, gamma: 0.0014, theta: -8, iv: 18, bidAskRatio: 1.25 };

  // Dec 23 MIDCPNIFTY 14275 PE replay: 120 qty * ₹119.95 = ₹14,394 -> ₹390 / ₹14,498 = 2.69% SL room -> BLOCK
  assert.equal(
    evaluateCandidateCosting({
      ...baseParams,
      liveOptLtp: 119.95,
      lotSz: 120,
      cand: { ...healthyCand, strikePrice: 14275 },
    }),
    false,
  );

  // Mid-band oversized lot: 20 qty * ₹340 = ₹6,800 -> ~5.67% SL room (<6.0%) -> BLOCK
  assert.equal(
    evaluateCandidateCosting({
      ...baseParams,
      signal: {
        indicators: { rvol: 1.2 },
        institutionalQuantAnalysis: { atr14: 60, nearestResistance: 83600, nearestSupport: 81600 },
      },
      liveLtp: 82600,
      liveOptLtp: 340,
      lotSz: 20,
      callWallStrike: 83600,
      putWallStrike: 81600,
      cand: { ...healthyCand, strikePrice: 82600 },
    }),
    false,
  );

  // Healthy NIFTY 1-lot: 65 qty * ₹90 = ₹5,850 -> ₹390 / ₹5,930 = 6.58% SL room -> PASS
  assert.equal(
    evaluateCandidateCosting({
      ...baseParams,
      signal: {
        indicators: { rvol: 1.2 },
        institutionalQuantAnalysis: { atr14: 28, nearestResistance: 25900, nearestSupport: 25000 },
      },
      liveLtp: 25500,
      liveOptLtp: 90,
      lotSz: 65,
      callWallStrike: 25900,
      putWallStrike: 25000,
      cand: { ...healthyCand, strikePrice: 25500 },
    }),
    true,
  );
});
