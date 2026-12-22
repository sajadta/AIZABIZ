import test from 'node:test';
import assert from 'node:assert/strict';
import {
  botConfig,
  paperTradeHistory,
  recentClosedStrikes,
} from '../state';
import { strikeDailyEntryCount } from '../services/bot/antiChurn';
import { isStrikeChurnBlocked } from '../services/bot/entryScan/strikeAntiChurn';
import { isChainStrikeCoolingDown } from '../services/bot/entryScan/chainStrikeGuard';

function resetAntiChurnState() {
  paperTradeHistory.length = 0;
  for (const k of Object.keys(recentClosedStrikes)) delete recentClosedStrikes[k];
  for (const k of Object.keys(strikeDailyEntryCount)) delete strikeDailyEntryCount[k];
  botConfig.mode = 'PAPER_TRADING';
}

test('blocks re-buying SENSEX 84600 CE right after booking +₹669 profit and blocks lower-high entries <= peak * 1.02', () => {
  resetAntiChurnState();
  const exitAt = Date.now() - 2 * 60 * 1000; // 2 minutes after exit (previously allowed after 45s!)
  const instKey = 'BSE_FO|SENSEX84600CE';

  recentClosedStrikes[instKey] = {
    exitTime: exitAt,
    highestLTP: 406.8,
    buyPrice: 363.7,
    sellPrice: 401.36,
    netRealizedPnL: 669.25,
  };
  paperTradeHistory.unshift({
    id: 'POS_WIN_1',
    symbol: 'SENSEX 84600 CE',
    instrumentKey: instKey,
    buyPrice: 363.7,
    sellPrice: 401.36,
    highestLTP: 406.8,
    netRealizedPnL: 669.25,
    closeTime: new Date(exitAt).toISOString(),
    mode: 'PAPER_TRADING',
  });

  // 2 minutes later at ₹395.15 (lower high under ₹406.80 peak): MUST BE BLOCKED!
  assert.equal(
    isStrikeChurnBlocked({
      optionSymbol: 'SENSEX 84600 CE',
      optInstrumentKey: instKey,
      activeSessionTrades: [],
      liveOptLtp: 395.15,
      nowMs: exitAt + 2 * 60 * 1000,
    }),
    true,
  );
  assert.equal(
    isChainStrikeCoolingDown({
      instrumentKey: instKey,
      optionSymbol: 'SENSEX 84600 CE',
      liveOptLtp: 395.15,
      activeSessionTrades: [],
      nowMs: exitAt + 2 * 60 * 1000,
    }),
    true,
  );

  // Even 50 minutes later (> 45m cooldown), re-buying at ₹395.15 (below prior ₹406.80 peak) MUST STILL BE BLOCKED!
  assert.equal(
    isStrikeChurnBlocked({
      optionSymbol: 'SENSEX 84600 CE',
      optInstrumentKey: instKey,
      activeSessionTrades: [],
      liveOptLtp: 395.15,
      nowMs: exitAt + 50 * 60 * 1000,
    }),
    true,
  );

  // Even 50 minutes later AND breaking above prior peak, MAX_STRIKE_ENTRIES_TRENDING = 1 keeps this strike blocked for the day
  assert.equal(
    isStrikeChurnBlocked({
      optionSymbol: 'SENSEX 84600 CE',
      optInstrumentKey: instKey,
      activeSessionTrades: [],
      liveOptLtp: 416.0,
      nowMs: exitAt + 50 * 60 * 1000,
    }),
    true,
  );
});

test('blocks same-index same-direction (SENSEX CE) wave churn for 12m, while allowing opposite PE or other indices', () => {
  resetAntiChurnState();
  const exitAt = Date.now() - 3 * 60 * 1000;
  const closedTrade = {
    id: 'POS_WIN_SENSEX_CE',
    symbol: 'SENSEX 84600 CE',
    instrumentKey: 'BSE_FO|SENSEX84600CE',
    buyPrice: 363.7,
    sellPrice: 401.36,
    highestLTP: 406.8,
    netRealizedPnL: 669.25,
    closeTime: new Date(exitAt).toISOString(),
    mode: 'PAPER_TRADING',
  };
  paperTradeHistory.unshift(closedTrade);

  // Adjacent strike SENSEX 84700 CE within 12 minutes -> BLOCKED
  assert.equal(
    isStrikeChurnBlocked({
      optionSymbol: 'SENSEX 84700 CE',
      optInstrumentKey: 'BSE_FO|SENSEX84700CE',
      activeSessionTrades: [closedTrade],
      liveOptLtp: 330,
      nowMs: exitAt + 6 * 60 * 1000,
    }),
    true,
  );

  // After 12m+, a fresh untouched adjacent strike SENSEX 84700 CE is allowed
  assert.equal(
    isStrikeChurnBlocked({
      optionSymbol: 'SENSEX 84700 CE',
      optInstrumentKey: 'BSE_FO|SENSEX84700CE',
      activeSessionTrades: [closedTrade],
      liveOptLtp: 330,
      nowMs: exitAt + 13 * 60 * 1000,
    }),
    false,
  );

  // Opposite direction SENSEX 84600 PE is NOT blocked by CE wave cooldown
  assert.equal(
    isStrikeChurnBlocked({
      optionSymbol: 'SENSEX 84600 PE',
      optInstrumentKey: 'BSE_FO|SENSEX84600PE',
      activeSessionTrades: [closedTrade],
      liveOptLtp: 320,
      nowMs: exitAt + 3 * 60 * 1000,
    }),
    false,
  );
});

test('uses newest closed trade even when activeSessionTrades is oldest-first and enforces 1-entry cap after net loss', () => {
  resetAntiChurnState();
  const winTime = Date.now() - 90 * 60 * 1000;
  const lossTime = Date.now() - 20 * 60 * 1000;
  const instKey = 'BSE_FO|SENSEX84400PE';

  // Oldest-first ordering (as returned by pairLiveDayOrders): win first, loss second
  const oldestFirstTrades = [
    {
      id: 'T_WIN',
      symbol: 'SENSEX 84400 PE',
      instrumentKey: instKey,
      buyPrice: 300,
      sellPrice: 330,
      netRealizedPnL: 520,
      closeTime: new Date(winTime).toISOString(),
    },
    {
      id: 'T_LOSS',
      symbol: 'SENSEX 84400 PE',
      instrumentKey: instKey,
      buyPrice: 321.45,
      sellPrice: 288.95,
      netRealizedPnL: -730.38,
      closeTime: new Date(lossTime).toISOString(),
    },
  ];

  // Must recognize newest trade was a loss -> blocked (1-entry cap after loss & 60m cooldown)
  assert.equal(
    isStrikeChurnBlocked({
      optionSymbol: 'SENSEX 84400 PE',
      optInstrumentKey: instKey,
      activeSessionTrades: oldestFirstTrades,
      liveOptLtp: 310,
      nowMs: lossTime + 20 * 60 * 1000,
    }),
    true,
  );
});

test('blocks opposite side on same index after a net loss (anti-whipsaw 12m lockout), while allowing other indices', () => {
  resetAntiChurnState();
  const lossTime = Date.now() - 5 * 60 * 1000; // 5 minutes ago
  const losingCeTrade = {
    id: 'T_NIFTY_CE_LOSS',
    symbol: 'NIFTY 26250 CE',
    instrumentKey: 'NSE_FO|NIFTY26250CE',
    buyPrice: 45.85,
    sellPrice: 43.75,
    netRealizedPnL: -214.1,
    closeTime: new Date(lossTime).toISOString(),
    mode: 'PAPER_TRADING',
  };
  paperTradeHistory.unshift(losingCeTrade);

  // 5 minutes later, flipping to NIFTY 25500 PE MUST BE BLOCKED (12m index loss cooldown)
  assert.equal(
    isStrikeChurnBlocked({
      optionSymbol: 'NIFTY 25500 PE',
      optInstrumentKey: 'NSE_FO|NIFTY25500PE',
      activeSessionTrades: [losingCeTrade],
      liveOptLtp: 41.2,
      nowMs: lossTime + 5 * 60 * 1000,
    }),
    true,
  );

  // But an unblemished, trending index like SENSEX is NOT blocked!
  assert.equal(
    isStrikeChurnBlocked({
      optionSymbol: 'SENSEX 84900 CE',
      optInstrumentKey: 'BSE_FO|SENSEX84900CE',
      activeSessionTrades: [losingCeTrade],
      liveOptLtp: 400.0,
      nowMs: lossTime + 5 * 60 * 1000,
    }),
    false,
  );

  // After 12 minutes (e.g. 15m), NIFTY can be re-evaluated if a clean new setup appears
  assert.equal(
    isStrikeChurnBlocked({
      optionSymbol: 'NIFTY 25500 PE',
      optInstrumentKey: 'NSE_FO|NIFTY25500PE',
      activeSessionTrades: [losingCeTrade],
      liveOptLtp: 41.2,
      nowMs: lossTime + 15 * 60 * 1000,
    }),
    false,
  );
});

