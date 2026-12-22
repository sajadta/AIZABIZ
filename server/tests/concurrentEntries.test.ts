import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeConcurrentSlots,
  computePerTradeCapitalBudget,
} from '../services/bot/entryScan/concurrentAllocation';
import {
  PROFIT_POST_EXIT_COOLDOWN_MS,
  GLOBAL_POST_EXIT_COOLDOWN_MS,
  SAME_UNDERLYING_DIRECTION_COOLDOWN_MS,
  MAX_STRIKE_ENTRIES_TRENDING,
} from '../services/bot/antiChurn';

test('computeConcurrentSlots allocates multiple slots automatically based on capital and remaining capacity', () => {
  const paperTenK = computeConcurrentSlots({
    effectiveCapital: 10000,
    userConfiguredMax: 0,
    openPositionsCount: 0,
    mode: 'PAPER_TRADING',
  });
  assert.equal(paperTenK.maxAllowedConcurrent, 3);
  assert.equal(paperTenK.remainingSlots, 3);

  const paperWithOneOpen = computeConcurrentSlots({
    effectiveCapital: 10000,
    userConfiguredMax: 0,
    openPositionsCount: 1,
    mode: 'PAPER_TRADING',
  });
  assert.equal(paperWithOneOpen.remainingSlots, 2);

  const liveHighCap = computeConcurrentSlots({
    effectiveCapital: 15000,
    userConfiguredMax: 0,
    openPositionsCount: 0,
    mode: 'UPSTOX_LIVE',
  });
  assert.equal(liveHighCap.maxAllowedConcurrent, 4);

  const explicitTwo = computeConcurrentSlots({
    effectiveCapital: 25000,
    userConfiguredMax: 2,
    openPositionsCount: 2,
    mode: 'PAPER_TRADING',
  });
  assert.equal(explicitTwo.remainingSlots, 0);
});

test('computePerTradeCapitalBudget slices available cash evenly across concurrent slots', () => {
  const sliced = computePerTradeCapitalBudget({
    effectiveCapital: 9900,
    remainingSlots: 3,
  });
  assert.equal(sliced, 3300);

  const singleSlot = computePerTradeCapitalBudget({
    effectiveCapital: 6000,
    remainingSlots: 1,
  });
  assert.equal(singleSlot, 6000);

  const smallAccount = computePerTradeCapitalBudget({
    effectiveCapital: 3500,
    remainingSlots: 2,
  });
  assert.equal(smallAccount, 3500, 'below 4800 keeps full small budget for 1 quality lot');
});

test('winning exit uses 2m cooldown while loss exit keeps 3m cooldown and caps strikes to 1 entry/day', () => {
  assert.equal(PROFIT_POST_EXIT_COOLDOWN_MS, 120_000);
  assert.equal(GLOBAL_POST_EXIT_COOLDOWN_MS, 180_000);
  assert.equal(SAME_UNDERLYING_DIRECTION_COOLDOWN_MS, 720_000);
  assert.equal(MAX_STRIKE_ENTRIES_TRENDING, 1);
  assert.ok(PROFIT_POST_EXIT_COOLDOWN_MS < GLOBAL_POST_EXIT_COOLDOWN_MS);
});
