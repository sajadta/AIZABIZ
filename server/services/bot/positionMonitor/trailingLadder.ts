// Trailing stop ladder: locks breakeven after a small gain, then ratchets the stop
// upward through profit tiers so net gains are never handed back.

export interface TrailingLadderInput {
  staticStopLossPrice: number;
  isMicroDeployedOpt: boolean;
  avgOptionAtr: number;
  ltp: number;
  buyPrice: number;
  posNetPnL: number;
  peakNetProfit?: number;
  peakGainPct: number;
  peakLtp: number;
  breakEvenWithBrokerage: number;
  minZeroLossPrice: number;
  isPeakExhaustion?: boolean;
  dynamicPeakPullbackPct?: number;
  maxAllowedRupeeLoss?: number;
}

export const computeTrailingStopLadder = ({
  staticStopLossPrice,
  isMicroDeployedOpt,
  avgOptionAtr,
  ltp,
  buyPrice,
  posNetPnL,
  peakNetProfit,
  peakGainPct,
  peakLtp,
  breakEvenWithBrokerage,
  minZeroLossPrice,
  isPeakExhaustion = false,
  dynamicPeakPullbackPct = 2.5,
  maxAllowedRupeeLoss = 0,
}: TrailingLadderInput): number => {
  let candidateStopLoss = staticStopLossPrice;

  // 100% dynamic R-multiple triggers (zero hardcoded rupee profit numbers).
  // Falls back purely to a percentage-of-notional risk estimate if a caller omits maxAllowedRupeeLoss.
  const effectiveRiskUnit =
    maxAllowedRupeeLoss > 0
      ? maxAllowedRupeeLoss
      : Math.max(1, (buyPrice - staticStopLossPrice) * (isMicroDeployedOpt ? 1 : 60));
  const tier0NetTrigger = Math.round(effectiveRiskUnit * (isMicroDeployedOpt ? 0.25 : 0.78));
  const tier1NetTrigger = Math.round(effectiveRiskUnit * (isMicroDeployedOpt ? 0.35 : 0.65));
  const costFloorNetTrigger = Math.round(effectiveRiskUnit * (isMicroDeployedOpt ? 0.28 : 0.55));
  const costFloorMinPct = isMicroDeployedOpt ? 3.5 : 6.5;
  const effectivePeakNet = Math.max(posNetPnL, Number(peakNetProfit ?? 0));
  const slCushion = Math.max(0.25, Number((avgOptionAtr * 0.2).toFixed(2)));
  const maxNonTriggerSlCap = Number(Math.max(staticStopLossPrice, ltp - 0.15).toFixed(2));

  const netPeakPoints = Math.max(0, peakLtp - breakEvenWithBrokerage);
  const isNearOneRProfit =
    !isMicroDeployedOpt &&
    maxAllowedRupeeLoss > 0 &&
    effectivePeakNet >= maxAllowedRupeeLoss * 0.85 &&
    peakGainPct >= 4.0;
  const isAboveOneRProfit =
    !isMicroDeployedOpt &&
    maxAllowedRupeeLoss > 0 &&
    effectivePeakNet >= maxAllowedRupeeLoss * 1.15 &&
    peakGainPct >= 5.0;

  // Soft entry-cost floor: give non-micro trades room up to +6.5% & +0.55R net (or +0.85R net
  // on multi-lot high-capital accounts) before lifting SL to entry price, so normal early
  // pullbacks never choke a rally while near-1R winners never flip into full -1R losses.
  if (
    buyPrice > 0 &&
    ((effectivePeakNet >= costFloorNetTrigger && peakGainPct >= costFloorMinPct) ||
      isNearOneRProfit) &&
    ltp >= buyPrice + slCushion
  ) {
    candidateStopLoss = Math.max(
      candidateStopLoss,
      Math.min(buyPrice, maxNonTriggerSlCap),
    );
  }

  // Tier 0: breakeven (including brokerage) once LTP clears it by a cushion.
  // Requires 10.0% / 0.78R (or 1.15R net profit on larger multi-lot accounts) to let positions
  // breathe through normal pullbacks and capture full profit rallies.
  // Multi-lot accounts keep tier1 loose zero-loss breakeven at +7.5% while requiring +10.0%
  // before tight R-scaled profit-ratcheting so fast pops (+8.3%) aren't choked prematurely.
  const isMultiLotCapital = !isMicroDeployedOpt && maxAllowedRupeeLoss >= buyPrice * 10;
  const tier0MinPct = isMicroDeployedOpt ? 6.5 : 10.0;
  const tier0MinPctForRupee = isMicroDeployedOpt ? 4.5 : 10.0;
  const tier1MinPctForRupee = isMicroDeployedOpt ? 5.5 : 7.5;
  const tier2MinPctForRupee = isMicroDeployedOpt ? 6.0 : isMultiLotCapital ? 10.0 : 8.0;

  if (
    (peakGainPct >= tier0MinPct ||
      (effectivePeakNet >= tier0NetTrigger && peakGainPct >= tier0MinPctForRupee) ||
      isAboveOneRProfit) &&
    ltp >= breakEvenWithBrokerage + slCushion
  ) {
    candidateStopLoss = Math.max(
      candidateStopLoss,
      Math.min(breakEvenWithBrokerage, maxNonTriggerSlCap),
    );
  }

  if (
    (peakGainPct >= 10.5 || (effectivePeakNet >= tier1NetTrigger && peakGainPct >= tier1MinPctForRupee)) &&
    ltp >= minZeroLossPrice + slCushion
  ) {
    candidateStopLoss = Math.max(candidateStopLoss, Math.min(minZeroLossPrice, maxNonTriggerSlCap));
  }

  const ratchet = (keepFraction: number, breathingRoom: number) => {
    const dynamicPeakGainLock = Number(
      (breakEvenWithBrokerage + netPeakPoints * keepFraction).toFixed(2),
    );
    const breathingRoomPrice = Number((peakLtp * breathingRoom).toFixed(2));
    candidateStopLoss = Math.max(
      candidateStopLoss,
      minZeroLossPrice,
      Math.max(dynamicPeakGainLock, breathingRoomPrice),
    );
  };

  // Runner-friendly percentage OR pure R-scaled profit ladder (zero fixed rupee thresholds).
  const tier1LadderNet = Math.round(effectiveRiskUnit * (isMicroDeployedOpt ? 0.7 : 0.85));
  const tier2LadderNet = Math.round(effectiveRiskUnit * 1.35);
  const tier3LadderNet = Math.round(effectiveRiskUnit * 2.1);
  const tier4LadderNet = Math.round(effectiveRiskUnit * 3.0);
  if (netPeakPoints > 0) {
    if (peakGainPct >= 40.0 || (effectivePeakNet >= tier4LadderNet && peakGainPct >= 18.0)) {
      ratchet(0.82, 0.94);
    } else if (peakGainPct >= 25.0 || (effectivePeakNet >= tier3LadderNet && peakGainPct >= 14.0)) {
      ratchet(0.7, 0.92);
    } else if (peakGainPct >= 16.0 || (effectivePeakNet >= tier2LadderNet && peakGainPct >= 11.0)) {
      ratchet(0.6, 0.9);
    } else if (
      peakGainPct >= 10.5 ||
      (effectivePeakNet >= tier1LadderNet && peakGainPct >= tier2MinPctForRupee)
    ) {
      ratchet(0.45, 0.89);
    }
  }

  // Peak exhaustion tighten: only engage after meaningful runner gain (>=14% or >=1.5R net)
  // with realistic 3.5%–5.5% pullback room so minor wicks don't choke +20% waves early.
  const exhaustionRupeeTrigger = Math.round(effectiveRiskUnit * (isMicroDeployedOpt ? 0.95 : 1.5));
  if (
    isPeakExhaustion &&
    netPeakPoints > 0 &&
    (peakGainPct >= 14.0 || effectivePeakNet >= exhaustionRupeeTrigger)
  ) {
    const boundedPullbackPct = Math.max(3.5, Math.min(5.5, dynamicPeakPullbackPct));
    const tightBreathingRoom = 1 - boundedPullbackPct / 100;
    ratchet(0.72, tightBreathingRoom);
  }

  return candidateStopLoss;
};
