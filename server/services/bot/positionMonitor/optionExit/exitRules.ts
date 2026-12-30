// Ordered exit rules for a live option position: hard risk cap, trailing ladder,
// peak harvester, static stop, reversal lock, theta stagnation and runway harvest.
import { botConfig } from '../../../../state';

export interface OptionExitRulesParams {
  pos: any;
  ltp: number;
  qty: number;
  pnlPercent: number;
  peakLtp: number;
  peakGainPct: number;
  peakNetProfit?: number;
  dropFromPeakPct: number;
  dynamicPeakPullbackPct?: number;
  posPnL: number;
  posNetPnL: number;
  roundTripTax: number;
  staticStopLossPrice: number;
  dynamicStopLossPrice: number;
  minZeroLossPrice: number;
  maxAllowedRupeeLoss: number;
  forecastedMaxPrice: number;
  isStaticSlConfirmed: boolean;
  isStaticSlBreachedNow: boolean;
  isNetRiskCapConfirmed?: boolean;
  isTrailingSlConfirmed?: boolean;
  isInitialWiggleProtected: boolean;
  tradeAgeSeconds: number;
  openedMs: number;
  isShortPosition: boolean;
  isMicroDeployedOpt: boolean;
  isSmallCapitalSafeZone: boolean;
  isOptionClimaxReversal: boolean;
  isOption1mBreakingDown: boolean;
  isOption1mTrendIntact?: boolean;
  has5mStructure?: boolean;
  is5mTrendIntact?: boolean;
  isSevereDrop?: boolean;
  isUnderlying5mStillAligned?: boolean;
  isPeakInflectionAlert?: boolean;
  isUnderlyingAtExtremeExhaustion?: boolean;
  isUnderlyingParametersReversing: boolean;
  underlyingReversalDetails: string;
  isEodSquareOff: boolean;
  shouldEarlyReversalExit?: boolean;
  isEarlyReversalConfirmed?: boolean;
  liveParameterReason?: string;
}

export interface OptionExitRulesResult {
  shouldSell: boolean;
  sellReason: string;
}

export function evaluateOptionExitRules(p: OptionExitRulesParams): OptionExitRulesResult {
  const {
    pos,
    ltp,
    qty,
    pnlPercent,
    peakLtp,
    peakGainPct,
    peakNetProfit = 0,
    dropFromPeakPct,
    dynamicPeakPullbackPct = 2.5,
    posPnL,
    posNetPnL,
    roundTripTax,
    staticStopLossPrice,
    dynamicStopLossPrice,
    minZeroLossPrice,
    maxAllowedRupeeLoss,
    forecastedMaxPrice,
    isStaticSlConfirmed,
    isStaticSlBreachedNow,
    isNetRiskCapConfirmed = true,
    isTrailingSlConfirmed = true,
    isInitialWiggleProtected,
    tradeAgeSeconds,
    openedMs,
    isShortPosition,
    isMicroDeployedOpt,
    isOptionClimaxReversal,
    isOption1mBreakingDown,
    isOption1mTrendIntact = true,
    has5mStructure = false,
    is5mTrendIntact = isOption1mTrendIntact,
    isSevereDrop = false,
    isUnderlying5mStillAligned = false,
    isPeakInflectionAlert = false,
    isUnderlyingAtExtremeExhaustion = false,
    isUnderlyingParametersReversing,
    underlyingReversalDetails,
    shouldEarlyReversalExit = false,
    isEarlyReversalConfirmed = true,
    liveParameterReason = '',
  } = p;

  let shouldSell = false;
  let sellReason = '';
  const effectivePeakNet = Math.max(posNetPnL, Number(peakNetProfit || 0));

  // 1. Hard rupee risk cap (brokerage-aware net cap with 3.5s anti-wick confirmation), stagnation time-stop cut & early reversal cut
  const dynamicRiskUnit = Math.max(roundTripTax * 2.5, maxAllowedRupeeLoss);
  const netRiskCapBreachedNow =
    roundTripTax > 0 &&
    posNetPnL <= -maxAllowedRupeeLoss &&
    posPnL <= -Math.max(1, roundTripTax * 2.5) &&
    tradeAgeSeconds >= 25 &&
    !isInitialWiggleProtected;
  const netRiskCapExceeded =
    netRiskCapBreachedNow &&
    (isNetRiskCapConfirmed || posNetPnL <= -maxAllowedRupeeLoss * 1.15);
  const isIntact5mHold = has5mStructure && is5mTrendIntact && !isSevereDrop;
  const stagnationLossCutTriggered =
    tradeAgeSeconds >= 420 &&
    peakGainPct < 1.5 &&
    posPnL < 0 &&
    posNetPnL <= -Math.round(dynamicRiskUnit * 0.45) &&
    isUnderlyingParametersReversing &&
    !isUnderlying5mStillAligned &&
    (isOption1mBreakingDown || !isOption1mTrendIntact);
  const allowEarlyReversalExit =
    shouldEarlyReversalExit &&
    isEarlyReversalConfirmed &&
    (!isIntact5mHold || pnlPercent <= -10.5);
  if (
    allowEarlyReversalExit &&
    tradeAgeSeconds >= 90 &&
    (posPnL < 0 || ltp <= pos.buyPrice * 1.03)
  ) {
    shouldSell = true;
    sellReason = `[LIVE PARAMETER REVERSAL EXIT] ${liveParameterReason || underlyingReversalDetails} at ₹${ltp.toFixed(2)} (${pnlPercent.toFixed(2)}%). Exited early to protect capital!`;
  } else if (
    ltp <= pos.buyPrice * 0.88 &&
    isUnderlyingParametersReversing &&
    (isOption1mBreakingDown || !isOption1mTrendIntact) &&
    tradeAgeSeconds >= 120
  ) {
    shouldSell = true;
    sellReason = `[SMART EARLY REVERSAL CUT] ${underlyingReversalDetails} + Option Trend Breakdown at ₹${ltp.toFixed(2)} (${pnlPercent.toFixed(2)}%). Exited small to save capital!`;
  } else if (stagnationLossCutTriggered) {
    shouldSell = true;
    const netSign = posNetPnL >= 0 ? '+' : '-';
    sellReason = `[STAGNATION TIME-STOP CUT] Held ${Math.round(tradeAgeSeconds)}s with peak only +${peakGainPct.toFixed(1)}% and momentum weak at ₹${ltp.toFixed(2)} (${pnlPercent.toFixed(2)}%). Cut early at Net ${netSign}₹${Math.abs(posNetPnL).toFixed(2)} to prevent full stop-loss!`;
  } else if (
    isStaticSlConfirmed ||
    netRiskCapExceeded ||
    (posPnL <= -maxAllowedRupeeLoss && !isInitialWiggleProtected && isStaticSlBreachedNow) ||
    (tradeAgeSeconds >= 10 && posPnL <= -maxAllowedRupeeLoss * 1.25)
  ) {
    shouldSell = true;
    const execPx = netRiskCapExceeded && !isStaticSlBreachedNow ? ltp : Math.max(ltp, staticStopLossPrice);
    const profitDiff = ((execPx - pos.buyPrice) / pos.buyPrice) * 100;
    sellReason = netRiskCapExceeded && !isStaticSlBreachedNow
      ? `[STRICT NET RISK CAP STOP-LOSS] Net loss cap (-₹${maxAllowedRupeeLoss} incl. ₹${roundTripTax.toFixed(0)} brokerage) hit at ₹${execPx.toFixed(2)} (${profitDiff.toFixed(2)}%). Auto squared-off to protect account capital!`
      : `[STRICT RISK CAP STOP-LOSS] Max risk threshold (-₹${maxAllowedRupeeLoss}) confirmed at ₹${execPx.toFixed(2)} (${profitDiff.toFixed(2)}%). Auto squared-off to protect account capital!`;
  }

  // 2. Ratcheted trailing stop (never bypass the 3.5s static-SL wick confirmation before the stop has actually ratcheted upward)
  const hasActiveTrailingRatchet = dynamicStopLossPrice > staticStopLossPrice + 0.01;
  if (
    !shouldSell &&
    botConfig.trailingStopLoss &&
    ltp <= dynamicStopLossPrice &&
    (hasActiveTrailingRatchet ? isTrailingSlConfirmed : isStaticSlConfirmed)
  ) {
    shouldSell = true;
    const execPx =
      dynamicStopLossPrice >= minZeroLossPrice
        ? Math.max(ltp, dynamicStopLossPrice)
        : Math.max(ltp, hasActiveTrailingRatchet ? dynamicStopLossPrice : staticStopLossPrice);
    const profitDiff = ((execPx - pos.buyPrice) / pos.buyPrice) * 100;
    const netLocked = (execPx - pos.buyPrice) * qty - roundTripTax;
    sellReason =
      netLocked >= 5
        ? `[MAXIMUM PROFIT RATCHET LOCKED] Price reached peak of ₹${peakLtp.toFixed(2)} (+${peakGainPct.toFixed(1)}%) and hit trailing Stop-Loss at ₹${execPx.toFixed(2)}. Secured +₹${netLocked.toFixed(2)} NET PROFIT (+${profitDiff.toFixed(1)}%) after full brokerage!`
        : netLocked >= 0
          ? `[BREAKEVEN PROFIT LOCK] Price reached peak of ₹${peakLtp.toFixed(2)} (+${peakGainPct.toFixed(1)}%) and returned to brokerage-protected Stop-Loss ₹${execPx.toFixed(2)}. Secured +₹${netLocked.toFixed(2)} net profit after brokerage!`
          : `[SMART STOP HIT] Price dropped below Auto-SL ₹${dynamicStopLossPrice.toFixed(2)} (${profitDiff.toFixed(2)}%). Exited early to minimize loss.`;
  }

  // 3. Top-climax peak harvester (captures top reversals & ATR pullbacks after meaningful runner profit)
  // Scale all harvest triggers purely by R-multiple & brokerage (zero fixed rupee thresholds).
  const minHarvestNetProfit = Math.round(Math.max(roundTripTax * 1.5, dynamicRiskUnit * 0.45));
  const harvesterNetTrigger = Math.round(dynamicRiskUnit * (isMicroDeployedOpt ? 1.1 : 1.4));
  const deepHarvesterNetTrigger = Math.round(dynamicRiskUnit * (isMicroDeployedOpt ? 1.8 : 2.0));
  const climaxPullbackPct = Math.max(4.0, Number((dynamicPeakPullbackPct * 1.45).toFixed(2)));
  const inflectionPullbackPct = Math.max(4.8, Number((dynamicPeakPullbackPct * 1.65).toFixed(2)));
  const deepPeakPullbackPct = Math.max(7.5, Number((dynamicPeakPullbackPct * 2.6).toFixed(2)));
  const isMomentumWeakeningAtPeak =
    !isOption1mTrendIntact || isOption1mBreakingDown || isUnderlyingParametersReversing || isOptionClimaxReversal;
  const underlyingHarvesterPullbackPct =
    isIntact5mHold && isUnderlying5mStillAligned
      ? deepPeakPullbackPct
      : isIntact5mHold
        ? Math.max(6.5, Number((inflectionPullbackPct + 1.5).toFixed(2)))
        : inflectionPullbackPct;
  if (
    !shouldSell &&
    (peakGainPct >= 16.0 || effectivePeakNet >= harvesterNetTrigger) &&
    posNetPnL >= minHarvestNetProfit &&
    ((isOptionClimaxReversal && dropFromPeakPct >= climaxPullbackPct) ||
      (isPeakInflectionAlert && dropFromPeakPct >= inflectionPullbackPct) ||
      ((peakGainPct >= 28.0 || effectivePeakNet >= deepHarvesterNetTrigger) &&
        dropFromPeakPct >= deepPeakPullbackPct &&
        isMomentumWeakeningAtPeak) ||
      (isUnderlyingParametersReversing && dropFromPeakPct >= underlyingHarvesterPullbackPct))
  ) {
    shouldSell = true;
    const topReason = isOptionClimaxReversal
      ? `Top Climax Wick rejection (>=35% shadow) at peak ₹${peakLtp.toFixed(2)}`
      : isUnderlyingParametersReversing
        ? `Underlying parameters reversed against position`
        : isPeakInflectionAlert
          ? `Peak exhaustion & momentum rollover after ₹${peakLtp.toFixed(2)}`
          : `Peak pullback ${dropFromPeakPct.toFixed(1)}% from high`;
    sellReason = `[MAXIMUM PROFIT PEAK HARVESTER] Reached peak of ₹${peakLtp.toFixed(2)} (+${peakGainPct.toFixed(1)}%). ${topReason}. Captured peak profit (+₹${posNetPnL.toFixed(2)})!`;
  }

  // 4. Static stop when trailing is disabled (still respects 3.5s anti-wick confirmation)
  if (!shouldSell && ltp <= staticStopLossPrice && isStaticSlConfirmed) {
    shouldSell = true;
    sellReason = `Strict Stop Loss hit (${pnlPercent.toFixed(2)}%) for ${pos.symbol}. Squaring off to prevent further loss.`;
  }

  // 5. Pre-emptive profit lock on underlying reversal (100% dynamic R-multiple)
  const reversalLockNetTrigger = Math.round(dynamicRiskUnit * (isMicroDeployedOpt ? 0.9 : 1.1));
  const reversalLockMinDropPct = isIntact5mHold ? (isUnderlying5mStillAligned ? 8.5 : 6.5) : 4.2;
  if (
    !shouldSell &&
    (peakGainPct >= 12.0 || effectivePeakNet >= reversalLockNetTrigger) &&
    posNetPnL > 0 &&
    dropFromPeakPct >= reversalLockMinDropPct &&
    isUnderlyingParametersReversing
  ) {
    shouldSell = true;
    sellReason = `[SUBSTANTIAL PROFIT REVERSAL LOCK] ${underlyingReversalDetails}${has5mStructure ? ` (${is5mTrendIntact ? `severe ${dropFromPeakPct.toFixed(1)}% drop` : '5m trend broken'})` : ''}. Secured +₹${posNetPnL.toFixed(2)} net profit before reversal!`;
  }

  // 6. Post-entry theta stagnation shield (expiry-aware; on non-0DTE days only exit if trend weakens)
  const todayIst = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const posExpiryIst = String(pos?.expiryDate || pos?.expiry || '').slice(0, 10);
  const isActualExpiryDay = Boolean(posExpiryIst && posExpiryIst === todayIst);
  const nowIstMinutes = (new Date().getUTCHours() * 60 + new Date().getUTCMinutes() + 330) % 1440;
  const isExpiryAfternoon = isActualExpiryDay && nowIstMinutes >= 13 * 60 + 30;
  const maxStagnationHoldMs = isExpiryAfternoon ? 8 * 60 * 1000 : 18 * 60 * 1000;
  const stagnationMinNet = Math.round(Math.max(roundTripTax * 1.2, dynamicRiskUnit * 0.2));
  const isStagnationExitAllowed =
    isExpiryAfternoon || isUnderlyingParametersReversing || !isOption1mTrendIntact;
  if (
    !shouldSell &&
    openedMs > 0 &&
    Date.now() - openedMs >= maxStagnationHoldMs &&
    peakGainPct < 4.0 &&
    posNetPnL >= stagnationMinNet &&
    isStagnationExitAllowed
  ) {
    shouldSell = true;
    sellReason = isExpiryAfternoon
      ? `[0-DTE EXPIRY THETA SHIELD] Position held >8m in afternoon stagnation. Secured +₹${posNetPnL.toFixed(2)} before rapid theta collapse!`
      : `[THETA STAGNATION SHIELD] Position held >18m in low-volatility consolidation. Locked +₹${posNetPnL.toFixed(2)} net profit above brokerage before Theta decay!`;
  }

  // 7. Forecasted maximum runway harvest
  const targetReachMinNetPnL = Math.round(Math.max(roundTripTax * 1.0, dynamicRiskUnit * 0.15));
  const isTargetReached = isShortPosition
    ? ltp <= forecastedMaxPrice && posPnL >= Math.max(roundTripTax * 2.0, dynamicRiskUnit * 0.35)
    : ltp >= forecastedMaxPrice && peakGainPct >= 18.0 && posNetPnL >= targetReachMinNetPnL;
  if (
    !shouldSell &&
    isTargetReached &&
    (dropFromPeakPct >= 3.5 ||
      isUnderlyingParametersReversing ||
      isOptionClimaxReversal ||
      isUnderlyingAtExtremeExhaustion)
  ) {
    shouldSell = true;
    sellReason = `[MAXIMUM RUNNER HARVEST] Target Runway (₹${forecastedMaxPrice.toFixed(1)}) achieved (+${peakGainPct.toFixed(1)}% peak). Secured massive profit at ₹${ltp.toFixed(2)} (+${pnlPercent.toFixed(1)}%) for ${pos.symbol}!`;
  }

  return { shouldSell, sellReason };
}
