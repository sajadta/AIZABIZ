// Continuous post-entry option & market parameter evaluator.
// Re-verifies Greeks (Delta, Gamma, Theta), IV, OI / OI Change, Bid/Ask order book depth,
// nearest OI walls, and 1m/underlying alignment on every tick to expand Target on strong rallies
// and tighten Auto-SL / exit early on confirmed parameter reversals.

export type LiveParameterRegime =
  | 'STRONG_RALLY'
  | 'STEADY_HOLD'
  | 'WALL_CAUTION'
  | 'PARAMETER_REVERSAL';

export interface LiveChainOptionMetrics {
  delta?: number;
  gamma?: number;
  theta?: number;
  iv?: number;
  oi?: number;
  oiChange?: number;
  volume?: number;
  bidAskRatio?: number;
  callWallStrike?: number;
  putWallStrike?: number;
  underlyingLtp?: number;
}

export interface LiveParameterPositionSnapshot {
  buyPrice: number;
  symbol?: string;
  entryDelta?: number;
  entryGamma?: number;
  entryTheta?: number;
  entryIv?: number;
  entryOi?: number;
  entryOiChange?: number;
  entryVolume?: number;
  entryBidAskRatio?: number;
  entryCallWallStrike?: number;
  entryPutWallStrike?: number;
}

export interface LiveParameterAuditMetrics {
  delta: number;
  gamma: number;
  theta: number;
  iv: number;
  ivChangePct: number;
  oi: number;
  oiChange: number;
  volume: number;
  bidAskRatio: number;
  callWallStrike: number;
  putWallStrike: number;
  underlyingLtp: number;
  nearOiWall: boolean;
}

export interface LiveParameterAuditResult {
  regime: LiveParameterRegime;
  regimeMl: string;
  shouldExpandTarget: boolean;
  targetExpansionMult: number;
  shouldTightenSl: boolean;
  slTightenFactor: number;
  shouldEarlyReversalExit: boolean;
  reasonEn: string;
  reasonMl: string;
  metrics: LiveParameterAuditMetrics;
  updatedAt: string;
}

export interface LiveParameterEvaluationInput {
  pos: LiveParameterPositionSnapshot;
  ltp: number;
  highestLtp: number;
  pnlPercent: number;
  tradeAgeSeconds: number;
  isCallOption: boolean;
  isUnderlyingParametersReversing: boolean;
  isOption1mTrendIntact: boolean;
  isOptionClimaxReversal: boolean;
  isOption1mBreakingDown: boolean;
  liveChainMetrics?: LiveChainOptionMetrics;
}

export function evaluateLivePositionParameters(
  input: LiveParameterEvaluationInput,
): LiveParameterAuditResult {
  const {
    pos,
    ltp,
    pnlPercent,
    tradeAgeSeconds,
    isCallOption,
    isUnderlyingParametersReversing,
    isOption1mTrendIntact,
    isOptionClimaxReversal,
    isOption1mBreakingDown,
    liveChainMetrics,
  } = input;

  const delta = Number(liveChainMetrics?.delta ?? pos.entryDelta ?? (isCallOption ? 0.48 : -0.48));
  const absDelta = Math.abs(delta);
  const gamma = Number(liveChainMetrics?.gamma ?? pos.entryGamma ?? 0.0012);
  const theta = Number(liveChainMetrics?.theta ?? pos.entryTheta ?? -8);
  const entryIv = Number(pos.entryIv ?? liveChainMetrics?.iv ?? 15);
  const iv = Number(liveChainMetrics?.iv ?? entryIv);
  const ivChangePct = entryIv > 0 ? Number((((iv - entryIv) / entryIv) * 100).toFixed(1)) : 0;
  const oi = Number(liveChainMetrics?.oi ?? pos.entryOi ?? 0);
  const oiChange = Number(liveChainMetrics?.oiChange ?? pos.entryOiChange ?? 0);
  const volume = Number(liveChainMetrics?.volume ?? pos.entryVolume ?? 0);
  const bidAskRatio = Number(liveChainMetrics?.bidAskRatio ?? pos.entryBidAskRatio ?? 1.0);
  const callWallStrike = Number(liveChainMetrics?.callWallStrike ?? pos.entryCallWallStrike ?? 0);
  const putWallStrike = Number(liveChainMetrics?.putWallStrike ?? pos.entryPutWallStrike ?? 0);
  const underlyingLtp = Number(liveChainMetrics?.underlyingLtp ?? 0);

  let nearOiWall = false;
  if (underlyingLtp > 0) {
    if (isCallOption && callWallStrike > 0) {
      const distRatio = Math.abs(callWallStrike - underlyingLtp) / underlyingLtp;
      nearOiWall = distRatio <= 0.0022 && callWallStrike >= underlyingLtp * 0.999;
    } else if (!isCallOption && putWallStrike > 0) {
      const distRatio = Math.abs(underlyingLtp - putWallStrike) / underlyingLtp;
      nearOiWall = distRatio <= 0.0022 && putWallStrike <= underlyingLtp * 1.001;
    }
  }

  const hasLiveDepth = liveChainMetrics?.bidAskRatio !== undefined;
  const hasLiveIv = liveChainMetrics?.iv !== undefined && entryIv > 0;
  const sellerWallForming = hasLiveDepth && bidAskRatio < 0.65;
  const buyerPressureStrong = !hasLiveDepth || bidAskRatio >= 1.15;
  const ivCrushing = hasLiveIv && ivChangePct <= -20;
  const ivExpanding = hasLiveIv && ivChangePct >= 4;
  const thetaDecayHeavy = ltp > 0 && Math.abs(theta) / ltp > 0.25 && absDelta < 0.48;

  let reversalScore = 0;
  if (isUnderlyingParametersReversing) reversalScore += 2;
  if (isOption1mBreakingDown || !isOption1mTrendIntact) reversalScore += 1;
  if (isOptionClimaxReversal) reversalScore += 1;
  if (sellerWallForming) reversalScore += 2;
  if (ivCrushing) reversalScore += 1;
  if (nearOiWall && !buyerPressureStrong) reversalScore += 1;
  if (thetaDecayHeavy && pnlPercent < 4) reversalScore += 1;

  const isStrongRally =
    !isUnderlyingParametersReversing &&
    isOption1mTrendIntact &&
    !isOptionClimaxReversal &&
    !isOption1mBreakingDown &&
    buyerPressureStrong &&
    !sellerWallForming &&
    !ivCrushing &&
    (pnlPercent >= 4 ||
      (ltp > pos.buyPrice && (absDelta >= 0.5 || gamma >= 0.0015 || ivExpanding)));

  let regime: LiveParameterRegime = 'STEADY_HOLD';
  let regimeMl = 'സ്ഥിരമായ ട്രെൻഡ് (Steady Hold)';
  let shouldExpandTarget = false;
  let targetExpansionMult = 1.0;
  let shouldTightenSl = false;
  let slTightenFactor = 1.0;
  let shouldEarlyReversalExit = false;
  let reasonEn = `Delta ${absDelta.toFixed(2)} | IV ${iv.toFixed(1)}% | Bid/Ask ${bidAskRatio.toFixed(2)}x aligned.`;
  let reasonMl = `Δ ${absDelta.toFixed(2)} | IV ${iv.toFixed(1)}% | Bid/Ask ${bidAskRatio.toFixed(2)}x അനുകൂലമാണ്.`;

  if (
    reversalScore >= 4 ||
    (isUnderlyingParametersReversing && isOption1mBreakingDown && (sellerWallForming || ivCrushing))
  ) {
    regime = 'PARAMETER_REVERSAL';
    regimeMl = 'പരാമീറ്റർ റിവേഴ്സൽ — SL മുറുക്കി (Auto-SL Tighten)';
    shouldTightenSl = true;
    slTightenFactor = pnlPercent > 3 ? 0.985 : 0.97;
    shouldEarlyReversalExit =
      tradeAgeSeconds >= 45 &&
      (pnlPercent <= -4 ||
        (sellerWallForming && ivCrushing && isUnderlyingParametersReversing) ||
        (reversalScore >= 5 && isOption1mBreakingDown));
    const issues: string[] = [];
    if (sellerWallForming) issues.push(`Seller wall (${bidAskRatio.toFixed(2)}x)`);
    if (ivCrushing) issues.push(`IV drop (${ivChangePct.toFixed(1)}%)`);
    if (isUnderlyingParametersReversing) issues.push('Underlying flip');
    if (isOption1mBreakingDown) issues.push('1m breakdown');
    reasonEn = `${issues.join(' + ') || 'Live parameter reversal'} — SL tightened to protect capital/profit.`;
    reasonMl = `${issues.join(' + ') || 'ലൈവ് പരാമീറ്ററുകൾ തിരിഞ്ഞു'} — ലാഭം/മൂലധനം സംരക്ഷിക്കാൻ Auto-SL മുറുക്കി.`;
  } else if (nearOiWall || sellerWallForming || ivCrushing || isOptionClimaxReversal || thetaDecayHeavy) {
    regime = 'WALL_CAUTION';
    regimeMl = nearOiWall
      ? 'OI പ്രതിരോധ മതിലിനടുത്ത് (OI Wall Caution)'
      : sellerWallForming
        ? 'വില്പന സമ്മർദ്ദം ഉയരുന്നു (Seller Wall Caution)'
        : 'ജാഗ്രതാ നിരീക്ഷണം (Caution — Tight SL)';
    shouldTightenSl = true;
    // Standalone top-of-book seller-wall blips (while underlying & 1m trend stay intact)
    // get 4.0% breathing room instead of choking a winning runner at 2.5%.
    const isUnconfirmedSellerWallOnly =
      sellerWallForming &&
      !nearOiWall &&
      !ivCrushing &&
      !isOptionClimaxReversal &&
      !isUnderlyingParametersReversing &&
      isOption1mTrendIntact;
    slTightenFactor = nearOiWall
      ? 0.975
      : isUnconfirmedSellerWallOnly
        ? 0.96
        : sellerWallForming
          ? 0.975
          : 0.97;
    const wallNote = nearOiWall
      ? `Near ${isCallOption ? callWallStrike : putWallStrike} OI wall`
      : sellerWallForming
        ? `Bid/Ask ${bidAskRatio.toFixed(2)}x weak`
        : ivCrushing
          ? `IV crush ${ivChangePct.toFixed(1)}%`
          : isOptionClimaxReversal
            ? 'Climax upper wick'
            : 'Heavy theta decay';
    reasonEn = `${wallNote} — Auto-SL tightened (${(slTightenFactor * 100).toFixed(1)}% lock).`;
    reasonMl = `${wallNote} — Auto-SL ${(slTightenFactor * 100).toFixed(1)}% ആയി മുകളിലേക്ക് ലോക്ക് ചെയ്തു.`;
  } else if (isStrongRally) {
    regime = 'STRONG_RALLY';
    regimeMl = 'ശക്തമായ റാലി — ടാർഗെറ്റ് വികസിപ്പിച്ചു (Target Expanded)';
    shouldExpandTarget = true;
    targetExpansionMult = absDelta >= 0.55 || bidAskRatio >= 1.35 || ivExpanding ? 1.12 : 1.08;
    reasonEn = `Strong rally momentum (Δ ${absDelta.toFixed(2)}, Bid/Ask ${bidAskRatio.toFixed(2)}x, IV ${ivChangePct >= 0 ? '+' : ''}${ivChangePct}%) — Target expanded +${Math.round((targetExpansionMult - 1) * 100)}%.`;
    reasonMl = `ശക്തമായ റാലി (Δ ${absDelta.toFixed(2)}, Bid/Ask ${bidAskRatio.toFixed(2)}x) — പരമാവധി ലാഭത്തിനായി Target +${Math.round((targetExpansionMult - 1) * 100)}% വികസിപ്പിച്ചു.`;
  }

  return {
    regime,
    regimeMl,
    shouldExpandTarget,
    targetExpansionMult,
    shouldTightenSl,
    slTightenFactor,
    shouldEarlyReversalExit,
    reasonEn,
    reasonMl,
    metrics: {
      delta: Number(absDelta.toFixed(2)),
      gamma: Number(gamma.toFixed(4)),
      theta: Number(theta.toFixed(2)),
      iv: Number(iv.toFixed(1)),
      ivChangePct,
      oi,
      oiChange,
      volume,
      bidAskRatio: Number(bidAskRatio.toFixed(2)),
      callWallStrike,
      putWallStrike,
      underlyingLtp,
      nearOiWall,
    },
    updatedAt: new Date().toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata' }),
  };
}
