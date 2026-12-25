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

test('computeConcurrentSlots keeps ₹10k accounts in 1 quality STANDARD slot and scales above ₹12k', () => {
  const paperTenK = computeConcurrentSlots({
    effectiveCapital: 10000,
    userConfiguredMax: 0,
    openPositionsCount: 0,
    mode: 'PAPER_TRADING',
  });
  assert.equal(paperTenK.maxAllowedConcurrent, 1);
  assert.equal(paperTenK.remainingSlots, 1);

  const paperTwelveK = computeConcurrentSlots({
    effectiveCapital: 12500,
    userConfiguredMax: 0,
    openPositionsCount: 0,
    mode: 'PAPER_TRADING',
  });
  assert.equal(paperTwelveK.maxAllowedConcurrent, 2);
  assert.equal(paperTwelveK.remainingSlots, 2);

  const paperWithOneOpen = computeConcurrentSlots({
    effectiveCapital: 12500,
    userConfiguredMax: 0,
    openPositionsCount: 1,
    mode: 'PAPER_TRADING',
  });
  assert.equal(paperWithOneOpen.remainingSlots, 1);

  const liveHighCap = computeConcurrentSlots({
    effectiveCapital: 20000,
    userConfiguredMax: 0,
    openPositionsCount: 0,
    mode: 'UPSTOX_LIVE',
  });
  assert.equal(liveHighCap.maxAllowedConcurrent, 3);

  const explicitTwo = computeConcurrentSlots({
    effectiveCapital: 25000,
    userConfiguredMax: 2,
    openPositionsCount: 2,
    mode: 'PAPER_TRADING',
  });
  assert.equal(explicitTwo.remainingSlots, 0);
});

test('computePerTradeCapitalBudget slices cash only when budget stays inside STANDARD tier (>= ₹12,000)', () => {
  const sliced = computePerTradeCapitalBudget({
    effectiveCapital: 18000,
    remainingSlots: 3,
  });
  assert.equal(sliced, 6000);

  const singleSlot = computePerTradeCapitalBudget({
    effectiveCapital: 6000,
    remainingSlots: 1,
  });
  assert.equal(singleSlot, 6000);

  const subTwelveK = computePerTradeCapitalBudget({
    effectiveCapital: 9784,
    remainingSlots: 2,
  });
  assert.equal(subTwelveK, 9784, 'below ₹12,000 keeps full budget so strikes stay in STANDARD ATM tier');
});

test('winning exit uses 2m cooldown while loss exit keeps 3m cooldown and caps strikes to 1 entry/day', () => {
  assert.equal(PROFIT_POST_EXIT_COOLDOWN_MS, 120_000);
  assert.equal(GLOBAL_POST_EXIT_COOLDOWN_MS, 180_000);
  assert.equal(SAME_UNDERLYING_DIRECTION_COOLDOWN_MS, 720_000);
  assert.equal(MAX_STRIKE_ENTRIES_TRENDING, 1);
  assert.ok(PROFIT_POST_EXIT_COOLDOWN_MS < GLOBAL_POST_EXIT_COOLDOWN_MS);
});
