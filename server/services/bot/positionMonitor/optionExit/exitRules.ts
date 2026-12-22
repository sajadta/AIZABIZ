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
  isInitialWiggleProtected: boolean;
  tradeAgeSeconds: number;
  openedMs: number;
  isShortPosition: boolean;
  isMicroDeployedOpt: boolean;
  isSmallCapitalSafeZone: boolean;
  isOptionClimaxReversal: boolean;
  isOption1mBreakingDown: boolean;
  isOption1mTrendIntact?: boolean;
  isPeakInflectionAlert?: boolean;
  isUnderlyingAtExtremeExhaustion?: boolean;
  isUnderlyingParametersReversing: boolean;
  underlyingReversalDetails: string;
  isEodSquareOff: boolean;
  shouldEarlyReversalExit?: boolean;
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
    isInitialWiggleProtected,
    tradeAgeSeconds,
    openedMs,
    isShortPosition,
    isMicroDeployedOpt,
    isOptionClimaxReversal,
    isOption1mBreakingDown,
    isOption1mTrendIntact = true,
    isPeakInflectionAlert = false,
    isUnderlyingAtExtremeExhaustion = false,
    isUnderlyingParametersReversing,
    underlyingReversalDetails,
    shouldEarlyReversalExit = false,
    liveParameterReason = '',
  } = p;

  let shouldSell = false;
  let sellReason = '';
  const effectivePeakNet = Math.max(posNetPnL, Number(peakNetProfit || 0));

  // 1. Hard rupee risk cap (brokerage-aware net cap), stagnation time-stop cut & early reversal cut
  const netRiskCapExceeded =
    roundTripTax > 0 &&
    posNetPnL <= -maxAllowedRupeeLoss &&
    posPnL <= -Math.max(200, roundTripTax * 2.5) &&
    tradeAgeSeconds >= 25 &&
    !isInitialWiggleProtected;
  const stagnationLossCutTriggered =
    tradeAgeSeconds >= 180 &&
    peakGainPct < 1.5 &&
    posPnL < 0 &&
    posNetPnL <= -180 &&
    (isOption1mBreakingDown || !isOption1mTrendIntact || isUnderlyingParametersReversing);
  if (
    shouldEarlyReversalExit &&
    tradeAgeSeconds >= 45 &&
    (posPnL < 0 || ltp <= pos.buyPrice * 1.03)
  ) {
    shouldSell = true;
    sellReason = `[LIVE PARAMETER REVERSAL EXIT] ${liveParameterReason || underlyingReversalDetails} at ₹${ltp.toFixed(2)} (${pnlPercent.toFixed(2)}%). Exited early to protect capital!`;
  } else if (
    ltp <= pos.buyPrice * 0.92 &&
    isUnderlyingParametersReversing &&
    (isOption1mBreakingDown || !isOption1mTrendIntact) &&
    tradeAgeSeconds >= 45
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
    posPnL <= -maxAllowedRupeeLoss * 1.25
  ) {
    shouldSell = true;
    const execPx = netRiskCapExceeded && !isStaticSlBreachedNow ? ltp : Math.max(ltp, staticStopLossPrice);
    const profitDiff = ((execPx - pos.buyPrice) / pos.buyPrice) * 100;
    sellReason = netRiskCapExceeded && !isStaticSlBreachedNow
      ? `[STRICT NET RISK CAP STOP-LOSS] Net loss cap (-₹${maxAllowedRupeeLoss} incl. ₹${roundTripTax.toFixed(0)} brokerage) hit at ₹${execPx.toFixed(2)} (${profitDiff.toFixed(2)}%). Auto squared-off to protect account capital!`
      : `[STRICT RISK CAP STOP-LOSS] Max risk threshold (-₹${maxAllowedRupeeLoss}) confirmed at ₹${execPx.toFixed(2)} (${profitDiff.toFixed(2)}%). Auto squared-off to protect account capital!`;
  }

  // 2. Ratcheted trailing stop
  if (!shouldSell && botConfig.trailingStopLoss && ltp <= dynamicStopLossPrice) {
    shouldSell = true;
    const execPx =
      dynamicStopLossPrice >= minZeroLossPrice
        ? Math.max(ltp, dynamicStopLossPrice)
        : Math.max(ltp, staticStopLossPrice);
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
  const minHarvestNetProfit = isMicroDeployedOpt ? 90 : 250;
  const climaxPullbackPct = Math.max(4.0, Number((dynamicPeakPullbackPct * 1.45).toFixed(2)));
  const inflectionPullbackPct = Math.max(4.8, Number((dynamicPeakPullbackPct * 1.65).toFixed(2)));
  const deepPeakPullbackPct = Math.max(7.5, Number((dynamicPeakPullbackPct * 2.6).toFixed(2)));
  if (
    !shouldSell &&
    (peakGainPct >= 15.0 || effectivePeakNet >= (isMicroDeployedOpt ? 260 : 850)) &&
    posNetPnL >= minHarvestNetProfit &&
    ((isOptionClimaxReversal && dropFromPeakPct >= climaxPullbackPct) ||
      (isPeakInflectionAlert && dropFromPeakPct >= inflectionPullbackPct) ||
      ((peakGainPct >= 24.0 || effectivePeakNet >= 1500) && dropFromPeakPct >= deepPeakPullbackPct) ||
      (isUnderlyingParametersReversing && dropFromPeakPct >= inflectionPullbackPct))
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

  // 4. Static stop when trailing is disabled
  if (!shouldSell && ltp <= staticStopLossPrice) {
    shouldSell = true;
    sellReason = `Strict Stop Loss hit (${pnlPercent.toFixed(2)}%) for ${pos.symbol}. Squaring off to prevent further loss.`;
  }

  // 5. Pre-emptive profit lock on underlying reversal
  if (
    !shouldSell &&
    (peakGainPct >= 12.0 || effectivePeakNet >= (isMicroDeployedOpt ? 200 : 650)) &&
    posNetPnL > 0 &&
    dropFromPeakPct >= 4.2 &&
    isUnderlyingParametersReversing
  ) {
    shouldSell = true;
    sellReason = `[SUBSTANTIAL PROFIT REVERSAL LOCK] ${underlyingReversalDetails}. Secured +₹${posNetPnL.toFixed(2)} net profit before reversal!`;
  }

  // 6. Post-entry theta stagnation shield (expiry-aware, only on the contract's actual 0-DTE date)
  const todayIst = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const posExpiryIst = String(pos?.expiryDate || pos?.expiry || '').slice(0, 10);
  const isActualExpiryDay = Boolean(posExpiryIst && posExpiryIst === todayIst);
  const nowIstMinutes = (new Date().getUTCHours() * 60 + new Date().getUTCMinutes() + 330) % 1440;
  const isExpiryAfternoon = isActualExpiryDay && nowIstMinutes >= 13 * 60 + 30;
  const maxStagnationHoldMs = isExpiryAfternoon ? 8 * 60 * 1000 : 18 * 60 * 1000;
  const stagnationMinNet = isMicroDeployedOpt ? 70 : 250;
  if (
    !shouldSell &&
    openedMs > 0 &&
    Date.now() - openedMs >= maxStagnationHoldMs &&
    peakGainPct < 4.0 &&
    posNetPnL >= stagnationMinNet
  ) {
    shouldSell = true;
    sellReason = isExpiryAfternoon
      ? `[0-DTE EXPIRY THETA SHIELD] Position held >8m in afternoon stagnation. Secured +₹${posNetPnL.toFixed(2)} before rapid theta collapse!`
      : `[THETA STAGNATION SHIELD] Position held >18m in low-volatility consolidation. Locked +₹${posNetPnL.toFixed(2)} net profit above brokerage before Theta decay!`;
  }

  // 7. Forecasted maximum runway harvest
  const targetReachMinNetPnL = isMicroDeployedOpt ? 80 : 180;
  const isTargetReached = isShortPosition
    ? ltp <= forecastedMaxPrice && posPnL >= (isMicroDeployedOpt ? 160 : 500)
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
