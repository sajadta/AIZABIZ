// Chart- & Parameter-Adaptive Profit Lock Engine.
// When a trade reaches a dynamic profit milestone (scaled by 1R risk, position cost, brokerage & ATR),
// scores real-time reversal probability (0..100%) across candle patterns, underlying
// market direction, and live option-chain order-book parameters:
//   - High drop risk (>=60%)  -> TIGHT_LOCK: hug peak (smoothly lock 72%–86% of peak net profit)
//   - Mixed/caution (35..59%) -> BALANCED_PROTECT: smoothly lock 40%–60% of peak net profit
//   - Strong uptrend (<35%)   -> GROWTH_SPACE: lift SL to zero-loss floor (or 22% soft floor once
//                                peak >= 0.50R) so the trade gets full automatic breathing room
//                                to grow without giving back meaningful profit or turning into a loss.

import type { LiveParameterAuditResult } from './liveParameterAnalysis';

export type AdaptiveProfitLockMode =
  | 'INACTIVE'
  | 'COST_FLOOR'
  | 'GROWTH_SPACE'
  | 'BALANCED_PROTECT'
  | 'TIGHT_LOCK';

export interface AdaptiveProfitLockInput {
  isMicroDeployedOpt: boolean;
  buyPrice: number;
  ltp: number;
  qty: number;
  roundTripTax: number;
  maxAllowedRupeeLoss?: number;
  breakEvenWithBrokerage: number;
  minZeroLossPrice: number;
  avgOptionAtr: number;
  peakLtp: number;
  peakGainPct: number;
  peakNetProfit: number;
  posNetPnL: number;
  dropFromPeakPct: number;
  isOptionClimaxReversal: boolean;
  isOption1mBreakingDown: boolean;
  isOption1mTrendIntact: boolean;
  has5mStructure?: boolean;
  is5mTrendIntact?: boolean;
  isUnderlyingParametersReversing: boolean;
  isUnderlying5mStillAligned?: boolean;
  isUnderlyingAtExtremeExhaustion?: boolean;
  liveParameterAudit?: LiveParameterAuditResult;
}

export interface AdaptiveProfitLockResult {
  active: boolean;
  mode: AdaptiveProfitLockMode;
  dropProbabilityPct: number;
  lockFraction: number;
  lockedProfitFloorRupees: number;
  adaptiveStopLossPrice: number;
  reasonEn: string;
  reasonMl: string;
  analyzedAtMs?: number;
}

const clamp = (n: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, n));

export function computeAdaptiveProfitLock(
  input: AdaptiveProfitLockInput,
): AdaptiveProfitLockResult {
  const {
    buyPrice,
    ltp,
    qty,
    roundTripTax,
    maxAllowedRupeeLoss = 0,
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
    has5mStructure = false,
    is5mTrendIntact = isOption1mTrendIntact,
    isUnderlyingParametersReversing,
    isUnderlying5mStillAligned = false,
    isUnderlyingAtExtremeExhaustion = false,
    liveParameterAudit,
  } = input;

  const effectivePeakNet = Math.max(posNetPnL, Number(peakNetProfit || 0));
  const safeQty = Math.max(1, qty || 1);
  const positionCost = Math.max(100, buyPrice * safeQty);
  const atrPct = buyPrice > 0 ? (avgOptionAtr / buyPrice) * 100 : 2.5;
  const safeMaxRisk =
    maxAllowedRupeeLoss > 0
      ? maxAllowedRupeeLoss
      : Math.max(roundTripTax * 3, positionCost * 0.08);

  // 100% dynamic, non-fixed profit milestones scaled by THIS trade's risk (1R),
  // deployed position value, round-trip brokerage, and live option ATR volatility.
  // Works identically for ₹5,000, ₹20,000, ₹1,00,000, ₹5,00,000+ accounts and any profit size.
  const costFloorTriggerNet = Math.max(
    roundTripTax * 2.2,
    safeMaxRisk * 0.25,
    positionCost * 0.025,
  );
  const milestoneTriggerNet = Math.max(
    roundTripTax * 3.0,
    safeMaxRisk * 0.3,
    positionCost * 0.032,
  );
  const dynamicMinGainPct = Math.max(3.0, Math.min(5.0, Number((atrPct * 1.6).toFixed(2))));

  // Below the dynamic cost-floor milestone: leave SL control entirely to the base trailing ladder.
  if (buyPrice <= 0 || effectivePeakNet < costFloorTriggerNet || peakGainPct < dynamicMinGainPct) {
    return {
      active: false,
      mode: 'INACTIVE',
      dropProbabilityPct: 0,
      lockFraction: 0,
      lockedProfitFloorRupees: 0,
      adaptiveStopLossPrice: 0,
      reasonEn: '',
      reasonMl: '',
      analyzedAtMs: Date.now(),
    };
  }

  // --- 1. Score real-time drop/reversal probability (0..100%) ---
  let score = 0;
  const riskFactorsEn: string[] = [];
  const riskFactorsMl: string[] = [];

  // Candle pattern & option price structure
  if (isOptionClimaxReversal) {
    score += 20;
    riskFactorsEn.push('shooting-star wick');
    riskFactorsMl.push('ഷൂട്ടിംഗ്-സ്റ്റാർ വിക്ക്');
  }
  if (isOption1mBreakingDown) {
    score += has5mStructure ? 26 : 22;
    riskFactorsEn.push(has5mStructure ? '5m breakdown' : '1m breakdown');
    riskFactorsMl.push(has5mStructure ? '5m ബ്രേക്ക്ഡൗൺ' : '1m ബ്രേക്ക്ഡൗൺ');
  } else if (!isOption1mTrendIntact) {
    score += 14;
    riskFactorsEn.push('candle structure weakening');
    riskFactorsMl.push('കാൻഡിൽ ഘടന ദുർബലം');
  }
  if (dropFromPeakPct >= 5.0) {
    score += 14;
    riskFactorsEn.push(`pullback -${dropFromPeakPct.toFixed(1)}%`);
    riskFactorsMl.push(`-${dropFromPeakPct.toFixed(1)}% താഴ്ച`);
  } else if (dropFromPeakPct >= 3.0) {
    score += 8;
    riskFactorsEn.push(`pullback -${dropFromPeakPct.toFixed(1)}%`);
    riskFactorsMl.push(`-${dropFromPeakPct.toFixed(1)}% താഴ്ച`);
  }

  // Underlying market direction
  if (isUnderlyingParametersReversing) {
    score += 24;
    riskFactorsEn.push('index trend flip');
    riskFactorsMl.push('മാർക്കറ്റ് ദിശ തിരിഞ്ഞു');
  }
  if (isUnderlyingAtExtremeExhaustion) {
    score += 14;
    riskFactorsEn.push('RSI/MACD exhaustion');
    riskFactorsMl.push('RSI/MACD ക്ഷീണം');
  }

  // Live option-chain, order-book, IV, OI, Volume & Greeks parameters (re-evaluated every 200ms)
  const regime = liveParameterAudit?.regime;
  const metrics = liveParameterAudit?.metrics;
  const bidAskRatio = metrics?.bidAskRatio ?? 1.0;
  const ivChangePct = metrics?.ivChangePct ?? 0;
  const nearOiWall = Boolean(metrics?.nearOiWall);
  const volumeExhausting = Boolean(metrics?.volumeExhausting);
  const volumeGainPct = metrics?.volumeGainPct ?? 0;
  const oiAdverseBuildup = Boolean(metrics?.oiAdverseBuildup);
  const oiChangePctSinceEntry = metrics?.oiChangePctSinceEntry ?? 0;
  const ivExpanding = Boolean(metrics?.ivExpanding);
  const thetaDecayHeavy = Boolean(metrics?.thetaDecayHeavy);
  const absDelta = metrics?.delta ?? 0;

  if (regime === 'PARAMETER_REVERSAL') {
    score += 22;
    riskFactorsEn.push('parameter reversal');
    riskFactorsMl.push('പരാമീറ്റർ റിവേഴ്സൽ');
  } else if (regime === 'WALL_CAUTION') {
    score += 14;
    if (nearOiWall) {
      riskFactorsEn.push('near OI wall');
      riskFactorsMl.push('OI മതിലിനടുത്ത്');
    }
  }
  if (bidAskRatio < 0.65) {
    score += 15;
    riskFactorsEn.push(`seller wall (${bidAskRatio.toFixed(2)}x)`);
    riskFactorsMl.push(`സെല്ലർ സമ്മർദ്ദം (${bidAskRatio.toFixed(2)}x)`);
  } else if (bidAskRatio < 0.85 && !isOption1mTrendIntact) {
    score += 8;
  }
  if (ivChangePct <= -15) {
    score += 14;
    riskFactorsEn.push(`IV drop ${ivChangePct.toFixed(0)}%`);
    riskFactorsMl.push(`IV ഇടിവ് ${ivChangePct.toFixed(0)}%`);
  } else if (ivChangePct <= -8) {
    score += 8;
    riskFactorsEn.push(`IV cooling ${ivChangePct.toFixed(0)}%`);
    riskFactorsMl.push(`IV തളർച്ച ${ivChangePct.toFixed(0)}%`);
  }
  if (volumeExhausting) {
    score += 12;
    riskFactorsEn.push('volume exhaustion');
    riskFactorsMl.push('വോളിയം ക്ഷീണം');
  }
  if (oiAdverseBuildup) {
    score += 14;
    riskFactorsEn.push(`adverse OI +${Math.round(oiChangePctSinceEntry)}%`);
    riskFactorsMl.push(`പ്രതികൂല OI +${Math.round(oiChangePctSinceEntry)}%`);
  }
  if (thetaDecayHeavy) {
    score += 10;
    riskFactorsEn.push('theta decay');
    riskFactorsMl.push('തീറ്റ ക്ഷയം');
  }

  // Continuation strength (reduces drop risk so healthy rallies get automatic growth space!)
  // Do NOT let a lagging 5m green candle mask 3+ simultaneous live IV/OI/Volume/Seller-wall/Theta warnings.
  const adverseParamCount = [
    bidAskRatio < 0.65,
    ivChangePct <= -8,
    volumeExhausting,
    oiAdverseBuildup,
    thetaDecayHeavy,
    nearOiWall,
  ].filter(Boolean).length;
  const liveParamsAllow5mDiscount = adverseParamCount < 3;
  if (regime === 'STRONG_RALLY') score -= 20;
  if (liveParamsAllow5mDiscount && isUnderlying5mStillAligned && !isUnderlyingParametersReversing) {
    score -= 12;
  }
  if (liveParamsAllow5mDiscount && has5mStructure && is5mTrendIntact && !isOption1mBreakingDown) {
    score -= 10;
  }
  if (bidAskRatio >= 1.15 && !isOptionClimaxReversal) score -= 8;
  if (ivExpanding && !isOptionClimaxReversal) score -= 8;
  if (volumeGainPct >= 15 && !volumeExhausting && !isOption1mBreakingDown) score -= 6;
  if (absDelta >= 0.55 && !isOptionClimaxReversal && !isUnderlyingParametersReversing) score -= 6;

  const dropProbabilityPct = Math.round(clamp(score, 0, 100));
  const cushion = Math.max(0.15, Number((avgOptionAtr * 0.12).toFixed(2)));
  const maxSafeStop = Number(Math.max(buyPrice, ltp - cushion).toFixed(2));

  // Soft entry-cost floor between dynamic cost-floor & milestone triggers:
  // Only arm below milestoneTriggerNet when the option has cleared meaningful >=6.5% movement
  // AND >=0.42R net (or reversal risk is already >=45%), so healthy early +5% pops never choke at cost.
  const costFloorMinNet = Math.max(roundTripTax * 2.8, safeMaxRisk * 0.42, positionCost * 0.045);
  if (effectivePeakNet < milestoneTriggerNet) {
    const hasMeaningfulBrokeragePeak =
      roundTripTax > 0 && effectivePeakNet >= roundTripTax * 4.5 && peakGainPct >= 4.0;
    const canArmSoftCostFloor =
      (peakGainPct >= 6.5 && (effectivePeakNet >= costFloorMinNet || dropProbabilityPct >= 45)) ||
      (hasMeaningfulBrokeragePeak && dropProbabilityPct >= 35);
    if (canArmSoftCostFloor && ltp > buyPrice + cushion && dropProbabilityPct < 60) {
      return {
        active: true,
        mode: 'COST_FLOOR',
        dropProbabilityPct,
        lockFraction: 0,
        lockedProfitFloorRupees: 0,
        adaptiveStopLossPrice: Number(Math.min(buyPrice, maxSafeStop).toFixed(2)),
        reasonEn: `Peak +₹${Math.round(effectivePeakNet)} — entry cost floor armed at ₹${buyPrice.toFixed(2)} (drop risk ${dropProbabilityPct}%).`,
        reasonMl: `പീക്ക് +₹${Math.round(effectivePeakNet)} — നഷ്ടം തടയാൻ SL എൻട്രി വിലയിൽ (₹${buyPrice.toFixed(2)}) ഉറപ്പിച്ചു.`,
        analyzedAtMs: Date.now(),
      };
    }
    if (dropProbabilityPct < 60) {
      return {
        active: false,
        mode: 'INACTIVE',
        dropProbabilityPct,
        lockFraction: 0,
        lockedProfitFloorRupees: 0,
        adaptiveStopLossPrice: 0,
        reasonEn: '',
        reasonMl: '',
        analyzedAtMs: Date.now(),
      };
    }
  }

  // --- 2. Map drop probability to adaptive stop-loss mode ---
  const netToPrice = (targetNetRupees: number): number =>
    Number((buyPrice + (Math.max(0, targetNetRupees) + roundTripTax) / safeQty).toFixed(2));

  let mode: AdaptiveProfitLockMode = 'GROWTH_SPACE';
  let lockFraction = 0;
  let targetStopPrice = minZeroLossPrice;

  // Smooth, continuous lock fraction proportional to live reversal probability (never a fixed rupee offset):
  // - >=60% drop risk: smoothly locks 72% -> 86% of current peak net profit (slight ATR breathing adjustment)
  // - 35..59% drop risk: smoothly locks 40% -> 60% of current peak net profit
  // - <35% drop risk: zero-loss floor so the trade gets full automatic growth space
  const atrLockAdj = atrPct > 4.0 ? -0.04 : atrPct < 1.8 ? 0.02 : 0;
  if (dropProbabilityPct >= 60) {
    mode = 'TIGHT_LOCK';
    const progress = clamp((dropProbabilityPct - 60) / 40, 0, 1);
    lockFraction = Number(clamp(0.72 + progress * 0.14 + atrLockAdj, 0.68, 0.88).toFixed(2));
    targetStopPrice = Math.max(minZeroLossPrice, netToPrice(effectivePeakNet * lockFraction));
  } else if (dropProbabilityPct >= 35) {
    mode = 'BALANCED_PROTECT';
    const progress = clamp((dropProbabilityPct - 35) / 25, 0, 1);
    lockFraction = Number(clamp(0.4 + progress * 0.2 + atrLockAdj * 0.5, 0.35, 0.62).toFixed(2));
    targetStopPrice = Math.max(minZeroLossPrice, netToPrice(effectivePeakNet * lockFraction));
  } else {
    // Low drop risk (<35%): protect capital + brokerage (never lose!), keep wide automatic cushion to grow.
    // Once peak clears 0.50R (100% dynamic, no fixed rupee trigger), lift the floor gently to 22% of peak
    // so winners like +₹913 on ₹1L don't collapse all the way back to +₹39 while still leaving 78% breathing room!
    mode = 'GROWTH_SPACE';
    if (effectivePeakNet >= safeMaxRisk * 0.5) {
      const effectivePeakLtp = Math.max(ltp, Number(peakLtp || 0), buyPrice);
      const strongWinnerProgress =
        effectivePeakNet >= safeMaxRisk * 0.65 && peakGainPct >= 6.0
          ? clamp((effectivePeakNet / safeMaxRisk - 0.65) / 0.65, 0, 1)
          : 0;
      const softFloorRatio = Number((0.22 + strongWinnerProgress * 0.14).toFixed(2));
      const softFloorPrice = Math.max(
        minZeroLossPrice,
        netToPrice(effectivePeakNet * softFloorRatio),
      );
      // Volatility-adaptive breathing room: never let the soft floor sit inside a single
      // normal candle pullback (< 1.6x ATR below peak), while ALWAYS keeping >= minZeroLossPrice.
      // For strong winners (>=0.55R & >=6.8% gain), guarantee a minimum 28% peak-net floor so
      // trades like +₹1,058 (+7.2%) never hand back 97% down to +₹36.
      const strongRunnerFloor =
        effectivePeakNet >= safeMaxRisk * 0.55 && peakGainPct >= 6.8
          ? Math.max(minZeroLossPrice, netToPrice(effectivePeakNet * 0.28))
          : minZeroLossPrice;
      const growthBreathingBuffer =
        avgOptionAtr > 0 ? avgOptionAtr * 1.6 : effectivePeakLtp * 0.055;
      const growthVolatilityCeiling = Number(
        Math.max(strongRunnerFloor, effectivePeakLtp - growthBreathingBuffer).toFixed(2),
      );
      targetStopPrice = Math.max(
        strongRunnerFloor,
        Math.min(softFloorPrice, growthVolatilityCeiling),
      );
      const actualLockedNet = Math.max(
        0,
        (targetStopPrice - buyPrice) * safeQty - roundTripTax,
      );
      lockFraction =
        effectivePeakNet > 0
          ? Number(clamp(actualLockedNet / effectivePeakNet, 0, Math.max(softFloorRatio, 0.28)).toFixed(2))
          : 0;
    } else {
      lockFraction = 0;
      targetStopPrice = minZeroLossPrice;
    }
  }

  // Ensure the calculated stop stays safely below live price if we're still above breakeven.
  let adaptiveStopLossPrice = targetStopPrice;
  if (ltp >= minZeroLossPrice + cushion) {
    adaptiveStopLossPrice = Number(
      Math.max(minZeroLossPrice, Math.min(targetStopPrice, maxSafeStop)).toFixed(2),
    );
  } else if (ltp > buyPrice + cushion) {
    adaptiveStopLossPrice = Number(Math.min(buyPrice, ltp - cushion).toFixed(2));
  } else {
    // Price already pulled back near/below cost — never set stop above buyPrice artificially here;
    // return breakeven floor so if price already breached it, trailing stop exits cleanly.
    adaptiveStopLossPrice = Number(Math.max(breakEvenWithBrokerage, targetStopPrice).toFixed(2));
  }

  const lockedProfitFloorRupees = Math.max(
    0,
    Math.round((adaptiveStopLossPrice - buyPrice) * safeQty - roundTripTax),
  );
  const lockedPct = Math.round(lockFraction * 100);
  const topRisksEn = riskFactorsEn.slice(0, 2).join(', ');
  const topRisksMl = riskFactorsMl.slice(0, 2).join(', ');

  const reasonEn =
    mode === 'TIGHT_LOCK'
      ? `Drop risk ${dropProbabilityPct}% (${topRisksEn || 'reversal signals'}) — SL hugged near peak (+₹${Math.round(effectivePeakNet)}), locking ${lockedPct}% (+₹${lockedProfitFloorRupees} net).`
      : mode === 'BALANCED_PROTECT'
        ? `Mixed chart (drop risk ${dropProbabilityPct}%) — SL balanced at ${lockedPct}% (+₹${lockedProfitFloorRupees} net of +₹${Math.round(effectivePeakNet)} peak).`
        : `Uptrend strong (drop risk ${dropProbabilityPct}%) — SL at zero-loss floor (+₹${lockedProfitFloorRupees}), giving full automatic space to grow beyond +₹${Math.round(effectivePeakNet)}.`;

  const reasonMl =
    mode === 'TIGHT_LOCK'
      ? `കുറയാൻ സാധ്യത ${dropProbabilityPct}% (${topRisksMl || 'തിരിച്ചടി സൂചന'}) — ലാഭത്തിന്റെ ${lockedPct}% (+₹${lockedProfitFloorRupees}) പീക്കിനോട് (+₹${Math.round(effectivePeakNet)}) ചേർത്ത് ലോക്ക് ചെയ്തു.`
      : mode === 'BALANCED_PROTECT'
        ? `മിക്സഡ് ചാർട്ട് (റിസ്ക് ${dropProbabilityPct}%) — ലാഭത്തിന്റെ ${lockedPct}% (+₹${lockedProfitFloorRupees}) സുരക്ഷിതമാക്കി, ബാക്കി വളരാൻ ഇടം നൽകി.`
        : `ഉയർച്ചാ ട്രെൻഡ് ശക്തം (റിസ്ക് ${dropProbabilityPct}%) — നഷ്ടം വരാത്ത SL (+₹${lockedProfitFloorRupees}) വെച്ച് കൂടുതൽ ലാഭത്തിനായി ഓട്ടോമാറ്റിക് സ്പേസ് നൽകി.`;

  return {
    active: true,
    mode,
    dropProbabilityPct,
    lockFraction,
    lockedProfitFloorRupees,
    adaptiveStopLossPrice,
    reasonEn,
    reasonMl,
    analyzedAtMs: Date.now(),
  };
}
