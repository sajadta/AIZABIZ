import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getInstrumentKey,
  isNumericOptionInstrumentKey,
  matchOptionContractFromList,
  parseOptionSymbolParts,
} from '../lib/instruments';
import { formatUpstoxQuotesToStandardList } from '../services/market/quoteFormatter';
import { paperPositions } from '../state';

test('getInstrumentKey keeps NSE_INDEX|Nifty Fin Service intact despite trailing CE in SERVICE', () => {
  assert.equal(
    getInstrumentKey('NSE_INDEX|Nifty Fin Service'),
    'NSE_INDEX|Nifty Fin Service',
  );
  assert.equal(
    getInstrumentKey('NSE_INDEX:Nifty Fin Service'),
    'NSE_INDEX|Nifty Fin Service',
  );
  assert.equal(getInstrumentKey('FINNIFTY'), 'NSE_INDEX|Nifty Fin Service');
});

test('formatUpstoxQuotesToStandardList normalizes FINNIFTY index quote and short option SELL PnL', () => {
  const prevPositions = [...paperPositions];
  paperPositions.length = 0;
  paperPositions.push({
    id: 'POS_SHORT_TEST',
    symbol: 'NIFTY 25400 CE',
    instrumentKey: 'NSE_FO|99999',
    type: 'SELL',
    isOption: true,
    buyPrice: 100,
    quantity: 65,
    currentLTP: 100,
    pnl: 0,
    pnlPercent: 0,
  });

  try {
    const formatted = formatUpstoxQuotesToStandardList({
      'NSE_INDEX:Nifty Fin Service': {
        last_price: 28233.65,
        instrument_token: 'NSE_INDEX|Nifty Fin Service',
        ohlc: { open: 28350, high: 28400, low: 28190, close: 28386 },
      },
      'NSE_FO:99999': {
        last_price: 80,
        instrument_token: 'NSE_FO|99999',
        symbol: 'NIFTY 25400 CE',
      },
    });

    const fin = formatted.find((q) => q.instrumentKey === 'NSE_INDEX|Nifty Fin Service');
    assert.ok(fin);
    assert.equal(fin.symbol, 'FINNIFTY');
    assert.equal(fin.segment, 'INDEX');

    const pos = paperPositions[0];
    assert.equal(pos.currentLTP, 80);
    assert.equal(pos.pnl, 1300);
    assert.equal(pos.pnlPercent, 20);
  } finally {
    paperPositions.length = 0;
    paperPositions.push(...prevPositions);
  }
});

test('parseOptionSymbolParts and matchOptionContractFromList resolve NIFTY and SENSEX contracts', () => {
  const nifty = parseOptionSymbolParts('NIFTY 25400 CE');
  assert.deepEqual(nifty, {
    underlyingKey: 'NSE_INDEX|Nifty 50',
    strikePrice: 25400,
    optionType: 'CE',
  });

  const sensex = parseOptionSymbolParts('SENSEX 82500 PE');
  assert.deepEqual(sensex, {
    underlyingKey: 'BSE_INDEX|SENSEX',
    strikePrice: 82500,
    optionType: 'PE',
  });

  const matched = matchOptionContractFromList(
    [
      {
        instrument_key: 'BSE_FO|888111',
        strike_price: 82500,
        instrument_type: 'PE',
        expiry: '2027-01-07',
      },
      {
        instrument_key: 'BSE_FO|888222',
        strike_price: 82500,
        instrument_type: 'PE',
        expiry: '2026-12-31',
      },
    ],
    82500,
    'PE',
    '2026-12-29',
  );
  assert.equal(matched, 'BSE_FO|888222');
  assert.equal(isNumericOptionInstrumentKey('BSE_FO|888222'), true);
  assert.equal(isNumericOptionInstrumentKey('NSE_FO|NIFTY 25400 CE'), false);
});
