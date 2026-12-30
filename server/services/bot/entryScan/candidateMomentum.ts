// Per-candidate live option momentum check: quote refresh, 1-minute candle
// structure, dip-bounce setup, anti-churn lockout and flash-drop guard.
import { globalLiveQuotes, optionIntradayCandleCache, recentClosedStrikes } from '../../../state';
import { resilientFetch, resilientFetchJson } from '../../../lib/http';
import { evaluateOptionDipMomentum } from '../../../lib/optionTradeRules';
import { isQuotesRateLimited, markQuotesRateLimited } from '../../marketData';
import { STRIKE_LOCKOUT_MS, STRIKE_LOSS_LOCKOUT_MS } from '../antiChurn';
import { evaluateOptionEntrySetup } from './optionEntrySetup';
import { evaluateAntiChaseGuard } from './antiChaseGuard';

export interface CandidateMomentumParams {
  token: string;
  cand: any;
  enriched: any;
  liveLtp: number;
  isBullish: boolean;
  isOptionSellingMode: boolean;
  signal?: any;
}

export interface CandidateMomentumResult {
  liveOptLtp: number;
  momentumOk: boolean;
}

export async function evaluateCandidateMomentum(
  params: CandidateMomentumParams,
): Promise<CandidateMomentumResult> {
  const { token, cand, enriched, liveLtp, isBullish, isOptionSellingMode, signal } = params;

  let liveOptLtp = Number(globalLiveQuotes[cand.instrumentKey]?.last_price || cand.ltp);
  try {
    let qItem: any = null;
    if (!isQuotesRateLimited()) {
      const optQRes = await resilientFetch(
        `https://api.upstox.com/v2/market-quote/quotes?instrument_key=${encodeURIComponent(cand.instrumentKey)}`,
        {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/json',
            'Api-Version': '2.0',
          },
        },
        0,
        3500,
      );
      if (optQRes?.status === 429) {
        markQuotesRateLimited(15000);
      } else if (optQRes?.ok) {
        const optQJson: any = await optQRes.json().catch(() => null);
        qItem = optQJson?.data?.[cand.instrumentKey] || Object.values(optQJson?.data || {})[0];
      }
    }
    if (!qItem) {
      const ltpJson: any = await resilientFetchJson(
        `https://api.upstox.com/v2/market-quote/ltp?instrument_key=${encodeURIComponent(cand.instrumentKey)}`,
        {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/json',
            'Api-Version': '2.0',
          },
        },
        0,
        3000,
      );
      qItem = ltpJson?.data?.[cand.instrumentKey] || Object.values(ltpJson?.data || {})[0];
    }
    if (qItem?.last_price > 0) {
      liveOptLtp = Number(qItem.last_price);
      globalLiveQuotes[cand.instrumentKey] = {
        ...(globalLiveQuotes[cand.instrumentKey] || {}),
        ...qItem,
        _receivedAtMs: Date.now(),
      };
    }
    if (qItem) {
      const totalBuy = Number(qItem.total_buy_quantity ?? 0);
      const totalSell = Number(qItem.total_sell_quantity ?? 0);
      if (totalBuy > 0 && totalSell > 0) {
        cand.bidAskRatio = Number((totalBuy / totalSell).toFixed(2));
        cand.isTopOfBookOnly = false;
      }
      const bestBid = Number(qItem.depth?.buy?.[0]?.price ?? 0);
      const bestAsk = Number(qItem.depth?.sell?.[0]?.price ?? 0);
      if (bestBid > 0 && bestAsk > bestBid && liveOptLtp > 0) {
        cand.bidAskSpreadPct = Number((((bestAsk - bestBid) / liveOptLtp) * 100).toFixed(2));
      }
      if (Number(qItem.oi) > 0) cand.oi = Number(qItem.oi);
      if (Number(qItem.volume) > 0) cand.volume = Number(qItem.volume);
    }
  } catch {
    // Ignored
  }

  const chainSnapshotLtp = Number(cand.ltp || liveOptLtp);
  cand.ltp = liveOptLtp;

  let candMomentumOk = false;
  try {
    let optRawCandles: any[] = [];
    const cachedOptC = optionIntradayCandleCache[cand.instrumentKey];
    if (cachedOptC && Date.now() - cachedOptC.timestamp < 5000) {
      optRawCandles = cachedOptC.raw;
    } else {
      const optCJson: any = await resilientFetchJson(
        `https://api.upstox.com/v2/historical-candle/intraday/${encodeURIComponent(cand.instrumentKey)}/1minute`,
        {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/json',
            'Api-Version': '2.0',
          },
        },
        1,
        4000,
      );
      if (
        optCJson?.status === 'success' &&
        Array.isArray(optCJson?.data?.candles) &&
        optCJson.data.candles.length > 0
      ) {
        optRawCandles = optCJson.data.candles;
        optionIntradayCandleCache[cand.instrumentKey] = {
          timestamp: Date.now(),
          raw: optRawCandles,
        };
      }
    }

    if (optRawCandles.length >= 2) {
      // Upstox returns newest candle first at index 0, but /intraday/1minute often lags 1 bar
      // behind the current live minute. When c0's bar start is >= 65s old, c0 is already closed.
      const raw0 = optRawCandles[0];
      const raw0Ts = raw0?.[0] ? new Date(raw0[0]).getTime() : NaN;
      const isLaggingBar = Number.isFinite(raw0Ts) && Date.now() - raw0Ts >= 65_000;
      const c0 = isLaggingBar
        ? [
            new Date(raw0Ts + 60_000).toISOString(),
            Number(raw0[4] || liveOptLtp),
            Math.max(Number(raw0[4] || liveOptLtp), liveOptLtp),
            Math.min(Number(raw0[4] || liveOptLtp), liveOptLtp),
            liveOptLtp,
            Math.max(1, Number(raw0[5] || 1) * 0.25),
          ]
        : raw0;
      const c1 = isLaggingBar ? raw0 : optRawCandles[1]; // 1m ago
      const c2 = isLaggingBar ? optRawCandles[1] : optRawCandles[2] || c1; // 2m ago
      const optOpen0 = Number(c0[1] || liveOptLtp);
      const optHigh0 = Math.max(Number(c0[2] || liveOptLtp), liveOptLtp);
      const optLow0 = Math.min(Number(c0[3] || liveOptLtp), liveOptLtp);
      const optOpen1 = Number(c1[1] || liveOptLtp);
      const optHigh1 = Number(c1[2] || liveOptLtp);
      const optLow1 = Number(c1[3] || liveOptLtp);
      const optClose1 = Number(c1[4] || liveOptLtp);
      const optClose2 = Number(c2[4] || liveOptLtp);
      const optLow2 = Number(c2[3] || liveOptLtp);
      const recentOpt3mHigh = Math.max(optHigh0, optHigh1, Number(c2[2] || 0));
      // Evaluate across combined 2-candle window (c1 + c0) so a brand-new 1-minute candle with a ₹0.50 range never gets falsely rejected
      const combined2mHigh = Math.max(optHigh0, optHigh1);
      const combined2mLow = Math.min(optLow0, optLow1);
      const isFlatRangeBar = combined2mHigh - combined2mLow <= (liveOptLtp < 15 ? 0.05 : 0.15);
      const combined2mRange = Math.max(liveOptLtp < 6 ? 0.15 : 0.5, combined2mHigh - combined2mLow);
      const optClosePos = isFlatRangeBar ? 0.65 : (liveOptLtp - combined2mLow) / combined2mRange;
      const optUpperWickRatio = isFlatRangeBar
        ? 0.15
        : (combined2mHigh - liveOptLtp) / combined2mRange;

      // Compute Option 3-minute VWAP / Typical Price Floor
      const tp0 = (optHigh0 + optLow0 + liveOptLtp) / 3;
      const tp1 = (optHigh1 + optLow1 + optClose1) / 3;
      const tp2 = (Number(c2[2] || liveOptLtp) + optLow2 + optClose2) / 3;
      const v0 = Math.max(1, Number(c0[5] || 1));
      const v1 = Math.max(1, Number(c1[5] || 1));
      const v2 = Math.max(1, Number(c2[5] || 1));
      const optShortVwap = (tp0 * v0 + tp1 * v1 + tp2 * v2) / (v0 + v1 + v2);

      // Verify Underlying Index's current 1m/2m trend is moving in the trade direction
      const idxLastCandle = enriched[enriched.length - 1];
      const idxPrevCandle = enriched[enriched.length - 2] || idxLastCandle;
      const isUnderlying1mConfirmingNow = isBullish
        ? liveLtp >= idxLastCandle.open * 0.9997 || liveLtp >= idxPrevCandle.close * 0.9997
        : liveLtp <= idxLastCandle.open * 1.0003 || liveLtp <= idxPrevCandle.close * 1.0003;

      const singleMinuteSpikePct = optOpen0 > 0 ? ((liveOptLtp - optOpen0) / optOpen0) * 100 : 0;
      // Allow either current 1m candle rising OR holding firm after a strong green c1/c2 impulse
      const isOptionRisingNow =
        (liveOptLtp >= optOpen0 && liveOptLtp >= optClose1 * 0.99) ||
        (liveOptLtp >= optClose1 * 0.994 && optClose1 >= optOpen1) ||
        (liveOptLtp > optClose2 && liveOptLtp >= optOpen0 * 0.992);

      const setup = evaluateOptionEntrySetup({
        liveOptLtp,
        optLow0,
        optLow1,
        optLow2,
        optOpen0,
        optClose1,
        optClose2,
        optShortVwap,
        optClosePos,
        optUpperWickRatio,
        singleMinuteSpikePct,
        isFlatRangeBar,
        isOptionRisingNow,
        isUnderlyingConfirming: isUnderlying1mConfirmingNow,
      });
      const { optLowestBase } = setup;

      if (isOptionSellingMode) {
        if (
          isUnderlying1mConfirmingNow &&
          liveOptLtp <= optOpen0 * 1.005 &&
          liveOptLtp <= optClose1 * 1.005 &&
          liveOptLtp <= optShortVwap * 1.008
        ) {
          candMomentumOk = true;
        }
      } else {
        // STRICT ANTI-CHASE & ANTI-LOWER-HIGH ENTRY: Never bypass spike/wick limits just because 1m green tick fired!
        // Reject options that already surged vertically off their 3m low (e.g. Dec 22 NIFTY +15%–22%, SENSEX +5.5%–6.4% top chases).
        const baseSurgePct =
          optLowestBase > 0 ? ((liveOptLtp - optLowestBase) / optLowestBase) * 100 : 0;
        const maxBaseSurgePct = liveOptLtp < 15 ? 18.0 : liveOptLtp < 85 ? 10.0 : 5.5;
        const isExtendedVerticalSurge = baseSurgePct >= maxBaseSurgePct;
        // Also reject weak lower-high bounces on normal options (>=₹85) still sitting under a heavy rejection wick.
        const isLowerHighRejectionTrap =
          liveOptLtp >= 85 &&
          recentOpt3mHigh > 0 &&
          liveOptLtp < recentOpt3mHigh * 0.985 &&
          optUpperWickRatio > 0.25 &&
          liveOptLtp < optHigh1;
        const baseOk = setup.baseOk && !isLowerHighRejectionTrap && !isExtendedVerticalSurge;
        candMomentumOk =
          isLowerHighRejectionTrap || isExtendedVerticalSurge
            ? false
            : evaluateOptionDipMomentum({
                liveOptLtp,
                chainSnapshotLtp,
                optLowestBase,
                optOpen0,
                optShortVwap,
                optUpperWickRatio,
                singleMinuteSpikePct,
                isUnderlyingConfirming: isUnderlying1mConfirmingNow,
                isBaseMomentumOk: baseOk,
              });
      }
    } else if (optRawCandles.length === 1) {
      const c0 = optRawCandles[0];
      const optOpen0 = Number(c0[1] || liveOptLtp);
      const singleSpikePct = optOpen0 > 0 ? ((liveOptLtp - optOpen0) / optOpen0) * 100 : 0;
      const maxOneBarSpike = liveOptLtp < 15 ? 10.5 : liveOptLtp < 85 ? 3.2 : 2.2;
      if (
        isOptionSellingMode
          ? liveOptLtp <= optOpen0 * 1.005
          : liveOptLtp >= optOpen0 * 0.985 && singleSpikePct <= maxOneBarSpike
      ) {
        candMomentumOk = true;
      }
    } else if (optRawCandles.length === 0) {
      // Fallback for BSE / new contracts when Upstox 1m historical candles are empty or delayed
      const idxLastCandle = enriched[enriched.length - 1];
      const isUnderlying1mConfirmingNow = isBullish
        ? liveLtp >= idxLastCandle.open * 0.9997
        : liveLtp <= idxLastCandle.open * 1.0003;
      const maxBlindJumpMult = liveOptLtp < 15 ? 1.12 : liveOptLtp < 85 ? 1.04 : 1.025;
      if (
        isUnderlying1mConfirmingNow &&
        liveOptLtp >= chainSnapshotLtp * 0.98 &&
        (isOptionSellingMode || liveOptLtp <= chainSnapshotLtp * maxBlindJumpMult)
      ) {
        candMomentumOk = true;
      }
    }

    // Unified Anti-Chase Guard (applies across 0, 1, and 2+ candle paths for option buyers):
    if (!isOptionSellingMode && candMomentumOk) {
      const antiChase = evaluateAntiChaseGuard({
        liveOptLtp,
        chainSnapshotLtp,
        optRawCandles,
        underlyingCandles: enriched,
        underlyingLiveLtp: liveLtp,
        isBullish,
        underlyingRsi: Number(signal?.indicators?.rsi?.value || 0) || undefined,
        underlyingAtr: Number(signal?.institutionalQuantAnalysis?.atr14 || 0) || undefined,
        rvol: Number(signal?.indicators?.rvol || 1),
      });
      if (antiChase.blocked) {
        candMomentumOk = false;
        cand.antiChaseReason = antiChase.reason;
      }
    }
  } catch (optCandleErr) {
    console.error('Option 1m candle eval error:', optCandleErr);
  }

  // Post-Exit Strike Lockout & Prior-Peak Exhaustion Guard:
  const recentClosed = cand.instrumentKey ? recentClosedStrikes[cand.instrumentKey] : null;
  if (recentClosed) {
    const elapsedSinceExit = Date.now() - recentClosed.exitTime;
    const recentWasLoss =
      typeof recentClosed.netRealizedPnL === 'number'
        ? recentClosed.netRealizedPnL < 0
        : Number(recentClosed.sellPrice || 0) < Number(recentClosed.buyPrice || 0);
    const lockoutWindow = recentWasLoss ? STRIKE_LOSS_LOCKOUT_MS : STRIKE_LOCKOUT_MS;
    if (elapsedSinceExit < lockoutWindow) {
      candMomentumOk = false;
    }
    if (
      !recentWasLoss &&
      Number(recentClosed.highestLTP || 0) > 0 &&
      liveOptLtp <= Number(recentClosed.highestLTP) * 1.02
    ) {
      candMomentumOk = false;
    }
  }
  // Protect against sudden flash drops (>12% below option chain snapshot) & wide illiquid bid-ask spreads!
  if (chainSnapshotLtp > 0 && liveOptLtp < chainSnapshotLtp * 0.88) {
    candMomentumOk = false;
  }
  if (!isOptionSellingMode && liveOptLtp >= 15 && Number(cand.bidAskSpreadPct || 0) > 4.5) {
    candMomentumOk = false;
  }

  return { liveOptLtp, momentumOk: candMomentumOk };
}
