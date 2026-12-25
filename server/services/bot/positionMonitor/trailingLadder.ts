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

  const tier0NetTrigger = isMicroDeployedOpt ? 45 : 500;
  const tier1NetTrigger = isMicroDeployedOpt ? 85 : 500;
  const costFloorNetTrigger = isMicroDeployedOpt ? 70 : 350;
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

  // Soft entry-cost floor: give non-micro trades room up to +6.5% / +₹350 net (or +0.85R net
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
  // Relaxed to 10.0%/₹500 on non-micro trades to let positions breathe through normal pullbacks
  // and capture full profit rallies (or 1.15R net profit on larger multi-lot accounts).
  const tier0MinPct = isMicroDeployedOpt ? 6.5 : 10.0;
  const tier0MinPctForRupee = isMicroDeployedOpt ? 4.5 : 10.0;
  const tier1MinPctForRupee = isMicroDeployedOpt ? 5.5 : 7.5;
  const tier2MinPctForRupee = isMicroDeployedOpt ? 6.0 : 8.0;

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

  // Runner-friendly percentage OR R-scaled rupee-profit ladder: guarantees net profit while
  // giving winning options room to survive 8%–11% intraday pullbacks into +20%..+40%+ waves.
  // Scaling rupee triggers by maxAllowedRupeeLoss keeps ₹20k accounts unchanged while preventing
  // ₹1L+ multi-lot positions from choking early at tiny rupee gains.
  const tier1LadderNet = isMicroDeployedOpt
    ? 220
    : Math.max(550, Math.round(maxAllowedRupeeLoss * 0.85));
  const tier2LadderNet = Math.max(1100, Math.round(maxAllowedRupeeLoss * 1.35));
  const tier3LadderNet = Math.max(1900, Math.round(maxAllowedRupeeLoss * 2.1));
  const tier4LadderNet = Math.max(3000, Math.round(maxAllowedRupeeLoss * 3.0));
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
  const exhaustionRupeeTrigger = isMicroDeployedOpt
    ? 260
    : Math.max(850, Math.round(maxAllowedRupeeLoss * 1.5));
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
