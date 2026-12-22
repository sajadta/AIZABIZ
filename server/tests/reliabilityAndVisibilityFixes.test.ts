import test from 'node:test';
import assert from 'node:assert/strict';

import {
  getIstDateOffsetString,
  getIstDateParts,
  getIstDayOfWeek,
  getTodayIstDateString,
  formatIstTimeString,
  formatIstDateTimeString,
} from '../lib/history/timeUtils';
import {
  filterPaperTradeHistory,
  filterLiveArchivedHistory,
  mergeLiveTradesWithArchive,
} from '../lib/history/mergeLiveHistory';
import {
  toEpochMs,
  formatIstTime,
  formatIstDateLabel,
  formatIstDateTime,
  getIstDateKey,
  getIstClockParts,
} from '../../src/utils/istTime';
import {
  mapPaperHistory,
  isSameList,
  mergeUniqueTradeHistory,
} from '../../src/utils/tradingDataMappers';
import { computeMetrics, getTradeSessionDate } from '../../src/components/performance/metrics';
import { formatTradeDateTime, getTradeDuration, translateExitReason } from '../../src/components/orderbook/tradeUtils';

test('timeUtils handles UTC midnight boundary correctly in Asia/Kolkata', () => {
  // 2026-12-14 19:00:00 UTC is 2026-12-15 00:30:00 IST (Tuesday)
  const utcBoundaryMs = Date.UTC(2026, 11, 14, 19, 0, 0);
  const istDate = getTodayIstDateString(utcBoundaryMs);
  assert.equal(istDate, '2026-12-15');

  const parts = getIstDateParts(utcBoundaryMs);
  assert.equal(parts.year, 2026);
  assert.equal(parts.month, 12);
  assert.equal(parts.day, 15);

  const dayOfWeek = getIstDayOfWeek(utcBoundaryMs);
  assert.equal(dayOfWeek, 2); // Tuesday

  const prevDay = getIstDateOffsetString(-1, utcBoundaryMs);
  assert.equal(prevDay, '2026-12-14');

  const clockParts = getIstClockParts(utcBoundaryMs);
  assert.equal(clockParts.hour, 0);
  assert.equal(clockParts.minute, 30);
  assert.equal(clockParts.second, 0);

  const timeStr = formatIstTimeString(utcBoundaryMs);
  assert.match(timeStr, /12:30:00\s*(am|AM)/i);

  const fullIstStr = formatIstDateTimeString(utcBoundaryMs);
  assert.match(fullIstStr, /15 Dec 2026/);
});

test('mergeLiveHistory strictly filters and merges paper vs live trade archives', () => {
  const mixedRows = [
    { id: 'p1', symbol: 'NIFTY 24000 CE', mode: 'PAPER_TRADING', buyPrice: 100 },
    { id: 'l1', symbol: 'SENSEX 84500 CE', mode: 'UPSTOX_LIVE', buyPrice: 250 },
    { id: 'p2', symbol: 'BANKNIFTY 51000 PE', buyPrice: 180 }, // default paper
  ];

  const paperFiltered = filterPaperTradeHistory(mixedRows);
  assert.equal(paperFiltered.length, 2);
  assert.equal(paperFiltered.some((r) => r.id === 'l1'), false);
  assert.equal(paperFiltered[0].mode, 'PAPER_TRADING');
  assert.equal(paperFiltered[1].mode, 'PAPER_TRADING');

  const liveArchived = filterLiveArchivedHistory(mixedRows);
  assert.equal(liveArchived.length, 1);
  assert.equal(liveArchived[0].id, 'l1');
  assert.equal(liveArchived[0].mode, 'UPSTOX_LIVE');
});

test('mergeLiveTradesWithArchive merges broker fills with archived live exits and preserves enriched metadata', () => {
  const brokerPairedTrades = [
    {
      id: 'trade_broker_1',
      symbol: 'SENSEX 84500 CE',
      instrumentKey: 'BSE_FO|84500CE',
      buyPrice: 250,
      sellPrice: 280,
      quantity: 10,
      realizedPnL: 300,
      closeTime: '2026-12-14T07:08:14.000Z',
    },
  ];

  const archivedLivePool = [
    {
      id: 'trade_archived_1',
      symbol: 'SENSEX 84500 CE',
      instrumentKey: 'BSE_FO|84500CE',
      buyPrice: 250,
      sellPrice: 280,
      quantity: 10,
      realizedPnL: 300,
      netRealizedPnL: 260.5,
      brokerageCharges: 39.5,
      openedAt: '12:38:10 pm',
      openedAtMs: 1797232090000,
      exitReason: '🎯 Target Profit Hit',
      mode: 'UPSTOX_LIVE',
      closeTime: '2026-12-14T07:08:14.000Z',
    },
    {
      id: 'trade_archived_2',
      symbol: 'NIFTY 24500 PE',
      buyPrice: 80,
      sellPrice: 95,
      quantity: 50,
      realizedPnL: 750,
      mode: 'UPSTOX_LIVE',
      closeTime: '2026-12-14T06:30:00.000Z',
    },
  ];

  const merged = mergeLiveTradesWithArchive(brokerPairedTrades, archivedLivePool);
  assert.equal(merged.length, 2);

  const matchedSensex = merged.find((t) => t.symbol === 'SENSEX 84500 CE');
  assert.ok(matchedSensex);
  assert.equal(matchedSensex.mode, 'UPSTOX_LIVE');
  assert.equal(matchedSensex.brokerageCharges, 39.5);
  assert.equal(matchedSensex.netRealizedPnL, 260.5);
  assert.equal(matchedSensex.openedAtMs, 1797232090000);
  assert.equal(matchedSensex.exitReason, '🎯 Target Profit Hit');

  const extraTrade = merged.find((t) => t.symbol === 'NIFTY 24500 PE');
  assert.ok(extraTrade);
  assert.equal(extraTrade.mode, 'UPSTOX_LIVE');
});

test('istTime client helpers accurately convert dates and formats without relying on system locale', () => {
  const epoch = 1797232090000; // specific timestamp
  assert.equal(toEpochMs(epoch), epoch);
  assert.equal(toEpochMs('2026-12-14T07:08:14.000Z'), 1797232094000);
  assert.equal(toEpochMs('2026-12-14 12:38:14'), 1797232094000);

  const timeFormatted = formatIstTime('2026-12-14T07:08:14.000Z');
  assert.match(timeFormatted, /12:38:14\s*(pm|PM)/i);

  const dateLabelEn = formatIstDateLabel('2026-12-14T07:08:14.000Z', 'en');
  assert.ok(dateLabelEn.length > 0);

  const dtObj = formatIstDateTime('2026-12-14T07:08:14.000Z', 'en');
  assert.match(dtObj.timeStr, /12:38:14\s*(pm|PM)/i);
  assert.equal(dtObj.isoDate, '2026-12-14');

  const dateKey = getIstDateKey('2026-12-14T07:08:14.000Z');
  assert.equal(dateKey, '2026-12-14');
});

test('tradingDataMappers maintains mode separation and detects mutations in financial fields', () => {
  const rawPositions = [
    { id: '1', symbol: 'NIFTY', mode: 'UPSTOX_LIVE' as const },
    { id: '2', symbol: 'BANKNIFTY' },
  ];
  const mapped = mapPaperHistory(rawPositions as any);
  assert.equal(mapped.find((p) => p.id === '1')?.mode, 'UPSTOX_LIVE');
  assert.equal(mapped.find((p) => p.id === '2')?.mode, 'PAPER_TRADING');

  const listA = [
    { id: 't1', sellPrice: 100, realizedPnL: 50, brokerageCharges: 20 },
  ];
  const listB = [
    { id: 't1', sellPrice: 105, realizedPnL: 55, brokerageCharges: 20 },
  ];
  assert.equal(isSameList(listA, listB), false);

  const listC = [
    { id: 't1', sellPrice: 100, realizedPnL: 50, brokerageCharges: 20 },
  ];
  assert.equal(isSameList(listA, listC), true);

  const merged = mergeUniqueTradeHistory(listA as any, [{ id: 't2', sellPrice: 200 }] as any);
  assert.equal(merged.length, 2);
});

test('metrics.ts and tradeUtils.ts compute accurate durations and short trade profits', () => {
  const shortTrade = {
    id: 'st1',
    symbol: 'SENSEX 84500 PE',
    type: 'SELL' as const,
    buyPrice: 300,
    sellPrice: 250,
    quantity: 10,
    realizedPnL: 500, // (300 - 250) * 10
    openedAtMs: 1797230000000,
    closeTime: '2026-12-14T07:08:00.000Z', // 1797232080000
    instrumentKey: 'BSE_FO|84500PE',
  };

  const metrics = computeMetrics([shortTrade as any]);
  assert.equal(metrics.totalTrades, 1);
  assert.equal(metrics.winningTrades, 1);
  assert.equal(metrics.grossProfit, 500);
  assert.ok(metrics.totalBrokerageCharges > 0);
  assert.ok(metrics.avgDurationMs > 0);

  const sessionDate = getTradeSessionDate(shortTrade as any, '2026-12-14');
  assert.equal(sessionDate, '2026-12-14');

  const durationStr = getTradeDuration(1797230000000, 1797232080000, 'en');
  assert.ok(durationStr?.includes('m') || durationStr?.includes('s'));

  const reasonLabel = translateExitReason('Target Profit Hit', 'en', 450, 500);
  assert.match(reasonLabel, /Target Profit/);

  const formattedDt = formatTradeDateTime(1797230000000, 'en');
  assert.ok(formattedDt.timeStr.includes(':'));
  assert.equal(formattedDt.rawDate, '2026-12-14');
});
