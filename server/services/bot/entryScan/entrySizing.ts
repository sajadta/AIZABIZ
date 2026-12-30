// Lot sizing, brokerage-aware cash guards and alpha scoring for a new option entry.
import { botConfig } from '../../../state';
import {
  calculateTradeCharges,
  calculateAffordableLotsWithBrokerage,
} from '../../../../src/utils/indicators';
import { getDynamicLotSize } from '../../../lib/instruments';
import {
  estimateShortOptionMarginPerLot,
  resolveEffectiveOptionExecution,
} from '../../../lib/optionTradeRules';
import { isStrikeChurnBlocked } from './strikeAntiChurn';
import { computeAlphaScore } from './alphaScore';
import type { QuantOptionCandidateMetrics, SizedOptionCandidate } from './tradeTypes';
import type { ScanIndex } from './scanIndices';

export interface SizeOptionEntryParams {
  token: string;
  idx: ScanIndex;
  signal: SizedOptionCandidate['signal'];
  bestCandidate: QuantOptionCandidateMetrics | null;
  optionSymbol: string;
  optionPrice: number;
  optInstrumentKey: string;
  effectiveCapital: number;
  remainingConcurrentSlots?: number;
  activeSessionTrades: any[];
}

/** Returns the sized candidate, or null when the entry is blocked (anti-churn / capital). */
export async function sizeOptionEntry(
  p: SizeOptionEntryParams,
): Promise<SizedOptionCandidate | null> {
  const {
    token,
    idx,
    signal,
    bestCandidate,
    optionSymbol,
    optionPrice,
    optInstrumentKey,
    effectiveCapital,
    remainingConcurrentSlots = 1,
    activeSessionTrades,
  } = p;

  if (
    isStrikeChurnBlocked({
      optionSymbol,
      optInstrumentKey,
      activeSessionTrades,
      liveOptLtp: optionPrice,
    })
  ) {
    return null;
  }

  const strategyExec = resolveEffectiveOptionExecution({
    optionStrategyMode: botConfig.optionStrategyMode,
    marketRegimeMode: signal?.institutionalQuantAnalysis?.marketRegimeMode,
    effectiveCapital,
    adxValue: Number(signal?.indicators?.adx?.value ?? 20),
  });
  const isOptionSellingEntry = strategyExec.isOptionSellingMode;
  const spotRef = Number(
    signal?.institutionalQuantAnalysis?.underlyingSpotLtp || bestCandidate?.underlyingSpot || 0,
  );
  const chargeKey = optionSymbol || idx.key;
  const lotSize = await getDynamicLotSize(optionSymbol, token, optInstrumentKey);
  const lotCalc = calculateAffordableLotsWithBrokerage(
    optionPrice,
    lotSize,
    effectiveCapital,
    true,
    5,
    chargeKey,
  );
  const oneLotEntryCheck = calculateTradeCharges(
    optionPrice,
    lotSize,
    true,
    isOptionSellingEntry ? optionPrice * 0.55 : signal.target1 || optionPrice * 1.25,
    chargeKey,
  );
  const shortMarginPerLot = isOptionSellingEntry
    ? estimateShortOptionMarginPerLot(spotRef, lotSize)
    : 0;
  const oneLotEntryCashNeeded = isOptionSellingEntry
    ? shortMarginPerLot + oneLotEntryCheck.sellCharges + 3
    : oneLotEntryCheck.tradeValue + oneLotEntryCheck.buyCharges + 3;
  const canAffordOneLiveLot =
    effectiveCapital > 0 &&
    (isOptionSellingEntry
      ? shortMarginPerLot + oneLotEntryCheck.roundTripCharges <= effectiveCapital
      : botConfig.mode === 'UPSTOX_LIVE' && oneLotEntryCashNeeded <= effectiveCapital);

  let liveEntryMaxLots = isOptionSellingEntry
    ? effectiveCapital > 0
      ? Math.floor(
          effectiveCapital / Math.max(1, shortMarginPerLot + oneLotEntryCheck.roundTripCharges),
        )
      : 0
    : lotCalc.affordableLots;
  if (!isOptionSellingEntry && botConfig.mode === 'UPSTOX_LIVE' && effectiveCapital > 0 && effectiveCapital <= 6500) {
    for (let l = 1; l <= 3; l++) {
      const lc = calculateTradeCharges(
        optionPrice,
        lotSize * l,
        true,
        signal.target1 || optionPrice * 1.25,
        chargeKey,
      );
      if (lc.tradeValue + lc.buyCharges + 3 <= effectiveCapital)
        liveEntryMaxLots = Math.max(liveEntryMaxLots, l);
      else break;
    }
  }

  if (
    effectiveCapital <= 0 ||
    (isOptionSellingEntry
      ? liveEntryMaxLots < 1
      : lotCalc.affordableLots < 1 && !canAffordOneLiveLot && liveEntryMaxLots < 1)
  ) {
    return null;
  }

  let affordableLots = isOptionSellingEntry
    ? liveEntryMaxLots
    : Math.max(lotCalc.affordableLots, liveEntryMaxLots, 1);
  if (remainingConcurrentSlots >= 2 || (!isOptionSellingEntry && effectiveCapital <= 25000)) {
    affordableLots = 1;
  } else if (effectiveCapital > 25000) {
    // Scale lots proportionally as account capital grows (e.g. ₹50k -> 2, ₹1L -> 4, ₹2L -> 8, max 10),
    // AND cap lots so total notional always keeps >= 7.5% SL breathing room inside the 1.8% risk cap.
    const capitalScaledMaxLots = Math.min(10, Math.max(2, Math.floor(effectiveCapital / 25000)));
    const baseAccountRiskCap =
      effectiveCapital > 30000
        ? Math.max(390, Math.min(18000, Math.round(effectiveCapital * 0.018)))
        : 390;
    const isHighBetaMidcap =
      idx.symbol.toUpperCase().includes('MIDCP') || optionSymbol.toUpperCase().includes('MIDCP');
    const effectiveRiskCapForIndex =
      !isOptionSellingEntry && isHighBetaMidcap
        ? Math.max(390, Math.round(baseAccountRiskCap * 0.55))
        : baseAccountRiskCap;
    const oneLotNotional = optionPrice * lotSize;
    const maxLotsForHealthySl =
      !isOptionSellingEntry && oneLotNotional > 0
        ? Math.max(1, Math.floor(effectiveRiskCapForIndex / (oneLotNotional * 0.075)))
        : capitalScaledMaxLots;
    affordableLots = Math.min(affordableLots, capitalScaledMaxLots, maxLotsForHealthySl);
  } else {
    affordableLots = Math.min(affordableLots, 2);
  }

  const targetQuantity = affordableLots * lotSize;
  const multiLotCharges = calculateTradeCharges(
    optionPrice,
    targetQuantity,
    true,
    isOptionSellingEntry ? optionPrice * 0.55 : signal.target1 || optionPrice * 1.25,
    chargeKey,
  );
  const totalTradeCost = isOptionSellingEntry
    ? shortMarginPerLot * affordableLots
    : multiLotCharges.tradeValue;
  const totalTradeBrokerage = multiLotCharges.roundTripCharges;
  const totalRequiredCashWithBrokerage = isOptionSellingEntry
    ? Number((totalTradeCost + totalTradeBrokerage).toFixed(2))
    : multiLotCharges.totalRequiredWithBrokerage;
  const entryRequiredCash = isOptionSellingEntry
    ? Number((totalTradeCost + multiLotCharges.sellCharges).toFixed(2))
    : Number((multiLotCharges.tradeValue + multiLotCharges.buyCharges).toFixed(2));
  const requiredBudgetCheck =
    botConfig.mode === 'PAPER_TRADING' ? totalRequiredCashWithBrokerage : entryRequiredCash;
  if (requiredBudgetCheck > effectiveCapital) {
    return null;
  }

  const roundToTick = (val: number, tick = 0.05) =>
    Number((Math.round(val / tick) * tick).toFixed(2));
  const limitPriceWithSlippageGuard = isOptionSellingEntry
    ? roundToTick(optionPrice * 0.995)
    : roundToTick(optionPrice * 1.005);
  const effectiveStopLoss = isOptionSellingEntry
    ? Number(Math.min(optionPrice * 1.15, optionPrice + 400 / Math.max(1, targetQuantity)).toFixed(2))
    : signal.stopLoss;
  const effectiveTarget1 = isOptionSellingEntry
    ? Number(Math.max(1, optionPrice * 0.55).toFixed(2))
    : signal.target1;

  const { expectedNetProfit, profitYield, alphaOpportunityScore } = computeAlphaScore({
    expectedNetProfit: bestCandidate?.expectedNetProfit,
    effectiveTarget1,
    optionPrice,
    targetQuantity,
    totalTradeBrokerage,
    totalRequiredCash: totalRequiredCashWithBrokerage,
    hasMtfConfirmation: Boolean(signal.mtfConfirmation?.status),
    rvol: signal.indicators?.rvol,
    confidenceScore: signal.confidenceScore,
    isOptionSellingEntry,
  });

  return {
    idx,
    signal,
    bestCandidate,
    optionSymbol,
    optionPrice,
    optInstrumentKey,
    lotSize,
    targetQuantity,
    affordableLots,
    totalTradeCost,
    totalTradeBrokerage,
    entryRequiredCash,
    totalRequiredCashWithBrokerage,
    effectiveStopLoss,
    effectiveTarget1,
    isBullish: signal.signalType === 'BUY',
    isOptionSellingEntry,
    execTransactionType: isOptionSellingEntry ? 'SELL' : 'BUY',
    execOrderType: botConfig.limitOrderSlippageGuard ? 'LIMIT' : 'MARKET',
    limitPriceWithSlippageGuard,
    alphaOpportunityScore,
    expectedNetProfit,
    profitYield,
  };
}
