import test from 'node:test';
import assert from 'node:assert/strict';
import { botConfig, paperPositions, paperTradeHistory, paperOrders } from '../state';
import { monitorOptionPosition } from '../services/bot/positionMonitor/optionExit';
import { decideOptionExit } from '../services/bot/positionMonitor/optionExit/decideExit';

function resetPaperState() {
  paperPositions.length = 0;
  paperTradeHistory.length = 0;
  paperOrders.length = 0;
}

test('monitorOptionPosition still monitors and exits profitable paper rallies even when Upstox token is empty', async () => {
  resetPaperState();
  botConfig.trailingStopLoss = true;
  botConfig.stopLossPercent = 16;

  const pos: any = {
    id: 'POS_NO_TOKEN_1',
    openedAtMs: Date.now() - 180_000,
    symbol: 'NIFTY 25000 CE',
    instrumentKey: 'NSE_FO|TEST_OPT_1',
    quantity: 75,
    buyPrice: 100,
    currentLTP: 120,
    highestLTP: 120,
    type: 'BUY',
    mode: 'PAPER_TRADING',
    isOption: true,
  };
  paperPositions.push(pos);

  // Tick 1: Price rallies +20% (₹100 -> ₹120) with no Upstox token
  await monitorOptionPosition(pos, {
    token: '',
    isEodSquareOff: false,
    isBtstHoldRecommended: false,
    quoteObj: undefined,
    latestUnderlyingSig: undefined,
    activePositions: paperPositions,
  });

  assert.equal(paperPositions.length, 1, 'still open while accelerating at peak');
  assert.ok(
    Number(pos.lockedStopLossPrice || 0) > 106,
    `expected locked SL well above breakeven at +20% rally, got ${pos.lockedStopLossPrice}`,
  );

  // Tick 2: Price drops back down to ₹107 (would previously bleed to -16% SL ₹84 without token!)
  pos.currentLTP = 107;
  await monitorOptionPosition(pos, {
    token: '',
    isEodSquareOff: false,
    isBtstHoldRecommended: false,
    quoteObj: undefined,
    latestUnderlyingSig: undefined,
    activePositions: paperPositions,
  });

  assert.equal(paperPositions.length, 0, 'position must be exited in profit instead of bleeding');
  assert.equal(paperTradeHistory.length, 1);
  assert.ok(
    paperTradeHistory[0].netRealizedPnL > 0,
    `expected positive net realized P&L, got ${paperTradeHistory[0].netRealizedPnL}`,
  );
});

test('decideOptionExit tightens stop and harvests peak when compact CE symbol sees climax + underlying reversal', async () => {
  botConfig.trailingStopLoss = true;
  const pos: any = {
    id: 'POS_COMPACT_CE',
    openedAtMs: Date.now() - 240_000,
    symbol: 'NIFTY2531325000CE',
    instrumentKey: 'NSE_FO|COMPACT_CE',
    quantity: 75,
    buyPrice: 100,
    currentLTP: 125,
    highestLTP: 125,
    type: 'BUY',
    mode: 'PAPER_TRADING',
    isOption: true,
  };

  const bearishTurnSig = {
    signalType: 'SELL',
    indicators: {
      emaCross: { ema9: 24950, ema21: 25000 },
      supertrend: { signal: 'SELL' },
      macd: { hist: -4.2 },
      rsi: { value: 76 },
    },
    institutionalQuantAnalysis: {
      corporateHeavyweightScore: -35,
      globalMacroAlignment: 'BEARISH',
      estimatedMaxOptionPrice: 130,
    },
  };

  // Climax upper-wick 1m candle at peak (120 open, 130 high, 119 low, 125 close)
  const candles = [
    ['2026-12-09T10:20:00+05:30', 120, 130, 119, 125, 1000],
    ['2026-12-09T10:19:00+05:30', 114, 121, 113, 120, 900],
    ['2026-12-09T10:18:00+05:30', 108, 115, 107, 114, 850],
  ];

  const decAtPeak = await decideOptionExit({
    pos,
    isEodSquareOff: false,
    isBtstHoldRecommended: false,
    latestUnderlyingSig: bearishTurnSig,
    openedMs: pos.openedAtMs,
    optCandlesActive: candles,
  });

  assert.ok(
    decAtPeak.dynamicStopLossPrice >= 119,
    `expected tight peak lock >= 119 on climax exhaustion, got ${decAtPeak.dynamicStopLossPrice}`,
  );
  assert.equal(pos.liveTrajectoryRadar?.underlyingAligned, false);

  // Pullback of ~4.8% from peak (125 -> 119) must exit near the top in strong profit
  pos.currentLTP = 119;
  const decOnPullback = await decideOptionExit({
    pos,
    isEodSquareOff: false,
    isBtstHoldRecommended: false,
    latestUnderlyingSig: bearishTurnSig,
    openedMs: pos.openedAtMs,
    optCandlesActive: candles,
  });

  assert.equal(decOnPullback.shouldSell, true, 'must harvest near peak on pullback + reversal');
  assert.ok(
    decOnPullback.dynamicStopLossPrice >= 119,
    `locked stop should protect top profit, got ${decOnPullback.dynamicStopLossPrice}`,
  );
});

test('SENSEX 84900 CE (+23.8%, +₹1,562 peak) locks high profit instead of falling to ₹350.86 (+₹27)', async () => {
  resetPaperState();
  botConfig.trailingStopLoss = true;
  botConfig.stopLossPercent = 16;

  const pos: any = {
    id: 'POS_SENSEX_84900_CE',
    openedAtMs: Date.now() - 240_000,
    symbol: 'SENSEX 84900 CE',
    instrumentKey: 'BSE_FO|SENSEX84900CE',
    quantity: 20,
    buyPrice: 345.35,
    currentLTP: 427.6,
    highestLTP: 427.6,
    type: 'BUY',
    mode: 'PAPER_TRADING',
    isOption: true,
  };
  paperPositions.push(pos);

  await monitorOptionPosition(pos, {
    token: '',
    isEodSquareOff: false,
    isBtstHoldRecommended: false,
    quoteObj: undefined,
    latestUnderlyingSig: undefined,
    activePositions: paperPositions,
  });

  assert.ok(
    Number(pos.lockedStopLossPrice || 0) >= 395,
    `expected SENSEX 84900 CE trailing SL >= 395 (was frozen at 350.86), got ${pos.lockedStopLossPrice}`,
  );

  // Pullback to 392 should trigger trailing profit lock exit well above old ₹350.86
  pos.currentLTP = 392;
  await monitorOptionPosition(pos, {
    token: '',
    isEodSquareOff: false,
    isBtstHoldRecommended: false,
    quoteObj: undefined,
    latestUnderlyingSig: undefined,
    activePositions: paperPositions,
  });

  assert.equal(paperPositions.length, 0, 'SENSEX 84900 CE must exit near locked profit on pullback');
  assert.equal(paperTradeHistory.length, 1);
  assert.ok(
    paperTradeHistory[0].netRealizedPnL > 800,
    `expected net realized profit > ₹800 instead of +₹27.84, got ${paperTradeHistory[0].netRealizedPnL}`,
  );
});

test('SENSEX 84500 CE (+8.4%, +₹580 / +0.32R on ₹1L) stays loose to let rally grow, then ratchets at +11%', async () => {
  resetPaperState();
  botConfig.trailingStopLoss = true;
  botConfig.stopLossPercent = 16;

  const pos: any = {
    id: 'POS_SENSEX_84500_CE',
    openedAtMs: Date.now() - 180_000,
    symbol: 'SENSEX 84500 CE',
    instrumentKey: 'BSE_FO|SENSEX84500CE',
    quantity: 20,
    buyPrice: 395.5,
    currentLTP: 428.7,
    highestLTP: 428.7,
    type: 'BUY',
    mode: 'PAPER_TRADING',
    isOption: true,
  };
  paperPositions.push(pos);

  await monitorOptionPosition(pos, {
    token: '',
    isEodSquareOff: false,
    isBtstHoldRecommended: false,
    quoteObj: undefined,
    latestUnderlyingSig: undefined,
    activePositions: paperPositions,
  });

  // At +8.4% / +₹580 (+0.32R on ₹1L), SL protects breakeven+brok without prematurely choking the rally
  assert.ok(
    Number(pos.lockedStopLossPrice || 0) >= 400 && Number(pos.lockedStopLossPrice || 0) <= 405,
    `expected loose breakeven protection on +0.32R rally, got ${pos.lockedStopLossPrice}`,
  );

  // Once the rally clears +11% (439.00), the ladder locks real profit and harvests on rollover
  pos.currentLTP = 439.0;
  pos.highestLTP = 439.0;
  await monitorOptionPosition(pos, {
    token: '',
    isEodSquareOff: false,
    isBtstHoldRecommended: false,
    quoteObj: undefined,
    latestUnderlyingSig: undefined,
    activePositions: paperPositions,
  });
  assert.ok(
    Number(pos.lockedStopLossPrice || 0) >= 412,
    `expected SENSEX 84500 CE trailing SL >= 412 after +11% rally, got ${pos.lockedStopLossPrice}`,
  );

  pos.currentLTP = 410;
  await monitorOptionPosition(pos, {
    token: '',
    isEodSquareOff: false,
    isBtstHoldRecommended: false,
    quoteObj: undefined,
    latestUnderlyingSig: undefined,
    activePositions: paperPositions,
  });

  assert.equal(paperPositions.length, 0, 'SENSEX 84500 CE must exit in profit when dropping below locked SL');
  assert.equal(paperTradeHistory.length, 1);
  assert.ok(
    paperTradeHistory[0].netRealizedPnL > 200,
    `expected net realized profit > ₹200 after +11% rally, got ${paperTradeHistory[0].netRealizedPnL}`,
  );
});

