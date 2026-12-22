// Capital-adaptive affordability filter for option chain rows.
import { botConfig } from '../../../state';
import {
  calculateTradeCharges,
  calculateAffordableLotsWithBrokerage,
  computeBoundedRunwayPoints,
} from '../../../../src/utils/indicators';
import { estimateShortOptionMarginPerLot } from '../../../lib/optionTradeRules';

import { getTodayIstDateString } from '../../../lib/upstoxHistory';

export interface AffordableRowsParams {
  allValidRows: any[];
  optType: 'CE' | 'PE';
  effectiveCapital: number;
  compactCapCeiling: number;
  lotSz: number;
  liveLtp: number;
  tierCfg: any;
  isSecondaryIdx: boolean;
  signal: any;
  isBullish: boolean;
  isOptionSellingMode?: boolean;
  exchangeOrSymbol?: string;
  callWallStrike?: number;
  putWallStrike?: number;
  expiryDate?: string;
  calcEntryAffordableLots: (ltpVal: number, lotSzVal: number, cashCap: number) => number;
}

/** Rows whose premium, liquidity and charge load fit the account's capital tier. */
export function selectAffordableRows({
  allValidRows,
  optType,
  effectiveCapital,
  compactCapCeiling,
  lotSz,
  liveLtp,
  tierCfg,
  isSecondaryIdx,
  signal,
  isBullish,
  isOptionSellingMode = false,
  exchangeOrSymbol = '',
  callWallStrike = 0,
  putWallStrike = 0,
  expiryDate = '',
  calcEntryAffordableLots,
}: AffordableRowsParams): any[] {
  const isExpiryDay0DTE = Boolean(expiryDate && String(expiryDate).slice(0, 10) === getTodayIstDateString());
  const rvolNow = Number(signal?.indicators?.rvol || 1);
  const affordableRows =
    effectiveCapital > 0
      ? allValidRows
          .filter((r: any) => {
            const optObj = optType === 'CE' ? r.call_options : r.put_options;
            const ltp = Number(optObj?.market_data?.ltp || 0);
            const absDelta = Math.abs(Number(optObj?.option_greeks?.delta ?? 0.35));
            const absGamma = Math.abs(Number(optObj?.option_greeks?.gamma ?? 0.0001));
            const absTheta = Math.abs(Number(optObj?.option_greeks?.theta ?? 0));
            const vol = Number(optObj?.market_data?.volume || 0);
            const oiVal = Number(optObj?.market_data?.oi || 0);
            const strikePriceNum = Number(r.strike_price || 0);
            const underlyingAtrVal = Number(signal?.institutionalQuantAnalysis?.atr14 || 18);
            const underlyingResVal = Number(
              signal?.institutionalQuantAnalysis?.nearestResistance ||
                liveLtp + underlyingAtrVal * 2.5,
            );
            const underlyingSupVal = Number(
              signal?.institutionalQuantAnalysis?.nearestSupport ||
                liveLtp - underlyingAtrVal * 2.5,
            );
            const runwayPoints = computeBoundedRunwayPoints({
              isBullish,
              atr14: underlyingAtrVal,
              currentLtp: liveLtp,
              nearestResistance: underlyingResVal,
              nearestSupport: underlyingSupVal,
            });
            const gammaGainPts =
              0.5 * absGamma * Math.pow(Math.min(runwayPoints, underlyingAtrVal * 3), 2);
            const expGainPts = Math.max(ltp * 0.25, runwayPoints * absDelta + gammaGainPts);
            const tMult = Math.max(1.25, (ltp + expGainPts) / (ltp || 1));
            const charges = calculateTradeCharges(
              ltp,
              lotSz,
              true,
              ltp * tMult,
              exchangeOrSymbol,
            );
            const shortMarginOneLot = isOptionSellingMode
              ? estimateShortOptionMarginPerLot(liveLtp, lotSz)
              : 0;
            const lotAfford = calculateAffordableLotsWithBrokerage(
              ltp,
              lotSz,
              compactCapCeiling,
              true,
              5,
              exchangeOrSymbol,
            );
            const liveEntryLots = isOptionSellingMode
              ? Math.floor(effectiveCapital / Math.max(1, shortMarginOneLot))
              : botConfig.mode === 'UPSTOX_LIVE'
                ? calcEntryAffordableLots(ltp, lotSz, compactCapCeiling)
                : 0;
            const entryCashNeeded = charges.tradeValue + charges.buyCharges + 3;
            const requiredCapForRow = isOptionSellingMode
              ? shortMarginOneLot + charges.roundTripCharges
              : botConfig.mode === 'UPSTOX_LIVE'
                ? entryCashNeeded
                : charges.totalRequiredWithBrokerage;
            const capLimit = isOptionSellingMode ? effectiveCapital : compactCapCeiling;
            const possibleLots = isOptionSellingMode
              ? Math.min(3, liveEntryLots)
              : Math.max(
                  lotAfford.affordableLots,
                  liveEntryLots,
                  requiredCapForRow <= capLimit ? 1 : 0,
                );
            const expNet = isOptionSellingMode
              ? ltp * 0.45 * lotSz * Math.max(1, possibleLots) - charges.roundTripCharges
              : ltp * (tMult - 1) * lotSz * Math.max(1, possibleLots) - charges.roundTripCharges;
            const strikeDistPct = Math.abs(Number(r.strike_price) - liveLtp) / liveLtp;
            const reqMinProfit = tierCfg.getMinReqNetProfit(
              charges.roundTripCharges,
              botConfig.minOptionProfitAmount,
            );
            const hasLiquidity =
              tierCfg.tier === 'STANDARD' || isSecondaryIdx || effectiveCapital < 300
                ? (vol >= tierCfg.minVolume || oiVal >= tierCfg.minOi) && vol > 0 && oiVal > 0
                : vol >= tierCfg.minVolume && oiVal >= tierCfg.minOi;
            const brokerageDragPct =
              charges.tradeValue > 0 ? charges.roundTripCharges / charges.tradeValue : 1;
            const thetaBleedRatio = ltp > 0 ? absTheta / ltp : 0;
            const maxThetaRatio = effectiveCapital >= 1250 ? 0.2 : 0.28;
            const isSevereTheta = isExpiryDay0DTE
              ? (absDelta < 0.28 && thetaBleedRatio > 3.5) || thetaBleedRatio > 6.5
              : thetaBleedRatio > maxThetaRatio && absDelta < 0.52;
            const isBeyondCallWall =
              isBullish &&
              optType === 'CE' &&
              callWallStrike > liveLtp &&
              strikePriceNum > callWallStrike &&
              rvolNow < 1.35;
            const isBeyondPutWall =
              !isBullish &&
              optType === 'PE' &&
              putWallStrike > 0 &&
              putWallStrike < liveLtp &&
              strikePriceNum < putWallStrike &&
              rvolNow < 1.35;
            return (
              ltp >= tierCfg.minLtp &&
              strikeDistPct <= tierCfg.maxStrikeDistPct &&
              brokerageDragPct <= tierCfg.maxBrokerageDragPct &&
              possibleLots >= 1 &&
              requiredCapForRow <= (isOptionSellingMode ? effectiveCapital : compactCapCeiling) &&
              absDelta >= tierCfg.minDelta &&
              !isSevereTheta &&
              !isBeyondCallWall &&
              !isBeyondPutWall &&
              hasLiquidity &&
              expNet >= reqMinProfit
            );
          })
          .sort((a: any, b: any) => {
            return (
              Math.abs(Number(a.strike_price) - liveLtp) -
              Math.abs(Number(b.strike_price) - liveLtp)
            );
          })
          .slice(0, 8)
      : [];
  return affordableRows;
}
