// Strategy mode & short-option margin rules: ensures HYBRID_AUTO_REGIME
// accurately switches between option buying and selling only when sufficient margin exists.
import type { OptionStrategyMode } from '../../../src/types';

export interface StrategyExecutionContext {
  optionStrategyMode?: OptionStrategyMode | string;
  marketRegimeMode?: 'TRENDING_OPTION_BUYING' | 'HIGH_VIX_BREAKOUT' | 'LOW_VIX_RANGE_GUARD';
  effectiveCapital?: number;
  adxValue?: number;
}

export interface StrategyExecutionDecision {
  executionSide: 'OPTION_BUYING' | 'OPTION_SELLING';
  isOptionSellingMode: boolean;
  reason: string;
}

/**
 * Conservative SPAN + Exposure margin required to sell 1 naked index option lot.
 */
export function estimateShortOptionMarginPerLot(
  underlyingSpot: number,
  lotSize: number,
): number {
  const spot = Math.max(0, Number(underlyingSpot || 0));
  const qty = Math.max(1, Number(lotSize || 1));
  if (spot <= 0) return 110000;
  return Math.max(75000, Math.round(spot * qty * 0.085));
}

/**
 * Resolves whether an option trade should execute via OPTION_BUYING or OPTION_SELLING.
 * In HYBRID_AUTO_REGIME, option selling is activated only when the market regime is
 * range-bound (`LOW_VIX_RANGE_GUARD`) AND the account has realistic SPAN margin (>= ₹1,10,000).
 */
export function resolveEffectiveOptionExecution({
  optionStrategyMode,
  marketRegimeMode,
  effectiveCapital = 0,
  adxValue = 20,
}: StrategyExecutionContext): StrategyExecutionDecision {
  const mode = String(optionStrategyMode || 'HYBRID_AUTO_REGIME').toUpperCase();
  const cap = Number(effectiveCapital || 0);

  if (mode === 'OPTION_BUYING') {
    return {
      executionSide: 'OPTION_BUYING',
      isOptionSellingMode: false,
      reason: 'Explicit OPTION_BUYING mode configured.',
    };
  }

  if (mode === 'OPTION_SELLING') {
    return {
      executionSide: 'OPTION_SELLING',
      isOptionSellingMode: true,
      reason: 'Explicit OPTION_SELLING theta-decay mode configured.',
    };
  }

  // HYBRID_AUTO_REGIME or MULTI_LEG_STRANGLE: adapt to regime + real SPAN margin eligibility
  const isRangeRegime = marketRegimeMode === 'LOW_VIX_RANGE_GUARD' || adxValue < 16;
  if (isRangeRegime && cap >= 110000) {
    return {
      executionSide: 'OPTION_SELLING',
      isOptionSellingMode: true,
      reason: `HYBRID_AUTO_REGIME selected OPTION_SELLING (LOW_VIX_RANGE_GUARD, capital ₹${Math.round(cap).toLocaleString('en-IN')}).`,
    };
  }

  return {
    executionSide: 'OPTION_BUYING',
    isOptionSellingMode: false,
    reason:
      isRangeRegime && cap > 0 && cap < 110000
        ? `HYBRID_AUTO_REGIME kept OPTION_BUYING (capital ₹${Math.round(cap).toLocaleString('en-IN')} < ₹1,10,000 short SPAN margin).`
        : 'HYBRID_AUTO_REGIME selected OPTION_BUYING for directional momentum.',
  };
}
