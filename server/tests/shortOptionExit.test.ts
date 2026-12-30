import test from 'node:test';
import assert from 'node:assert/strict';
import { handleShortOptionExit } from '../services/bot/positionMonitor/shortOptionExit';
import {
  livePositionStateTracker,
  paperOrders,
  paperPositions,
  paperTradeHistory,
} from '../state';

const ctx = { token: '', isEodSquareOff: false, isBtstHoldRecommended: false };

test('handleShortOptionExit ignores long option positions', async () => {
  const pos: any = {
    id: 'POS1',
    symbol: 'NIFTY 25000 CE',
    type: 'BUY',
    transactionType: 'BUY',
    isOption: true,
    buyPrice: 100,
    currentLTP: 120,
    quantity: 75,
  };
  assert.equal(await handleShortOptionExit(pos, ctx), false);
  assert.equal(pos.lockedStopLossPrice, undefined);
});

test('handleShortOptionExit ignores plain equity positions', async () => {
  const pos: any = { id: 'POS2', symbol: 'RELIANCE', type: 'SELL', buyPrice: 2900, quantity: 1 };
  assert.equal(await handleShortOptionExit(pos, ctx), false);
});

test('handleShortOptionExit caps the buy-back stop above entry while the short is not yet in profit', async () => {
  const pos: any = {
    id: 'POS3',
    symbol: 'NIFTY 25000 CE',
    instrumentKey: 'NSE_FO|NIFTY25NOV25000CE',
    type: 'SELL',
    transactionType: 'SELL',
    isOption: true,
    buyPrice: 100,
    currentLTP: 101,
    quantity: 75,
    mode: 'PAPER_TRADING',
    productType: 'INTRADAY',
  };
  assert.equal(await handleShortOptionExit(pos, ctx), false, 'a small adverse tick must not exit');
  assert.ok(
    pos.lockedStopLossPrice > pos.buyPrice,
    `stop must cap losses above entry, got ${pos.lockedStopLossPrice}`,
  );
  assert.ok(
    pos.lockedStopLossPrice <= pos.buyPrice + 400 / 75,
    'stop must respect the rupee loss cap',
  );
  assert.ok(pos.target < pos.buyPrice, 'target must sit below entry for a decay trade');
});

test('handleShortOptionExit trails the buy-back stop below entry once decay profit is banked', async () => {
  const pos: any = {
    id: 'POS4',
    symbol: 'NIFTY 25000 PE',
    instrumentKey: 'NSE_FO|NIFTY25NOV25000PE',
    type: 'SELL',
    transactionType: 'SELL',
    isOption: true,
    buyPrice: 100,
    currentLTP: 80,
    quantity: 75,
    mode: 'PAPER_TRADING',
    productType: 'INTRADAY',
  };
  assert.equal(await handleShortOptionExit(pos, ctx), false);
  assert.ok(
    pos.lockedStopLossPrice < pos.buyPrice,
    `banked profit must trail the stop below entry, got ${pos.lockedStopLossPrice}`,
  );
});

test('handleShortOptionExit squares off a paper short once the decay target is reached', async () => {
  const pos: any = {
    id: 'POS5',
    symbol: 'NIFTY 25000 CE',
    instrumentKey: 'NSE_FO|NIFTY25NOV25000CE',
    type: 'SELL',
    transactionType: 'SELL',
    isOption: true,
    buyPrice: 100,
    currentLTP: 40,
    quantity: 75,
    mode: 'PAPER_TRADING',
    productType: 'INTRADAY',
  };
  assert.equal(
    await handleShortOptionExit(pos, ctx),
    true,
    'decay target hit must close the short',
  );
  assert.equal(pos.target, 55, 'target stays at 55% of the entry premium');
});

test('handleShortOptionExit clears tracker keys, sets currentLTP/type, and avoids binding unrelated sell orders', async () => {
  const savedPositions = [...paperPositions];
  const savedHistory = [...paperTradeHistory];
  const savedOrders = [...paperOrders];
  try {
    paperPositions.length = 0;
    paperTradeHistory.length = 0;
    paperOrders.length = 0;

    const instrumentKey = 'NSE_FO|NIFTY25NOV25200PE';
    const pos: any = {
      id: 'POS_SHORT_CLEANUP',
      symbol: 'NIFTY 25200 PE',
      instrumentKey,
      type: 'SELL',
      transactionType: 'SELL',
      isOption: true,
      buyPrice: 120,
      currentLTP: 50,
      quantity: 75,
      mode: 'PAPER_TRADING',
      productType: 'INTRADAY',
    };
    const otherOrder: any = {
      id: 'ORD_OTHER',
      positionId: 'POS_DIFFERENT',
      symbol: 'NIFTY 25200 PE',
      transactionType: 'SELL',
      type: 'SELL',
      mode: 'PAPER_TRADING',
    };
    paperPositions.push(pos);
    paperOrders.push(otherOrder);
    livePositionStateTracker[`${instrumentKey}|I`] = { lockedStopLossPrice: 95 };
    livePositionStateTracker[instrumentKey] = { lockedStopLossPrice: 95 };
    livePositionStateTracker[pos.id] = { lockedStopLossPrice: 95 };

    assert.equal(await handleShortOptionExit(pos, ctx), true);
    assert.equal(paperPositions.length, 0);
    assert.equal(livePositionStateTracker[`${instrumentKey}|I`], undefined);
    assert.equal(livePositionStateTracker[instrumentKey], undefined);
    assert.equal(livePositionStateTracker[pos.id], undefined);
    assert.equal(paperTradeHistory[0]?.type, 'SELL');
    assert.equal(paperTradeHistory[0]?.currentLTP, 50);
    assert.equal(otherOrder.positionId, 'POS_DIFFERENT');
    assert.equal(otherOrder.sellPrice, undefined);
  } finally {
    paperPositions.splice(0, paperPositions.length, ...savedPositions);
    paperTradeHistory.splice(0, paperTradeHistory.length, ...savedHistory);
    paperOrders.splice(0, paperOrders.length, ...savedOrders);
  }
});

test('handleShortOptionExit does not emit duplicate BUY-back orders if called twice for the same paper short', async () => {
  const savedPositions = [...paperPositions];
  const savedHistory = [...paperTradeHistory];
  const savedOrders = [...paperOrders];
  try {
    paperPositions.length = 0;
    paperTradeHistory.length = 0;
    paperOrders.length = 0;

    const pos: any = {
      id: 'POS_SHORT_DUP_GUARD',
      symbol: 'NIFTY 50 25000 CE',
      instrumentKey: 'NSE_FO|NIFTY26DEC25000CE',
      type: 'SELL',
      transactionType: 'SELL',
      isOption: true,
      buyPrice: 228,
      currentLTP: 120,
      quantity: 65,
      mode: 'PAPER_TRADING',
      productType: 'INTRADAY',
    };
    paperPositions.push(pos);

    assert.equal(await handleShortOptionExit(pos, ctx), true);
    assert.equal(await handleShortOptionExit(pos, ctx), false);

    const buyBackOrders = paperOrders.filter(
      (o) =>
        o.positionId === 'POS_SHORT_DUP_GUARD' &&
        (o.transactionType === 'BUY' || o.type === 'BUY'),
    );
    assert.equal(buyBackOrders.length, 1, 'must emit exactly one BUY-back order');
    assert.equal(
      paperTradeHistory.filter((t) => t.id === 'POS_SHORT_DUP_GUARD').length,
      1,
      'must record exactly one closed history entry',
    );
  } finally {
    paperPositions.splice(0, paperPositions.length, ...savedPositions);
    paperTradeHistory.splice(0, paperTradeHistory.length, ...savedHistory);
    paperOrders.splice(0, paperOrders.length, ...savedOrders);
  }
});
