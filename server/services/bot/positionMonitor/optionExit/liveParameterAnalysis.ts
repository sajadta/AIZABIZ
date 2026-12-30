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
  volumeExhausting?: boolean;
  volumeGainPct?: number;
  oiAdverseBuildup?: boolean;
  oiChangePctSinceEntry?: number;
  ivExpanding?: boolean;
  thetaDecayHeavy?: boolean;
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
  has5mStructure?: boolean;
  is5mTrendIntact?: boolean;
  isSevereDrop?: boolean;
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
    has5mStructure = false,
    is5mTrendIntact = isOption1mTrendIntact,
    isSevereDrop = false,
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
  const entryVolume = Number(pos.entryVolume || 0);
  const hasLiveVolume =
    liveChainMetrics?.volume !== undefined && entryVolume > 0 && volume >= entryVolume;
  const entryOi = Number(pos.entryOi || 0);
  const entryOiChange = Number(pos.entryOiChange ?? 0);
  const hasLiveOiDelta =
    entryOi > 0 &&
    ((liveChainMetrics?.oi !== undefined && oi > 0) ||
      (liveChainMetrics?.oiChange !== undefined && pos.entryOiChange !== undefined));
  const oiDeltaSinceEntry =
    liveChainMetrics?.oi !== undefined && entryOi > 0
      ? oi - entryOi
      : liveChainMetrics?.oiChange !== undefined && pos.entryOiChange !== undefined
        ? oiChange - entryOiChange
        : 0;
  const peakLtp = Number(input.highestLtp || ltp);
  const pullbackFromPeakPct = peakLtp > 0 ? ((peakLtp - ltp) / peakLtp) * 100 : 0;

  const sellerWallForming = hasLiveDepth && bidAskRatio < 0.65;
  const buyerPressureStrong = !hasLiveDepth || bidAskRatio >= 1.15;
  const ivCrushing = hasLiveIv && ivChangePct <= -20;
  const ivSoftDrop = hasLiveIv && ivChangePct <= -8 && !ivCrushing;
  const ivExpanding = hasLiveIv && ivChangePct >= 4;
  // Upstox option volume is cumulative intraday volume; near-zero growth (<0.9%) over 3+ min
  // while already in meaningful profit (+6%+) signals buyer exhaustion / thinning rally momentum.
  const volumeGainRatio = hasLiveVolume ? (volume - entryVolume) / entryVolume : 1;
  const volumeExhausting =
    hasLiveVolume && tradeAgeSeconds >= 180 && pnlPercent >= 6 && volumeGainRatio < 0.009;
  // Fresh OI piling into our strike (>= +8% vs entry OI) while price stalls/pulls back off peak
  // indicates fresh option writing capping upside momentum.
  const oiAdverseBuildup =
    hasLiveOiDelta &&
    tradeAgeSeconds >= 90 &&
    oiDeltaSinceEntry >= entryOi * 0.08 &&
    (pullbackFromPeakPct >= 1.5 || !isOption1mTrendIntact);
  const thetaDecayHeavy =
    tradeAgeSeconds >= 120 &&
    pnlPercent < 3 &&
    ltp > 0 &&
    Math.abs(theta) / ltp > 0.25 &&
    absDelta < 0.48;

  const cautionCount = [
    nearOiWall,
    sellerWallForming,
    ivSoftDrop,
    ivCrushing,
    volumeExhausting,
    oiAdverseBuildup,
    isOptionClimaxReversal,
    thetaDecayHeavy,
  ].filter(Boolean).length;

  let reversalScore = 0;
  if (isUnderlyingParametersReversing) reversalScore += 2;
  if (isOption1mBreakingDown || !isOption1mTrendIntact) reversalScore += 1;
  if (isOptionClimaxReversal) reversalScore += 1;
  if (sellerWallForming) reversalScore += 2;
  if (ivCrushing) reversalScore += 1;
  if (ivSoftDrop && (pnlPercent >= 3 || cautionCount >= 2)) reversalScore += 1;
  if (volumeExhausting) reversalScore += 1;
  if (oiAdverseBuildup) reversalScore += 1;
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
    !ivSoftDrop &&
    !volumeExhausting &&
    !oiAdverseBuildup &&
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
    const isProtectedByIntact5m = has5mStructure && is5mTrendIntact && !isSevereDrop;
    const isUnconfirmedOrderBookOnly =
      sellerWallForming &&
      !ivCrushing &&
      !isUnderlyingParametersReversing &&
      !isOption1mBreakingDown &&
      isOption1mTrendIntact;
    const isTripleConfirmedBreakdown =
      sellerWallForming &&
      (ivSoftDrop || ivCrushing) &&
      isOption1mBreakingDown &&
      isUnderlyingParametersReversing;
    shouldEarlyReversalExit =
      tradeAgeSeconds >= 45 &&
      (isUnconfirmedOrderBookOnly
        ? pnlPercent <= -10.5
        : isProtectedByIntact5m
          ? pnlPercent <= -10.5 ||
            (isTripleConfirmedBreakdown && pnlPercent <= -4.5) ||
            (sellerWallForming && ivCrushing && isUnderlyingParametersReversing && pnlPercent <= -4)
          : pnlPercent <= -4 ||
            (sellerWallForming && ivCrushing && isUnderlyingParametersReversing) ||
            (reversalScore >= 5 && isOption1mBreakingDown));
    const issues: string[] = [];
    if (sellerWallForming) issues.push(`Seller wall (${bidAskRatio.toFixed(2)}x)`);
    if (ivCrushing) issues.push(`IV drop (${ivChangePct.toFixed(1)}%)`);
    else if (ivSoftDrop) issues.push(`IV cooling (${ivChangePct.toFixed(1)}%)`);
    if (volumeExhausting) issues.push('Volume fade');
    if (oiAdverseBuildup) issues.push(`Adverse OI (+${Math.round((oiDeltaSinceEntry / Math.max(1, entryOi)) * 100)}%)`);
    if (isUnderlyingParametersReversing) issues.push('Underlying flip');
    if (isOption1mBreakingDown) issues.push(has5mStructure ? '5m breakdown' : '1m breakdown');
    reasonEn = `${issues.join(' + ') || 'Live parameter reversal'} — SL tightened to protect capital/profit.`;
    reasonMl = `${issues.join(' + ') || 'ലൈവ് പരാമീറ്ററുകൾ തിരിഞ്ഞു'} — ലാഭം/മൂലധനം സംരക്ഷിക്കാൻ Auto-SL മുറുക്കി.`;
  } else if (
    nearOiWall ||
    sellerWallForming ||
    ivCrushing ||
    ivSoftDrop ||
    volumeExhausting ||
    oiAdverseBuildup ||
    isOptionClimaxReversal ||
    thetaDecayHeavy
  ) {
    regime = 'WALL_CAUTION';
    regimeMl = nearOiWall
      ? 'OI പ്രതിരോധ മതിലിനടുത്ത് (OI Wall Caution)'
      : sellerWallForming
        ? 'വില്പന സമ്മർദ്ദം ഉയരുന്നു (Seller Wall Caution)'
        : volumeExhausting || oiAdverseBuildup || ivSoftDrop
          ? 'പീക്ക് ക്ഷീണ സൂചന (Peak Exhaustion Caution)'
          : 'ജാഗ്രതാ നിരീക്ഷണം (Caution — Tight SL)';
    shouldTightenSl = true;
    // Standalone unconfirmed warning (single blip while underlying & 1m trend stay intact)
    // gets 6.5% breathing room; 2+ confirmations tighten sharply to 2.5%–3.0%.
    const isSingleUnconfirmedWarning =
      cautionCount === 1 &&
      !nearOiWall &&
      !ivCrushing &&
      !isOptionClimaxReversal &&
      !isUnderlyingParametersReversing &&
      isOption1mTrendIntact &&
      (sellerWallForming || ivSoftDrop || volumeExhausting || oiAdverseBuildup);
    slTightenFactor = nearOiWall
      ? 0.975
      : isSingleUnconfirmedWarning
        ? 0.935
        : sellerWallForming || cautionCount >= 2
          ? 0.975
          : 0.97;
    const notes: string[] = [];
    if (nearOiWall) notes.push(`Near ${isCallOption ? callWallStrike : putWallStrike} OI wall`);
    if (sellerWallForming) notes.push(`Bid/Ask ${bidAskRatio.toFixed(2)}x weak`);
    if (ivCrushing) notes.push(`IV crush ${ivChangePct.toFixed(1)}%`);
    else if (ivSoftDrop) notes.push(`IV cooling ${ivChangePct.toFixed(1)}%`);
    if (volumeExhausting) notes.push('Volume exhaustion');
    if (oiAdverseBuildup) notes.push(`Fresh OI writing +${Math.round((oiDeltaSinceEntry / Math.max(1, entryOi)) * 100)}%`);
    if (isOptionClimaxReversal) notes.push('Climax upper wick');
    if (thetaDecayHeavy) notes.push('Heavy theta decay');
    const wallNote = notes.join(' + ') || 'Exhaustion caution';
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
      volumeExhausting,
      volumeGainPct: hasLiveVolume ? Number((volumeGainRatio * 100).toFixed(1)) : undefined,
      oiAdverseBuildup,
      oiChangePctSinceEntry:
        hasLiveOiDelta && entryOi > 0
          ? Number(((oiDeltaSinceEntry / entryOi) * 100).toFixed(1))
          : undefined,
      ivExpanding,
      thetaDecayHeavy,
    },
    updatedAt: new Date().toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata' }),
  };
}
