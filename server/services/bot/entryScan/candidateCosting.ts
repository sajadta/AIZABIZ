// Cost, brokerage-drag and profitability gates for a single option candidate.
import { botConfig } from '../../../state';
import { getTodayIstDateString } from '../../../lib/upstoxHistory';
import {
  calculateTradeCharges,
  calculateAffordableLotsWithBrokerage,
  computeBoundedRunwayPoints,
} from '../../../../src/utils/indicators';
import { estimateShortOptionMarginPerLot } from '../../../lib/optionTradeRules';

export interface CandidateCostingParams {
  cand: any;
  signal: any;
  isBullish: boolean;
  liveLtp: number;
  liveOptLtp: number;
  lotSz: number;
  compactCapCeiling: number;
  effectiveCapital: number;
  tierCfg: any;
  calcEntryAffordableLots: (ltpVal: number, lotSzVal: number, cashCap: number) => number;
  momentumOk: boolean;
  isOptionSellingMode?: boolean;
  exchangeOrSymbol?: string;
  callWallStrike?: number;
  putWallStrike?: number;
  expiryDate?: string;
}

/** Mutates `cand` with fresh charges/targets and returns whether it passes all gates. */
export function evaluateCandidateCosting({
  cand,
  signal,
  isBullish,
  liveLtp,
  liveOptLtp,
  lotSz,
  compactCapCeiling,
  effectiveCapital,
  tierCfg,
  calcEntryAffordableLots,
  momentumOk,
  isOptionSellingMode = false,
  exchangeOrSymbol = '',
  callWallStrike = 0,
  putWallStrike = 0,
  expiryDate = '',
}: CandidateCostingParams): boolean {
  let candMomentumOk = momentumOk;
  const candDeltaAbs = Math.abs(Number(cand.delta || 0.48));
  const candGammaAbs = Math.abs(Number(cand.gamma || 0.0001));
  const candThetaAbs = Math.abs(Number(cand.theta || 0));
  const candIv = Number(cand.iv || 0);
  const candBidAskRatio = Number(cand.bidAskRatio || 1);
  cand.callWallStrike = callWallStrike;
  cand.putWallStrike = putWallStrike;
  cand.expiryDate = expiryDate;

  const candUnderlyingAtr = Number(signal?.institutionalQuantAnalysis?.atr14 || 18);
  const candUnderlyingRes = Number(
    signal?.institutionalQuantAnalysis?.nearestResistance || liveLtp + candUnderlyingAtr * 2.5,
  );
  const candUnderlyingSup = Number(
    signal?.institutionalQuantAnalysis?.nearestSupport || liveLtp - candUnderlyingAtr * 2.5,
  );
  const candRunwayPoints = computeBoundedRunwayPoints({
    isBullish,
    atr14: candUnderlyingAtr,
    currentLtp: liveLtp,
    nearestResistance: candUnderlyingRes,
    nearestSupport: candUnderlyingSup,
  });
  const candGammaGainPts =
    0.5 * candGammaAbs * Math.pow(Math.min(candRunwayPoints, candUnderlyingAtr * 3), 2);
  const candExpGainPts = Math.max(
    liveOptLtp * 0.25,
    candRunwayPoints * candDeltaAbs + candGammaGainPts,
  );
  const freshBaseMult =
    liveOptLtp <= 14 ? 1.65 : liveOptLtp <= 65 ? 1.45 : liveOptLtp <= 120 ? 1.35 : 1.28;
  const freshTargetMult = Math.max(
    freshBaseMult,
    (liveOptLtp + candExpGainPts) / (liveOptLtp || 1),
  );
  const freshCharges = calculateTradeCharges(
    liveOptLtp,
    lotSz,
    true,
    isOptionSellingMode ? liveOptLtp * 0.55 : liveOptLtp * freshTargetMult,
    exchangeOrSymbol,
  );
  const shortMarginOneLot = isOptionSellingMode
    ? estimateShortOptionMarginPerLot(liveLtp, lotSz)
    : 0;
  cand.oneLotCost = freshCharges.tradeValue;
  cand.buyCharges = freshCharges.buyCharges;
  cand.entryRequiredCash = isOptionSellingMode
    ? Number((shortMarginOneLot + freshCharges.sellCharges + 3).toFixed(2))
    : Number((freshCharges.tradeValue + freshCharges.buyCharges + 3).toFixed(2));
  cand.totalRequiredWithBrokerage = isOptionSellingMode
    ? Number((shortMarginOneLot + freshCharges.roundTripCharges).toFixed(2))
    : freshCharges.totalRequiredWithBrokerage;

  // Compute net profit based on all affordable lots with the user's available margin
  const lotAfford = calculateAffordableLotsWithBrokerage(
    liveOptLtp,
    lotSz,
    compactCapCeiling,
    true,
    5,
    exchangeOrSymbol,
  );
  const liveEntryPossibleLots = isOptionSellingMode
    ? effectiveCapital > 0
      ? Math.floor(effectiveCapital / Math.max(1, shortMarginOneLot + freshCharges.roundTripCharges))
      : 1
    : botConfig.mode === 'UPSTOX_LIVE'
      ? calcEntryAffordableLots(liveOptLtp, lotSz, compactCapCeiling)
      : 0;
  const possibleLots = isOptionSellingMode
    ? Math.max(0, Math.min(3, liveEntryPossibleLots))
    : Math.max(
        lotAfford.affordableLots,
        liveEntryPossibleLots,
        cand.entryRequiredCash <= compactCapCeiling ? 1 : 0,
      );
  cand.possibleLots = isOptionSellingMode
    ? possibleLots
    : Math.max(1, Math.min(3, possibleLots));
  const multiLotCharges =
    cand.possibleLots > 1
      ? calculateTradeCharges(
          liveOptLtp,
          lotSz * cand.possibleLots,
          true,
          isOptionSellingMode ? liveOptLtp * 0.55 : liveOptLtp * freshTargetMult,
          exchangeOrSymbol,
        )
      : freshCharges;
  cand.estimatedBrokerage = multiLotCharges.roundTripCharges;
  cand.expectedNetProfit = isOptionSellingMode
    ? Number(
        (
          liveOptLtp * 0.45 * lotSz * Math.max(1, cand.possibleLots) -
          multiLotCharges.roundTripCharges
        ).toFixed(2),
      )
    : Number(
        (
          liveOptLtp * (freshTargetMult - 1) * lotSz * cand.possibleLots -
          multiLotCharges.roundTripCharges
        ).toFixed(2),
      );

  const minReqNetProfit = tierCfg.getMinReqNetProfit(
    cand.estimatedBrokerage,
    botConfig.minOptionProfitAmount,
  );
  const freshBrokerageDragPct =
    multiLotCharges.tradeValue > 0 ? multiLotCharges.roundTripCharges / multiLotCharges.tradeValue : 1;
  const entryCashCapCheck =
    botConfig.mode === 'UPSTOX_LIVE' ? cand.entryRequiredCash : cand.totalRequiredWithBrokerage;
  const capCeilingForCheck = isOptionSellingMode ? effectiveCapital : compactCapCeiling;

  // Pre-entry deep Greek, Orderbook & OI-Wall Traps
  const isIvCrushTrap = candIv > 48 && candDeltaAbs < 0.55;
  const isLiquidTopOfBookSnapshot =
    Boolean(cand.isTopOfBookOnly) &&
    Number(cand.volume || 0) >= 500000 &&
    Number(cand.bidAskSpreadPct ?? 0) <= 0.8;
  const minSellerWallRatio = isLiquidTopOfBookSnapshot ? 0.2 : 0.62;
  const isSellerWallTrap = candBidAskRatio > 0 && candBidAskRatio < minSellerWallRatio;
  const dailyThetaBleedRatio = liveOptLtp > 0 ? candThetaAbs / liveOptLtp : 0;
  const isExpiryDay0DTE = Boolean(
    expiryDate && String(expiryDate).slice(0, 10) === getTodayIstDateString(),
  );
  const maxAllowedThetaRatio = effectiveCapital >= 1250 ? 0.2 : 0.28;
  const isSevereThetaBleed = isExpiryDay0DTE
    ? (candDeltaAbs < 0.28 && dailyThetaBleedRatio > 3.5) || dailyThetaBleedRatio > 6.5
    : dailyThetaBleedRatio > maxAllowedThetaRatio && candDeltaAbs < 0.52;
  const rvolNow = Number(signal?.indicators?.rvol || 1);
  const candStrikePrice = Number(cand.strikePrice || 0);
  const isStrikeBeyondCallWall =
    isBullish &&
    callWallStrike > liveLtp &&
    candStrikePrice > callWallStrike &&
    rvolNow < 1.35;
  const isStrikeBeyondPutWall =
    !isBullish &&
    putWallStrike > 0 &&
    putWallStrike < liveLtp &&
    candStrikePrice < putWallStrike &&
    rvolNow < 1.35;
  const isPinnedAtCallWall =
    isBullish &&
    callWallStrike > liveLtp &&
    (callWallStrike - liveLtp) / (liveLtp || 1) <= 0.0022 &&
    rvolNow < 1.2;
  const isPinnedAtPutWall =
    !isBullish &&
    putWallStrike > 0 &&
    putWallStrike < liveLtp &&
    (liveLtp - putWallStrike) / (liveLtp || 1) <= 0.0022 &&
    rvolNow < 1.2;

  if (
    cand.expectedNetProfit < minReqNetProfit ||
    liveOptLtp < tierCfg.minLtp ||
    candDeltaAbs < tierCfg.minDelta ||
    freshBrokerageDragPct > tierCfg.maxBrokerageDragPct ||
    possibleLots < 1 ||
    isIvCrushTrap ||
    isSellerWallTrap ||
    isSevereThetaBleed ||
    isStrikeBeyondCallWall ||
    isStrikeBeyondPutWall ||
    isPinnedAtCallWall ||
    isPinnedAtPutWall ||
    (effectiveCapital > 0 && entryCashCapCheck > capCeilingForCheck)
  ) {
    candMomentumOk = false;
  }
  return candMomentumOk;
}
