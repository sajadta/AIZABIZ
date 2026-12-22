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
}

export const computeTrailingStopLadder = ({
  staticStopLossPrice,
  isMicroDeployedOpt,
  avgOptionAtr,
  ltp,
  posNetPnL,
  peakNetProfit,
  peakGainPct,
  peakLtp,
  breakEvenWithBrokerage,
  minZeroLossPrice,
  isPeakExhaustion = false,
  dynamicPeakPullbackPct = 2.5,
}: TrailingLadderInput): number => {
  let candidateStopLoss = staticStopLossPrice;

  const tier0NetTrigger = isMicroDeployedOpt ? 45 : 180;
  const tier1NetTrigger = isMicroDeployedOpt ? 85 : 300;
  const effectivePeakNet = Math.max(posNetPnL, Number(peakNetProfit ?? 0));
  const slCushion = Math.max(0.25, Number((avgOptionAtr * 0.2).toFixed(2)));
  const maxNonTriggerSlCap = Number(Math.max(staticStopLossPrice, ltp - 0.15).toFixed(2));

  const netPeakPoints = Math.max(0, peakLtp - breakEvenWithBrokerage);

  // Tier 0: breakeven (including brokerage) once LTP clears it by a cushion, so
  // winning trades survive early 1-minute noise instead of stopping out near ₹0.
  const tier0MinPctForRupee = isMicroDeployedOpt ? 4.5 : 5.5;
  const tier1MinPctForRupee = isMicroDeployedOpt ? 5.5 : 7.5;
  const tier2MinPctForRupee = isMicroDeployedOpt ? 6.0 : 8.0;

  if (
    (peakGainPct >= 6.5 || (effectivePeakNet >= tier0NetTrigger && peakGainPct >= tier0MinPctForRupee)) &&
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

  // Runner-friendly percentage OR rupee-profit ladder: guarantees net profit while
  // giving winning options room to survive 8%–11% intraday pullbacks into +20%..+40%+ waves.
  if (netPeakPoints > 0) {
    if (peakGainPct >= 40.0 || (effectivePeakNet >= 3000 && peakGainPct >= 18.0)) {
      ratchet(0.82, 0.94);
    } else if (peakGainPct >= 25.0 || (effectivePeakNet >= 1900 && peakGainPct >= 14.0)) {
      ratchet(0.7, 0.92);
    } else if (peakGainPct >= 16.0 || (effectivePeakNet >= 1100 && peakGainPct >= 11.0)) {
      ratchet(0.6, 0.9);
    } else if (
      peakGainPct >= 10.5 ||
      (effectivePeakNet >= (isMicroDeployedOpt ? 220 : 550) && peakGainPct >= tier2MinPctForRupee)
    ) {
      ratchet(0.45, 0.89);
    }
  }

  // Peak exhaustion tighten: only engage after meaningful runner gain (>=14% or >=₹850 net)
  // with realistic 3.5%–5.5% pullback room so minor wicks don't choke +20% waves early.
  if (
    isPeakExhaustion &&
    netPeakPoints > 0 &&
    (peakGainPct >= 14.0 || effectivePeakNet >= (isMicroDeployedOpt ? 260 : 850))
  ) {
    const boundedPullbackPct = Math.max(3.5, Math.min(5.5, dynamicPeakPullbackPct));
    const tightBreathingRoom = 1 - boundedPullbackPct / 100;
    ratchet(0.72, tightBreathingRoom);
  }

  return candidateStopLoss;
};
