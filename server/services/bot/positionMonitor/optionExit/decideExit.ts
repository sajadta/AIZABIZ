// Exit-decision engine for a single option position: dynamic peak-locked stops,
// trailing ladders, theta stagnation and maximum-runway harvest rules.
import { botConfig, botLogs, livePositionStateTracker } from '../../../../state';
import { detectUnderlyingReversal, isCallOptionSymbol } from '../underlyingReversal';
import { evaluateOptionTrend, findPriorOptionResistanceHigh } from '../optionTrend';
import { computeTrailingStopLadder } from '../trailingLadder';
import { resolveOptionPositionAccounting } from './positionAccounting';
import { buildLiveTrajectoryRadar } from './liveTrajectoryRadar';
import { evaluateOptionExitRules } from './exitRules';
import { resolveForecastedMaxPrice } from './forecastTarget';
import { resolveDynamicTargetPrice } from './dynamicTarget';
import { confirmStaticStopLossBreach } from './slBreach';
import { evaluateLivePositionParameters } from './liveParameterAnalysis';
import { computeAdaptiveProfitLock } from './adaptiveProfitLock';
import type { OptionExitDecision, OptionExitDecisionParams } from './exitDecisionTypes';
import { formatIstTimeString } from '../../../../lib/history/timeUtils';

export type { OptionExitDecision, OptionExitDecisionParams } from './exitDecisionTypes';

export async function decideOptionExit(
  params: OptionExitDecisionParams,
): Promise<OptionExitDecision> {
  const {
    pos,
    isEodSquareOff,
    isBtstHoldRecommended,
    latestUnderlyingSig,
    openedMs,
    optCandlesActive,
    liveChainMetrics,
  } = params;
  let isOption1mTrendIntact = true;
  let isOptionClimaxReversal = false;
  let isOption1mBreakingDown = false;

  const ltp = Number(pos.currentLTP || pos.buyPrice);
  pos.highestLTP = Math.max(pos.highestLTP || pos.buyPrice, ltp);

  const { forecastedMaxPrice, isShortPosition } = resolveForecastedMaxPrice(
    pos,
    botConfig.targetProfitPercent,
  );

  const optionTrend = evaluateOptionTrend({
    candles: optCandlesActive,
    ltp,
    buyPrice: pos.buyPrice,
    forecastedMaxPrice,
  });
  const avgOptionAtr = optionTrend.avgOptionAtr;
  isOption1mTrendIntact = optionTrend.isTrendIntact;
  isOption1mBreakingDown = optionTrend.isBreakingDown;
  isOptionClimaxReversal = optionTrend.isClimaxReversal;

  const pnlPercent = pos.buyPrice > 0 ? ((ltp - pos.buyPrice) / pos.buyPrice) * 100 : 0;
  let shouldSell = false;
  let sellReason = '';

  if (isEodSquareOff) {
    if (isBtstHoldRecommended) {
      if (!pos.btstHoldLogged) {
        botLogs.unshift({
          id: Date.now().toString(),
          time: formatIstTimeString(),
          message: `[DELIVERY BTST HOLD] ${pos.symbol} നിലവിൽ ലാഭകരമാകാൻ സാധ്യതയുള്ളതിനാൽ നാളത്തേക്ക് ഹോൾഡ് ചെയ്യുന്നു. (Sentiment: ${latestUnderlyingSig?.sentiment || 'BULLISH'})`,
          type: 'INFO',
        });
        pos.btstHoldLogged = true;
      }
    } else {
      shouldSell = true;
      sellReason = `End of day Auto Square-Off at 15:25 IST for ${pos.symbol}.`;
    }
  }

  const {
    qty,
    isMicroDeployedOpt,
    staticStopLossPrice,
    maxAllowedRupeeLoss,
    roundTripTax,
    posPnL,
    posNetPnL,
    posProdCode,
    posTrackerKey,
    activeTracker,
    isSmallCapitalSafeZone,
  } = await resolveOptionPositionAccounting(pos, ltp);

  // LIVE UNDERLYING INDEX PARAMETER RADAR (Checks live signal & indicators for the underlying index of this option!)
  const isCallOption = isCallOptionSymbol(pos.symbol);
  const { isUnderlyingParametersReversing, underlyingReversalDetails } = detectUnderlyingReversal(
    latestUnderlyingSig,
    isCallOption,
  );

  const underlying5mTf = String(latestUnderlyingSig?.mtfConfirmation?.timeframe5m || '').toUpperCase();
  const isUnderlying5mStillAligned = Boolean(
    (isCallOption && underlying5mTf === 'BULLISH') ||
      (!isCallOption && underlying5mTf === 'BEARISH'),
  );

  // 1. PEAK-LOCKED AUTO-MOVING STOP-LOSS & AUTO-EXPANDING TARGET ENGINE
  // Exact implementation of User's Rule:
  // - "When maximum profit is reached and parameters suggest next move could be down, DO NOT prematurely close the trade!
  //    Instead, FIX the Stop-Loss right at the Maximum Profit Point! That way, if it drops, the Stop-Loss triggers immediately
  //    and locks maximum profit; if it DOES NOT drop and keeps rising, we capture all that extra profit too!"
  // - "A candle oscillates up and down while forming — NEVER rely on candle color/oscillation alone! Always verify across
  //    ALL live market parameters (EMA9/21, SuperTrend, MACD, RSI, Corporate Heavyweights, Global Macro, Option Bid/Ask & OI)
  //    on every cycle before locking or exiting!"

  const peakLtpPreview = Number(pos.highestLTP || ltp);
  const tradeAgeSeconds = openedMs > 0 ? (Date.now() - openedMs) / 1000 : 999;

  // Continuous post-entry evaluation of live Greeks, IV, OI walls, Bid/Ask depth & 5m/1m trend
  const liveParameterAudit = evaluateLivePositionParameters({
    pos,
    ltp,
    highestLtp: peakLtpPreview,
    pnlPercent,
    tradeAgeSeconds,
    isCallOption,
    isUnderlyingParametersReversing,
    isOption1mTrendIntact,
    isOptionClimaxReversal,
    isOption1mBreakingDown,
    has5mStructure: optionTrend.has5mStructure,
    is5mTrendIntact: optionTrend.is5mTrendIntact,
    isSevereDrop: optionTrend.isSevereDrop,
    liveChainMetrics,
  });
  pos.liveParameterAudit = liveParameterAudit;

  const dynamicTargetPrice = resolveDynamicTargetPrice({
    pos,
    latestUnderlyingSig,
    forecastedMaxPrice,
    ltp,
    isUnderlyingParametersReversing,
    shouldExpandTarget: liveParameterAudit.shouldExpandTarget,
    targetExpansionMult: liveParameterAudit.targetExpansionMult,
  });

  const perShareBrokerage = roundTripTax / Math.max(1, pos.quantity || 1);
  const breakEvenWithBrokerage = Number((pos.buyPrice + perShareBrokerage).toFixed(2));
  const minZeroLossPrice = Number(
    (breakEvenWithBrokerage + Math.max(0.15, perShareBrokerage * 0.3)).toFixed(2),
  );

  // Scale-Invariant Quantitative Metrics (Independent of capital, quantity, or strike price):
  const peakLtp = Number(pos.highestLTP || ltp);
  const peakGainPct =
    pos.buyPrice > 0 ? Number((((peakLtp - pos.buyPrice) / pos.buyPrice) * 100).toFixed(2)) : 0;
  const dropFromPeakPct =
    peakLtp > pos.buyPrice ? Number((((peakLtp - ltp) / peakLtp) * 100).toFixed(2)) : 0;
  // Dynamic Volatility-Adaptive Retracement Threshold (ATR-Normalized):
  // Highly volatile options get up to 3.2% breathing room to avoid false whipsaws; calm options get 1.8%
  const dynamicPeakPullbackPct = Math.max(
    1.8,
    Math.min(3.2, Number((((avgOptionAtr * 1.05) / Math.max(1, peakLtp)) * 100).toFixed(2))),
  );
  const netPeakPoints = Math.max(0, peakLtp - breakEvenWithBrokerage);
  const netCurrentPoints = ltp - breakEvenWithBrokerage;
  const peakNetProfit = Number(((peakLtp - pos.buyPrice) * qty - roundTripTax).toFixed(2));

  // Multi-Parameter Exhaustion / Peak Inflection Detection
  const indLive = latestUnderlyingSig?.indicators;
  const corpScoreNow =
    latestUnderlyingSig?.institutionalQuantAnalysis?.corporateHeavyweightScore ?? 0;
  const macroNow = latestUnderlyingSig?.institutionalQuantAnalysis?.globalMacroAlignment || 'MIXED';
  const isUnderlyingAtExtremeExhaustion = Boolean(
    indLive &&
    ((isCallOption && indLive.rsi?.value >= 74 && indLive.macd?.hist <= 0) ||
      (!isCallOption && indLive.rsi?.value <= 26 && indLive.macd?.hist >= 0)),
  );
  const isCorporateOrMacroTurningAgainst =
    (isCallOption && (corpScoreNow <= -30 || macroNow === 'BEARISH')) ||
    (!isCallOption && (corpScoreNow >= 30 || macroNow === 'BULLISH'));

  // Genuine Peak Inflection & Top Alert (100% dynamic R-multiple, zero fixed rupee floors):
  const dynamicRiskUnit = Math.max(roundTripTax * 3, maxAllowedRupeeLoss);
  const inflectionNetTrigger = Math.round(dynamicRiskUnit * (isMicroDeployedOpt ? 0.7 : 1.15));
  const exhaustionGateNetTrigger = Math.round(dynamicRiskUnit * (isMicroDeployedOpt ? 0.85 : 1.35));
  const isPeakInflectionAlert =
    (peakGainPct >= 10.5 || peakNetProfit >= inflectionNetTrigger) &&
    netCurrentPoints > 0 &&
    ((isOptionClimaxReversal &&
      (isUnderlyingParametersReversing ||
        isCorporateOrMacroTurningAgainst ||
        !isOption1mTrendIntact)) ||
      (ltp >= forecastedMaxPrice * 0.94 &&
        (isUnderlyingParametersReversing ||
          isUnderlyingAtExtremeExhaustion ||
          isCorporateOrMacroTurningAgainst ||
          isOptionClimaxReversal)) ||
      ((isUnderlyingParametersReversing || isUnderlyingAtExtremeExhaustion) &&
        dropFromPeakPct >= Math.max(2.5, dynamicPeakPullbackPct)));

  const candidateStopLoss = computeTrailingStopLadder({
    staticStopLossPrice,
    isMicroDeployedOpt,
    avgOptionAtr,
    ltp,
    buyPrice: pos.buyPrice,
    posNetPnL,
    peakNetProfit,
    peakGainPct,
    peakLtp,
    breakEvenWithBrokerage,
    minZeroLossPrice,
    isPeakExhaustion:
      isPeakInflectionAlert ||
      ((peakGainPct >= 14.0 || peakNetProfit >= exhaustionGateNetTrigger) &&
        isOptionClimaxReversal),
    dynamicPeakPullbackPct,
    maxAllowedRupeeLoss,
  });
  const adaptiveProfitLock = computeAdaptiveProfitLock({
    isMicroDeployedOpt,
    buyPrice: pos.buyPrice,
    ltp,
    qty,
    roundTripTax,
    maxAllowedRupeeLoss,
    breakEvenWithBrokerage,
    minZeroLossPrice,
    avgOptionAtr,
    peakLtp,
    peakGainPct,
    peakNetProfit,
    posNetPnL,
    dropFromPeakPct,
    isOptionClimaxReversal,
    isOption1mBreakingDown,
    isOption1mTrendIntact,
    has5mStructure: optionTrend.has5mStructure,
    is5mTrendIntact: optionTrend.is5mTrendIntact,
    isUnderlyingParametersReversing,
    isUnderlying5mStillAligned,
    isUnderlyingAtExtremeExhaustion,
    liveParameterAudit,
  });
  pos.adaptiveProfitLock = adaptiveProfitLock;

  let parameterTightenedStop = candidateStopLoss;
  if (adaptiveProfitLock.active && adaptiveProfitLock.adaptiveStopLossPrice > 0) {
    const isEscalatedLock =
      adaptiveProfitLock.mode === 'BALANCED_PROTECT' || adaptiveProfitLock.mode === 'TIGHT_LOCK';
    const hasConfirmedStructureBreak =
      isUnderlyingParametersReversing ||
      isOption1mBreakingDown ||
      isOptionClimaxReversal ||
      isUnderlyingAtExtremeExhaustion ||
      dropFromPeakPct >= Math.max(5.0, dynamicPeakPullbackPct * 1.8);
    let canCommitAdaptiveStop = true;
    if (isEscalatedLock && !hasConfirmedStructureBreak) {
      const riskStart = Number(pos._adaptiveRiskSinceMs || activeTracker?._adaptiveRiskSinceMs || 0);
      const nowMs = Date.now();
      if (riskStart <= 0) {
        pos._adaptiveRiskSinceMs = nowMs;
        if (activeTracker) activeTracker._adaptiveRiskSinceMs = nowMs;
        canCommitAdaptiveStop = false;
      } else if (nowMs - riskStart < 2000) {
        canCommitAdaptiveStop = false;
      }
    } else if (!isEscalatedLock) {
      pos._adaptiveRiskSinceMs = 0;
      if (activeTracker) activeTracker._adaptiveRiskSinceMs = 0;
    }
    if (canCommitAdaptiveStop) {
      parameterTightenedStop = Math.max(
        parameterTightenedStop,
        adaptiveProfitLock.adaptiveStopLossPrice,
      );
    }
  } else {
    pos._adaptiveRiskSinceMs = 0;
    if (activeTracker) activeTracker._adaptiveRiskSinceMs = 0;
  }
  // Do not let minor early parameter cautions (e.g. +6% intraday wiggle) bypass the trailing
  // ladder and choke rallies prematurely; only tighten early on a genuine PARAMETER_REVERSAL
  // with underlying flip, or once the trade has already cleared >= 9% / >= 1.0R net profit.
  const isStructureIntactAtPeak =
    !isUnderlyingParametersReversing && !isOption1mBreakingDown && !isOptionClimaxReversal;
  const atrPctForLock = peakLtp > 0 && avgOptionAtr > 0 ? (avgOptionAtr / peakLtp) * 100 : 2.8;
  const intactLockRoomPct = Math.max(4.0, Math.min(6.5, atrPctForLock * 1.3));
  const canApplyParamSlTighten =
    peakGainPct >= 9.0 ||
    (maxAllowedRupeeLoss > 0 && peakNetProfit >= maxAllowedRupeeLoss) ||
    (liveParameterAudit.regime === 'PARAMETER_REVERSAL' && isUnderlyingParametersReversing);
  if (liveParameterAudit.shouldTightenSl && netCurrentPoints > 0 && canApplyParamSlTighten) {
    const effectiveFactor =
      isStructureIntactAtPeak && liveParameterAudit.regime !== 'PARAMETER_REVERSAL'
        ? Math.min(liveParameterAudit.slTightenFactor, 1 - intactLockRoomPct / 100)
        : liveParameterAudit.slTightenFactor;
    const paramSl = Number((peakLtp * effectiveFactor).toFixed(2));
    if (paramSl >= minZeroLossPrice) {
      parameterTightenedStop = Math.max(parameterTightenedStop, paramSl);
    }
  }

  // Option Prior-High Resistance (Double-Top) Profit Lock:
  // Only engage after a meaningful move (>=8.0% or >=1.25R net profit).
  // Keep tight 2.0% lock on actual double-top rejection, but give ATR-aware 4.0%–6.5% breakout
  // room (always >= minZeroLossPrice) when candles and index trend remain intact!
  const priorOptionResistanceHigh = findPriorOptionResistanceHigh(optCandlesActive, pos.buyPrice);
  const wallLockNetTrigger = Math.round(dynamicRiskUnit * (isMicroDeployedOpt ? 0.7 : 1.25));
  const isTestingPriorResistanceWall =
    priorOptionResistanceHigh > 0 &&
    peakLtp >= priorOptionResistanceHigh * 0.99 &&
    peakLtp <= priorOptionResistanceHigh * 1.02 &&
    (peakGainPct >= 8.0 || peakNetProfit >= wallLockNetTrigger) &&
    netCurrentPoints > 0;
  if (isTestingPriorResistanceWall) {
    const wallFactor = isStructureIntactAtPeak
      ? Math.min(0.96, 1 - Math.max(4.0, Math.min(6.5, atrPctForLock * 1.35)) / 100)
      : 0.98;
    const wallLockSl = Number((peakLtp * wallFactor).toFixed(2));
    if (wallLockSl >= minZeroLossPrice) {
      parameterTightenedStop = Math.max(parameterTightenedStop, wallLockSl);
    }
  }
  const previousLockedStop = Number(
    pos.lockedStopLossPrice || activeTracker?.lockedStopLossPrice || staticStopLossPrice,
  );
  const dynamicStopLossPrice = Number(
    Math.max(previousLockedStop, parameterTightenedStop).toFixed(2),
  );
  pos.lockedStopLossPrice = dynamicStopLossPrice;
  pos.stopLoss = dynamicStopLossPrice;
  pos.trailingStopLoss = dynamicStopLossPrice;
  if (activeTracker) {
    activeTracker.lockedStopLossPrice = dynamicStopLossPrice;
  }

  const hasReachedForecastTarget = ltp >= dynamicTargetPrice * 0.98;

  const isInitialWiggleProtected =
    tradeAgeSeconds < 120 &&
    !isOption1mBreakingDown &&
    (!isUnderlyingParametersReversing ||
      (optionTrend.has5mStructure &&
        optionTrend.is5mTrendIntact &&
        !optionTrend.isSevereDrop &&
        isUnderlying5mStillAligned));

  const slStateKey = posTrackerKey || pos.instrumentKey || pos.id;
  const trackerObj =
    activeTracker || (slStateKey ? livePositionStateTracker[slStateKey] : undefined);
  const isStaticSlBreachedNow = ltp <= staticStopLossPrice;

  const isStaticSlConfirmed = confirmStaticStopLossBreach({
    pos,
    trackerObj,
    isStaticSlBreachedNow,
    isUnderlyingParametersReversing,
    posPnL,
    maxAllowedRupeeLoss,
    openedMs,
  });

  // Require 6s sustained parameter reversal for mild dips (> -7%) so brief order-book/1m
  // shakeouts (like Dec 29 SENSEX 82400 PE at -5.25%) do not exit seconds before the rally.
  let isEarlyReversalConfirmed = false;
  if (liveParameterAudit.shouldEarlyReversalExit) {
    const revStart = Number(pos._paramReversalSinceMs || trackerObj?._paramReversalSinceMs || 0);
    const nowRevMs = Date.now();
    if (revStart <= 0) {
      pos._paramReversalSinceMs = nowRevMs;
      if (trackerObj) trackerObj._paramReversalSinceMs = nowRevMs;
      if (pnlPercent <= -7.0 || optionTrend.isSevereDrop) {
        isEarlyReversalConfirmed = true;
      }
    } else if (nowRevMs - revStart >= 6000 || pnlPercent <= -7.0 || optionTrend.isSevereDrop) {
      isEarlyReversalConfirmed = true;
    }
  } else {
    pos._paramReversalSinceMs = 0;
    if (trackerObj) trackerObj._paramReversalSinceMs = 0;
  }

  // 3.5s anti-wick confirmation for brokerage-aware net rupee risk cap (immediate exit if <= -1.15x cap or underlying reversing)
  let isNetRiskCapConfirmed = false;
  if (roundTripTax > 0 && posNetPnL <= -maxAllowedRupeeLoss) {
    const netCapBreachStart = Number(pos._netCapBreachAtMs || trackerObj?._netCapBreachAtMs || 0);
    if (netCapBreachStart <= 0) {
      pos._netCapBreachAtMs = Date.now();
      if (trackerObj) trackerObj._netCapBreachAtMs = pos._netCapBreachAtMs;
    } else if (
      Date.now() - netCapBreachStart >= 3500 ||
      isUnderlyingParametersReversing ||
      posNetPnL <= -maxAllowedRupeeLoss * 1.15
    ) {
      isNetRiskCapConfirmed = true;
    }
  } else {
    pos._netCapBreachAtMs = 0;
    if (trackerObj) trackerObj._netCapBreachAtMs = 0;
  }

  // Loss-proof 1.8s anti-wick confirmation for profit-locked trailing stop (Rule 2):
  // NEVER delays when price hits brokerage-adjusted breakeven (prevents turning profit into loss!),
  // drops sharply (>1.5% below trailing SL), hits TIGHT_LOCK, or confirms reversal on candle/index.
  const hasTrailingRatchetNow = dynamicStopLossPrice > staticStopLossPrice + 0.01;
  let isTrailingSlConfirmed = true;
  if (
    hasTrailingRatchetNow &&
    ltp <= dynamicStopLossPrice &&
    (ltp > breakEvenWithBrokerage || dynamicStopLossPrice <= pos.buyPrice + 0.01) &&
    ltp > dynamicStopLossPrice * 0.985 &&
    isStructureIntactAtPeak &&
    adaptiveProfitLock.mode !== 'TIGHT_LOCK'
  ) {
    const trailBreachStart = Number(
      pos._trailingSlBreachAtMs || trackerObj?._trailingSlBreachAtMs || 0,
    );
    const nowTrailMs = Date.now();
    if (trailBreachStart <= 0) {
      pos._trailingSlBreachAtMs = nowTrailMs;
      if (trackerObj) trackerObj._trailingSlBreachAtMs = nowTrailMs;
      isTrailingSlConfirmed = false;
    } else if (nowTrailMs - trailBreachStart < 1800) {
      isTrailingSlConfirmed = false;
    }
  } else {
    pos._trailingSlBreachAtMs = 0;
    if (trackerObj) trackerObj._trailingSlBreachAtMs = 0;
  }

  const exitRules = evaluateOptionExitRules({
    pos,
    ltp,
    qty,
    pnlPercent,
    peakLtp,
    peakGainPct,
    peakNetProfit,
    dropFromPeakPct,
    dynamicPeakPullbackPct,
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
    isNetRiskCapConfirmed,
    isTrailingSlConfirmed,
    isInitialWiggleProtected,
    tradeAgeSeconds,
    openedMs,
    isShortPosition,
    isMicroDeployedOpt,
    isSmallCapitalSafeZone,
    isOptionClimaxReversal,
    isOption1mBreakingDown,
    isOption1mTrendIntact,
    has5mStructure: optionTrend.has5mStructure,
    is5mTrendIntact: optionTrend.is5mTrendIntact,
    isSevereDrop: optionTrend.isSevereDrop,
    isUnderlying5mStillAligned,
    isPeakInflectionAlert,
    isUnderlyingAtExtremeExhaustion,
    isUnderlyingParametersReversing,
    underlyingReversalDetails,
    isEodSquareOff,
    shouldEarlyReversalExit: liveParameterAudit.shouldEarlyReversalExit,
    isEarlyReversalConfirmed,
    liveParameterReason: liveParameterAudit.reasonEn,
  });
  // An end-of-day square-off always wins over the intraday rules.
  if (!shouldSell && exitRules.shouldSell) {
    shouldSell = true;
    sellReason = exitRules.sellReason;
  }

  const protectedNetFloorRupees =
    dynamicStopLossPrice >= breakEvenWithBrokerage && netPeakPoints > 0
      ? Math.max(0, Math.round((dynamicStopLossPrice - pos.buyPrice) * qty - roundTripTax))
      : -maxAllowedRupeeLoss;

  pos.liveTrajectoryRadar = buildLiveTrajectoryRadar({
    shouldSell,
    ltp,
    dynamicStopLossPrice,
    staticStopLossPrice,
    dynamicTargetPrice,
    protectedNetFloor: protectedNetFloorRupees,
    isUnderlyingParametersReversing,
    isOption1mTrendIntact,
    trendTimeframe: optionTrend.timeframeUsed,
    isPeakInflectionAlert,
    hasReachedForecastTarget,
    posPnL,
    liveParameterAudit,
    adaptiveProfitLock,
  });

  return { shouldSell, sellReason, dynamicStopLossPrice, qty, posProdCode, posTrackerKey };
}
