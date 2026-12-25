// Pure concurrency slot and per-trade capital slicing helpers for multi-index trading.

export interface ConcurrentSlotsInput {
  effectiveCapital: number;
  userConfiguredMax: number;
  openPositionsCount: number;
  mode: string;
}

export interface ConcurrentSlotsResult {
  maxAllowedConcurrent: number;
  remainingSlots: number;
}

export function computeConcurrentSlots({
  effectiveCapital,
  userConfiguredMax,
  openPositionsCount,
  mode,
}: ConcurrentSlotsInput): ConcurrentSlotsResult {
  let maxAllowedConcurrent: number;
  if (userConfiguredMax > 0) {
    maxAllowedConcurrent = Math.min(6, Math.max(1, userConfiguredMax));
  } else {
    const slotUnit = mode === 'UPSTOX_LIVE' ? 6500 : 6000;
    const rawSlots = Math.floor(Math.max(0, effectiveCapital) / slotUnit);
    maxAllowedConcurrent = Math.max(1, Math.min(4, rawSlots || 1));
  }
  const remainingSlots = Math.max(0, maxAllowedConcurrent - Math.max(0, openPositionsCount));
  return { maxAllowedConcurrent, remainingSlots };
}

export interface PerTradeBudgetInput {
  effectiveCapital: number;
  remainingSlots: number;
}

export function computePerTradeCapitalBudget({
  effectiveCapital,
  remainingSlots,
}: PerTradeBudgetInput): number {
  if (effectiveCapital <= 0) return 0;
  if (remainingSlots <= 1) return Number(effectiveCapital.toFixed(2));
  // Only slice cash across concurrent slots when each slot stays solidly inside
  // the STANDARD ATM tier (>= ₹6,000/slot) to avoid 3–4% brokerage-drag lottery strikes.
  if (effectiveCapital >= 12000) {
    return Number((effectiveCapital / remainingSlots).toFixed(2));
  }
  return Number(effectiveCapital.toFixed(2));
}
