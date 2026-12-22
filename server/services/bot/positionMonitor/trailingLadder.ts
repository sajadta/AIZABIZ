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

  const tier0NetTrigger = isMicroDeployedOpt ? 45 : 75;
  const tier1NetTrigger = isMicroDeployedOpt ? 85 : 150;
  const effectivePeakNet = Math.max(posNetPnL, Number(peakNetProfit ?? 0));
  const slCushion = Math.max(0.25, Number((avgOptionAtr * 0.2).toFixed(2)));
  const maxNonTriggerSlCap = Number(Math.max(staticStopLossPrice, ltp - 0.15).toFixed(2));

  const netPeakPoints = Math.max(0, peakLtp - breakEvenWithBrokerage);

  // Tier 0: breakeven (including brokerage) once LTP clears it by a cushion, so
  // cheap options never get a stop at or above the live price.
  // Require a minimum percentage move alongside rupee triggers so high-premium
  // contracts (e.g. ₹490–₹530 SENSEX) are not strangled by 1.2%–2.4% noise.
  const tier0MinPctForRupee = isMicroDeployedOpt ? 4.0 : 4.5;
  const tier1MinPctForRupee = isMicroDeployedOpt ? 4.5 : 5.5;
  const tier2MinPctForRupee = isMicroDeployedOpt ? 5.0 : 6.5;

  if (
    (peakGainPct >= 6.0 || (effectivePeakNet >= tier0NetTrigger && peakGainPct >= tier0MinPctForRupee)) &&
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

  // Scale-invariant percentage OR rupee-profit ladder so high-premium contracts
  // (e.g. ₹350-₹420 SENSEX options hitting +₹550 to +₹1,500 at +8%..+23%) lock profit smoothly
  // without getting choked out below normal ATR volatility.
  if (netPeakPoints > 0) {
    if (peakGainPct >= 45.0 || (effectivePeakNet >= 2800 && peakGainPct >= 12.0)) {
      ratchet(0.88, 0.94);
    } else if (peakGainPct >= 28.0 || (effectivePeakNet >= 1600 && peakGainPct >= 10.0)) {
      ratchet(0.8, 0.92);
    } else if (peakGainPct >= 18.0 || (effectivePeakNet >= 950 && peakGainPct >= 8.0)) {
      ratchet(0.68, 0.9);
    } else if (peakGainPct >= 12.0 || (effectivePeakNet >= 600 && peakGainPct >= 7.0)) {
      ratchet(0.55, 0.89);
    } else if (
      peakGainPct >= 8.0 ||
      (effectivePeakNet >= (isMicroDeployedOpt ? 180 : 380) && peakGainPct >= tier2MinPctForRupee)
    ) {
      ratchet(0.42, 0.88);
    }
  }

  // Peak exhaustion tighten: when parameters signal top exhaustion at >=7.5% peak gain or >=₹350 net peak,
  // lock trailing SL right beneath the peak so any rollover triggers immediate profit harvest.
  if (
    isPeakExhaustion &&
    netPeakPoints > 0 &&
    (peakGainPct >= 7.5 || effectivePeakNet >= (isMicroDeployedOpt ? 150 : 350))
  ) {
    const boundedPullbackPct = Math.max(1.8, Math.min(3.5, dynamicPeakPullbackPct));
    const tightBreathingRoom = 1 - boundedPullbackPct / 100;
    ratchet(0.86, tightBreathingRoom);
  }

  return candidateStopLoss;
};
