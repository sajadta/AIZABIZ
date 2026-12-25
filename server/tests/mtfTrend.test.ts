import test from 'node:test';
import assert from 'node:assert/strict';
import type { CandleData } from '../../src/types';
import {
  buildMtfTrend,
  passesHigherTimeframeFilter,
} from '../../src/utils/indicators/signals/mtfTrend';

const buildCandles = (closes: number[], startMs: number, stepMs = 60_000): CandleData[] =>
  closes.map((close, i) => ({
    timestamp: startMs + i * stepMs,
    open: i === 0 ? close : closes[i - 1],
    high: close + 1,
    low: close - 1,
    close,
    volume: 1000,
  })) as CandleData[];

test('buildMtfTrend returns NEUTRAL when there are not enough candles for the timeframe', () => {
  const candles = buildCandles([100, 101, 102], Date.UTC(2026, 10, 17, 3, 45));
  assert.equal(buildMtfTrend(candles, 102, 5), 'NEUTRAL');
});

test('buildMtfTrend detects a bullish higher-high higher-low structure with clock-aligned IST bars', () => {
  const closes: number[] = [];
  for (let i = 0; i < 40; i++) closes.push(100 + i * 2);
  const candles = buildCandles(closes, Date.UTC(2026, 10, 17, 3, 45));
  assert.equal(buildMtfTrend(candles, closes[closes.length - 1], 5), 'BULLISH');
});

test('buildMtfTrend detects a bearish lower-high lower-low structure', () => {
  const closes: number[] = [];
  for (let i = 0; i < 40; i++) closes.push(200 - i * 2);
  const candles = buildCandles(closes, Date.UTC(2026, 10, 17, 3, 45));
  assert.equal(buildMtfTrend(candles, closes[closes.length - 1], 5), 'BEARISH');
});

test('buildMtfTrend falls back to positional grouping when candles carry no timestamps', () => {
  const closes: number[] = [];
  for (let i = 0; i < 40; i++) closes.push(100 + i);
  const candles = closes.map((close, i) => ({
    open: i === 0 ? close : closes[i - 1],
    high: close + 0.5,
    low: close - 0.5,
    close,
    volume: 500,
  })) as CandleData[];
  assert.equal(buildMtfTrend(candles, closes[closes.length - 1], 5), 'BULLISH');
});

test('buildMtfTrend computes 30m higher-timeframe trend cleanly from 1m warmup candles', () => {
  const start = Date.UTC(2026, 10, 17, 3, 45);
  assert.equal(buildMtfTrend(buildCandles(Array(40).fill(100), start), 100, 30), 'NEUTRAL');

  const upCloses: number[] = [];
  for (let i = 0; i < 150; i++) upCloses.push(24000 + i * 2);
  assert.equal(
    buildMtfTrend(buildCandles(upCloses, start), upCloses[upCloses.length - 1], 30),
    'BULLISH',
  );

  const downCloses: number[] = [];
  for (let i = 0; i < 150; i++) downCloses.push(24500 - i * 2);
  assert.equal(
    buildMtfTrend(buildCandles(downCloses, start), downCloses[downCloses.length - 1], 30),
    'BEARISH',
  );
});

test('passesHigherTimeframeFilter enforces strict 15m/30m alignment and vetoes counter-trend entries', () => {
  // HOLD always blocked
  assert.equal(
    passesHigherTimeframeFilter({
      signalType: 'HOLD',
      timeframe5m: 'BULLISH',
      timeframe15m: 'BULLISH',
      timeframe30m: 'BULLISH',
    }),
    false,
  );

  // BUY cases
  assert.equal(
    passesHigherTimeframeFilter({
      signalType: 'BUY',
      timeframe5m: 'NEUTRAL',
      timeframe15m: 'BULLISH',
      timeframe30m: 'BULLISH',
    }),
    true,
    'full 15m + 30m bullish alignment passes even on minor 5m pullback',
  );
  assert.equal(
    passesHigherTimeframeFilter({
      signalType: 'BUY',
      timeframe5m: 'BULLISH',
      timeframe15m: 'BULLISH',
      timeframe30m: 'BEARISH',
    }),
    false,
    '30m BEARISH vetoes BUY entry',
  );
  assert.equal(
    passesHigherTimeframeFilter({
      signalType: 'BUY',
      timeframe5m: 'BULLISH',
      timeframe15m: 'BEARISH',
      timeframe30m: 'BULLISH',
    }),
    false,
    '15m BEARISH vetoes BUY entry',
  );
  assert.equal(
    passesHigherTimeframeFilter({
      signalType: 'BUY',
      timeframe5m: 'BULLISH',
      timeframe15m: 'BULLISH',
      timeframe30m: 'NEUTRAL',
    }),
    true,
    'early-session neutral 30m allows entry only when 5m + 15m align',
  );
  assert.equal(
    passesHigherTimeframeFilter({
      signalType: 'BUY',
      timeframe5m: 'NEUTRAL',
      timeframe15m: 'BULLISH',
      timeframe30m: 'NEUTRAL',
    }),
    false,
    'neutral 30m with unconfirmed 5m is rejected to avoid chop',
  );
  assert.equal(
    passesHigherTimeframeFilter({
      signalType: 'BUY',
      timeframe5m: 'BULLISH',
      timeframe15m: 'NEUTRAL',
      timeframe30m: 'BULLISH',
    }),
    false,
    'neutral 15m must confirm before BUY entry',
  );

  // SELL cases
  assert.equal(
    passesHigherTimeframeFilter({
      signalType: 'SELL',
      timeframe5m: 'BEARISH',
      timeframe15m: 'BEARISH',
      timeframe30m: 'BEARISH',
    }),
    true,
  );
  assert.equal(
    passesHigherTimeframeFilter({
      signalType: 'SELL',
      timeframe5m: 'BEARISH',
      timeframe15m: 'BEARISH',
      timeframe30m: 'BULLISH',
    }),
    false,
    '30m BULLISH vetoes SELL entry',
  );
  assert.equal(
    passesHigherTimeframeFilter({
      signalType: 'SELL',
      timeframe5m: 'BEARISH',
      timeframe15m: 'BEARISH',
      timeframe30m: 'NEUTRAL',
    }),
    true,
  );
  assert.equal(
    passesHigherTimeframeFilter({
      signalType: 'SELL',
      timeframe5m: 'NEUTRAL',
      timeframe15m: 'BEARISH',
      timeframe30m: 'NEUTRAL',
    }),
    false,
  );
});
