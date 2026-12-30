import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getDefaultProductTypeForOrder,
  getOrientedOrderBrackets,
  isSpotIndexInstrument,
  validateManualOrderDraft,
} from '../../src/components/order/orderRules';
import {
  estimateShortOptionMarginPerLot,
  resolveEffectiveOptionExecution,
} from '../lib/optionTradeRules';

test('isSpotIndexInstrument detects spot indices while allowing options and futures', () => {
  assert.equal(isSpotIndexInstrument('NIFTY 50', 'NSE_INDEX|Nifty 50'), true);
  assert.equal(isSpotIndexInstrument('BANKNIFTY', undefined), true);
  assert.equal(isSpotIndexInstrument('SENSEX', 'BSE_INDEX|SENSEX'), true);
  assert.equal(isSpotIndexInstrument('NIFTY 25400 CE', 'NSE_FO|64019'), false);
  assert.equal(isSpotIndexInstrument('BANKNIFTY FUT', 'NSE_FO|BANKNIFTY24NOVFUT'), false);
  assert.equal(isSpotIndexInstrument('RELIANCE', 'NSE_EQ|INE002A01018'), false);
});

test('equity short selling defaults to INTRADAY and blocks DELIVERY without holdings', () => {
  assert.equal(
    getDefaultProductTypeForOrder({
      isOptionOrFo: false,
      transactionType: 'SELL',
      heldQuantity: 0,
    }),
    'INTRADAY',
  );
  assert.equal(
    getDefaultProductTypeForOrder({
      isOptionOrFo: false,
      transactionType: 'SELL',
      heldQuantity: 10,
    }),
    'DELIVERY',
  );

  const blockedDeliveryShort = validateManualOrderDraft({
    isSpotIndex: false,
    isOptionOrFo: false,
    transactionType: 'SELL',
    productType: 'DELIVERY',
    heldQuantity: 0,
    mode: 'PAPER_TRADING',
    estimatedMargin: 2000,
    effectiveAvailableBalance: 100000,
    language: 'en',
  });
  assert.equal(blockedDeliveryShort.blocked, true);

  const allowedIntradayShort = validateManualOrderDraft({
    isSpotIndex: false,
    isOptionOrFo: false,
    transactionType: 'SELL',
    productType: 'INTRADAY',
    heldQuantity: 0,
    mode: 'PAPER_TRADING',
    estimatedMargin: 2000,
    effectiveAvailableBalance: 100000,
    language: 'en',
  });
  assert.equal(allowedIntradayShort.blocked, false);
});

test('getOrientedOrderBrackets sets SL above entry and Target below entry for SELL', () => {
  const shortOpt = getOrientedOrderBrackets({
    transactionType: 'SELL',
    isOptionOrFo: true,
    price: 100,
  });
  assert.ok(shortOpt.stopLoss > 100);
  assert.ok(shortOpt.target < 100);

  const longOpt = getOrientedOrderBrackets({
    transactionType: 'BUY',
    isOptionOrFo: true,
    price: 100,
  });
  assert.ok(longOpt.stopLoss < 100);
  assert.ok(longOpt.target > 100);
});

test('spot index orders are blocked with guidance while manual option shorting warns on live low margin', () => {
  const spotRes = validateManualOrderDraft({
    isSpotIndex: true,
    isOptionOrFo: true,
    transactionType: 'SELL',
    productType: 'INTRADAY',
    mode: 'PAPER_TRADING',
    estimatedMargin: 25000,
    effectiveAvailableBalance: 100000,
    language: 'en',
  });
  assert.equal(spotRes.blocked, true);

  const liveLowMarginOptSell = validateManualOrderDraft({
    isSpotIndex: false,
    isOptionOrFo: true,
    transactionType: 'SELL',
    productType: 'INTRADAY',
    mode: 'UPSTOX_LIVE',
    estimatedMargin: 5000,
    effectiveAvailableBalance: 25000,
    language: 'en',
  });
  assert.equal(liveLowMarginOptSell.blocked, false);
  assert.ok(liveLowMarginOptSell.warning && liveLowMarginOptSell.warning.includes('SPAN'));
});

test('automated bot option selling requires >= ₹1.1L-₹1.4L SPAN margin per lot', () => {
  const defaultCapDecision = resolveEffectiveOptionExecution({
    optionStrategyMode: 'HYBRID_AUTO_REGIME',
    marketRegimeMode: 'LOW_VIX_RANGE_GUARD',
    effectiveCapital: 100000,
    adxValue: 13,
  });
  assert.equal(defaultCapDecision.isOptionSellingMode, false);
  assert.ok(estimateShortOptionMarginPerLot(25400, 65) > 100000);
});
