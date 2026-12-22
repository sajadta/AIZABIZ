import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  MAX_ARCHIVED_TRADES,
  mergeUniqueTradeHistory,
  loadTradeHistoryArchive,
  saveTradeHistoryArchive,
} from '../services/tradeHistoryArchive';
import { computePaperBalance } from '../services/bot/entryScan/capitalSizing';
import { botConfig, paperTradeHistory, paperPositions, resetPaperTradingState } from '../state';

test('mergeUniqueTradeHistory preserves > 200 trades up to 5000 and deduplicates by id', () => {
  assert.equal(MAX_ARCHIVED_TRADES, 5000);
  const existing = Array.from({ length: 260 }, (_, idx) => ({
    id: `T_${idx}`,
    symbol: `NIFTY 25000 CE`,
    buyPrice: 100,
    closeTime: new Date(Date.UTC(2026, 10, 1, 9, 15) + idx * 60_000).toISOString(),
    netRealizedPnL: 250,
  }));
  const incoming = [
    {
      id: 'T_0',
      symbol: 'NIFTY 25000 CE',
      buyPrice: 100,
      brokerageCharges: 45,
      closeTime: existing[0].closeTime,
    },
    {
      id: 'T_NEW',
      symbol: 'BANKNIFTY 52000 PE',
      buyPrice: 120,
      closeTime: new Date(Date.UTC(2026, 10, 2, 10, 0)).toISOString(),
      netRealizedPnL: 420,
    },
  ];

  const merged = mergeUniqueTradeHistory(existing, incoming);
  assert.equal(merged.length, 261, 'must never truncate at 200');
  assert.equal(merged[0].id, 'T_NEW', 'newest trade sorted first');
  const updatedZero = merged.find((t) => t.id === 'T_0');
  assert.ok(updatedZero);
  assert.equal(updatedZero.brokerageCharges, 45);
  assert.equal(updatedZero.netRealizedPnL, 250);
});

test('saveTradeHistoryArchive & loadTradeHistoryArchive merge safely on disk', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hist-archive-'));
  const filePath = path.join(tmpDir, 'archive.json');
  try {
    saveTradeHistoryArchive(
      [{ id: 'OLD_1', symbol: 'NIFTY 25100 CE', buyPrice: 80, netRealizedPnL: 300 }],
      filePath,
    );
    saveTradeHistoryArchive(
      [{ id: 'NEW_2', symbol: 'NIFTY 25200 PE', buyPrice: 90, netRealizedPnL: 500 }],
      filePath,
    );
    const loaded = loadTradeHistoryArchive(filePath);
    assert.equal(loaded.length, 2);
    assert.ok(loaded.some((t) => t.id === 'OLD_1'));
    assert.ok(loaded.some((t) => t.id === 'NEW_2'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('resetPaperTradingState preserves paperTradeHistory while resetting effective paper balance to initialCapital', () => {
  paperTradeHistory.length = 0;
  paperPositions.length = 0;
  botConfig.paperBalanceResetAt = 0;

  const oldCloseMs = Date.now() - 120_000;
  paperTradeHistory.push({
    id: 'HIST_BEFORE_RESET',
    symbol: 'NIFTY 25000 CE',
    buyPrice: 100,
    quantity: 75,
    netRealizedPnL: -1800,
    closeTime: new Date(oldCloseMs).toISOString(),
    mode: 'PAPER_TRADING',
  });

  const beforeResetBal = computePaperBalance({
    initialCapital: 10000,
    paperBalanceResetAt: botConfig.paperBalanceResetAt,
    openPaperPositions: [],
    paperTradeHistory,
  });
  assert.equal(beforeResetBal, 8200);

  resetPaperTradingState();
  assert.equal(paperTradeHistory.length, 1, 'history must NEVER be cleared on paper reset');
  assert.ok(botConfig.paperBalanceResetAt > oldCloseMs);

  const afterResetBal = computePaperBalance({
    initialCapital: 10000,
    paperBalanceResetAt: botConfig.paperBalanceResetAt,
    openPaperPositions: [],
    paperTradeHistory,
  });
  assert.equal(afterResetBal, 10000, 'balance must reset cleanly to 10,000');

  paperTradeHistory.push({
    id: 'HIST_AFTER_RESET',
    symbol: 'BANKNIFTY 52000 PE',
    buyPrice: 110,
    quantity: 30,
    netRealizedPnL: 650,
    closeTime: new Date(botConfig.paperBalanceResetAt + 5000).toISOString(),
    mode: 'PAPER_TRADING',
  });
  const afterNewWinBal = computePaperBalance({
    initialCapital: 10000,
    paperBalanceResetAt: botConfig.paperBalanceResetAt,
    openPaperPositions: [],
    paperTradeHistory,
  });
  assert.equal(afterNewWinBal, 10650, 'post-reset P&L compounds from ₹10,000 base');
});
