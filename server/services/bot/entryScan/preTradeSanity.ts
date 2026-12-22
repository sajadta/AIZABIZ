// Pre-Trade Runtime Sanity Circuit Breaker:
// Final invariant gate executed right before paper or live order placement so
// malformed prices, inverted brackets/time windows, index keys, seller walls,
// or broken OI-wall strikes can never enter a real trade.
import type { SizedOptionCandidate } from './tradeTypes';

export interface PreTradeSanityResult {
  valid: boolean;
  reason?: string;
}

/**
 * Parses forecast strings like "18–45 mins" or "12-30 mins" and verifies low <= high.
 * Returns true if the format is absent/unparseable or monotonic, false only if inverted.
 */
function isForecastTimeRangeValid(estMinutes?: string): boolean {
  if (!estMinutes) return true;
  const nums = estMinutes.match(/\d+(?:\.\d+)?/g);
  if (!nums || nums.length < 2) return true;
  const low = Number(nums[0]);
  const high = Number(nums[1]);
  if (!Number.isFinite(low) || !Number.isFinite(high)) return true;
  return low > 0 && low <= high;
}

export function validateSizedCandidateSanity(
  cand: Partial<SizedOptionCandidate> | null | undefined,
): PreTradeSanityResult {
  if (!cand) {
    return { valid: false, reason: 'Candidate payload is empty.' };
  }

  const symbol = String(cand.optionSymbol || '').trim();
  const key = String(cand.optInstrumentKey || '').trim();
  if (!symbol || !key) {
    return { valid: false, reason: 'Missing optionSymbol or optInstrumentKey.' };
  }

  if (!cand.isEquityTrade && key.toUpperCase().includes('INDEX')) {
    return {
      valid: false,
      reason: `Blocked direct INDEX instrument order (${key}); options must trade FO contracts.`,
    };
  }

  const price = Number(cand.optionPrice);
  if (!Number.isFinite(price) || price <= 0) {
    return { valid: false, reason: `Invalid entry price (${cand.optionPrice}).` };
  }

  const lotSize = Number(cand.lotSize);
  const qty = Number(cand.targetQuantity);
  if (
    !Number.isFinite(lotSize) ||
    lotSize < 1 ||
    !Number.isFinite(qty) ||
    qty < lotSize ||
    (!cand.isEquityTrade && qty % lotSize !== 0)
  ) {
    return {
      valid: false,
      reason: `Invalid quantity/lotSize alignment (qty=${cand.targetQuantity}, lotSize=${cand.lotSize}).`,
    };
  }

  const totalCash = Number(cand.totalRequiredCashWithBrokerage);
  const entryCash = Number(cand.entryRequiredCash ?? totalCash);
  if (
    !Number.isFinite(totalCash) ||
    totalCash <= 0 ||
    !Number.isFinite(entryCash) ||
    entryCash <= 0
  ) {
    return { valid: false, reason: `Invalid required cash (${cand.totalRequiredCashWithBrokerage}).` };
  }

  const sl = Number(cand.effectiveStopLoss);
  const target1 = Number(cand.effectiveTarget1);
  if (!Number.isFinite(sl) || !Number.isFinite(target1) || sl <= 0 || target1 <= 0) {
    return {
      valid: false,
      reason: `Missing or non-positive SL/Target (SL=${cand.effectiveStopLoss}, T1=${cand.effectiveTarget1}).`,
    };
  }

  if (cand.isOptionSellingEntry) {
    if (sl <= price || target1 >= price) {
      return {
        valid: false,
        reason: `Inverted OPTION_SELLING bracket (entry=${price}, SL=${sl}, T1=${target1}).`,
      };
    }
  } else {
    if (sl >= price || target1 <= price) {
      return {
        valid: false,
        reason: `Inverted BUY bracket (entry=${price}, SL=${sl}, T1=${target1}).`,
      };
    }
  }

  if (cand.execOrderType === 'LIMIT') {
    const limitPx = Number(cand.limitPriceWithSlippageGuard);
    if (!Number.isFinite(limitPx) || limitPx <= 0) {
      return { valid: false, reason: `Invalid LIMIT price (${cand.limitPriceWithSlippageGuard}).` };
    }
  }

  const expNet = Number(cand.expectedNetProfit);
  if (!Number.isFinite(expNet) || expNet <= 0) {
    return {
      valid: false,
      reason: `Non-positive expected net profit after brokerage (₹${cand.expectedNetProfit}).`,
    };
  }

  if (!cand.isEquityTrade) {
    const spot = Number(
      cand.bestCandidate?.underlyingSpot ||
        cand.signal?.institutionalQuantAnalysis?.underlyingSpotLtp ||
        0,
    );
    // All supported NSE/BSE indices trade well above 500; lower numbers indicate an option price leak.
    if (spot > 0 && spot <= 500) {
      return {
        valid: false,
        reason: `Corrupted underlying spot (${spot}) — option premium leaked into spot field.`,
      };
    }

    const estMins = cand.signal?.institutionalQuantAnalysis?.estimatedMinutesToTarget;
    if (!isForecastTimeRangeValid(estMins)) {
      return {
        valid: false,
        reason: `Inverted forecast time window (${estMins}).`,
      };
    }

    const bc = cand.bestCandidate;
    if (bc) {
      const absDelta = Math.abs(Number(bc.delta ?? 0));
      if (bc.delta !== undefined && Number.isFinite(absDelta) && absDelta > 0 && absDelta < 0.02) {
        return {
          valid: false,
          reason: `Rejected extreme far-OTM delta (Δ=${absDelta.toFixed(3)} < 0.02).`,
        };
      }

      const bidAskRatio = Number(bc.bidAskRatio ?? 0);
      if (Number.isFinite(bidAskRatio) && bidAskRatio > 0 && bidAskRatio < 0.62) {
        return {
          valid: false,
          reason: `Heavy seller wall detected in orderbook (bid/ask=${bidAskRatio.toFixed(2)} < 0.62).`,
        };
      }

      const rvol = Number(cand.signal?.indicators?.rvol ?? 1.0);
      const strike = Number(bc.strikePrice ?? 0);
      const callWall = Number(bc.callWallStrike ?? 0);
      const putWall = Number(bc.putWallStrike ?? 0);
      if (!cand.isOptionSellingEntry && strike > 0 && rvol < 1.35) {
        if (bc.optType === 'CE' && callWall > 0 && strike > callWall) {
          return {
            valid: false,
            reason: `Strike ${strike} CE sits above unbroken Call OI wall ${callWall} without volume surge (RVOL ${rvol.toFixed(2)}).`,
          };
        }
        if (bc.optType === 'PE' && putWall > 0 && strike < putWall) {
          return {
            valid: false,
            reason: `Strike ${strike} PE sits below unbroken Put OI wall ${putWall} without volume surge (RVOL ${rvol.toFixed(2)}).`,
          };
        }
      }
    }
  }

  return { valid: true };
}
