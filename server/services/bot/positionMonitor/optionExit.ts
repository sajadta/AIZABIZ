// Option-position exit engine: live option candle tracking, peak-lock trailing stops,
// theta-decay exits and paper/live square-off execution for long option positions.
import {
  botConfig,
  botLogs,
  paperPositions,
  globalLiveQuotes,
  optionIntradayCandleCache,
  optionChainCache,
  pendingClosedPositions,
  recentClosedStrikes,
  setLastTradeExitTime,
} from '../../../state';
import { resilientFetchJson } from '../../../lib/http';
import { sendTelegramNotification } from '../../notifications';
import { calculateTradeCharges } from '../../../../src/utils/indicators';
import { fetchLiveUpstoxCharges } from '../../../lib/charges';
import { getUnderlyingOptionInstrumentKey, getNextExpiry, resolveRealOptionContractMetadata } from '../../../lib/instruments';
import { computeChainOiMetrics } from '../entryScan/chainMetrics';
import { decideOptionExit } from './optionExit/decideExit';
import type { LiveChainOptionMetrics } from './optionExit/liveParameterAnalysis';
import { closePaperOptionPosition } from './optionExit/closePaperOptionPosition';
import { executeLiveOptionExit } from './optionExit/executeLiveOptionExit';
import { formatIstTimeString } from '../../../lib/history/timeUtils';

const recentLiveExitOrderMs: Record<string, number> = {};

export interface OptionExitContext {
  token: string;
  isEodSquareOff: boolean;
  isBtstHoldRecommended: boolean;
  quoteObj: any;
  latestUnderlyingSig: any;
  activePositions: any[];
  liveQuotesMap?: Record<string, any>;
}

export async function monitorOptionPosition(
  pos: any,
  {
    token,
    isEodSquareOff,
    isBtstHoldRecommended,
    quoteObj,
    latestUnderlyingSig,
    activePositions,
    liveQuotesMap,
  }: OptionExitContext,
): Promise<void> {
  const openedMs =
    Number(pos.openedAtMs || 0) ||
    (String(pos.id || '').startsWith('POS') ? Number(String(pos.id).replace(/\D+/g, '')) : 0);

  // Fetch 1-minute candles of this active option contract FIRST (cached 2.5s)
  // so that if quotes/ltp ever had a network hiccup, c0[4] (latest 1m close) and c[2] (post-entry 1m high)
  // IMMEDIATELY update pos.currentLTP and pos.highestLTP!
  let optCandlesActive: any[] = [];

  if (token && pos.instrumentKey) {
    try {
      const cachedOpt = optionIntradayCandleCache[pos.instrumentKey];
      if (cachedOpt && Date.now() - cachedOpt.timestamp < 2500) {
        optCandlesActive = cachedOpt.raw;
      } else {
        const cJson: any = await resilientFetchJson(
          `https://api.upstox.com/v2/historical-candle/intraday/${encodeURIComponent(pos.instrumentKey)}/1minute`,
          {
            headers: {
              Authorization: `Bearer ${token}`,
              Accept: 'application/json',
              'Api-Version': '2.0',
            },
          },
          1,
          3500,
        );
        if (
          cJson?.status === 'success' &&
          Array.isArray(cJson?.data?.candles) &&
          cJson.data.candles.length > 0
        ) {
          optCandlesActive = cJson.data.candles;
          optionIntradayCandleCache[pos.instrumentKey] = {
            timestamp: Date.now(),
            raw: optCandlesActive,
          };
        } else if (cachedOpt?.raw?.length > 0) {
          optCandlesActive = cachedOpt.raw;
        }
      }

      if (optCandlesActive.length > 0) {
        const c0 = optCandlesActive[0];
        const candleLatestClose = Number(c0?.[4] || 0);
        const candleLatestLow = Number(c0?.[3] || candleLatestClose);
        const c0TimeMs = new Date(c0?.[0]).getTime();
        // Synchronize from 1m candle ONLY as fallback when live market quote LTP is missing or zero,
        // so a 10–40s stale historical candle close never overwrites a live quote bounce and triggers a phantom SL!
        if (
          candleLatestClose > 0 &&
          candleLatestClose < pos.buyPrice * 50 &&
          (!quoteObj || Number(quoteObj.last_price) <= 0)
        ) {
          pos.currentLTP = candleLatestClose;
          const isShortPos = pos.type === 'SELL' || pos.transactionType === 'SELL';
          pos.pnl = Number(
            (
              (isShortPos ? pos.buyPrice - pos.currentLTP : pos.currentLTP - pos.buyPrice) *
              pos.quantity
            ).toFixed(2),
          );
        }
        // Capture true post-entry 1m candle highs ONLY from candles strictly starting after entry timestamp
        // (never pull in pre-entry spike highs from the entry minute before entry fill!).
        for (const c of optCandlesActive.slice(0, 15)) {
          const cTimeMs = new Date(c[0]).getTime();
          const cHigh = Number(c[2] || 0);
          if (cHigh > 0 && cHigh < pos.buyPrice * 50 && openedMs > 0 && cTimeMs > openedMs) {
            pos.highestLTP = Math.max(pos.highestLTP || pos.buyPrice, cHigh);
          }
        }
      }
    } catch {
      // Ignored
    }
  }

  if (!pos.buyPrice || pos.buyPrice <= 0) {
    return;
  }

  const ltp = Number(pos.currentLTP || pos.buyPrice);
  pos.highestLTP = Math.max(pos.highestLTP || pos.buyPrice, ltp);

  // Keep Greeks (Delta, Gamma, Theta, IV), OI Change, and OI Walls LIVE during the rally
  // and before exit — even after the underlying signal turns HOLD (when selectOptionStrike stops running)
  // or for manually entered option trades that did not record expiryDate on entry.
  if (token && pos.instrumentKey) {
    if (!pos.underlyingInstrumentKey && pos.symbol) {
      const inferredUnderlying = getUnderlyingOptionInstrumentKey(String(pos.symbol || ''));
      if (inferredUnderlying) pos.underlyingInstrumentKey = inferredUnderlying;
    }
    if (!pos.expiryDate && pos.symbol) {
      const meta = await resolveRealOptionContractMetadata(
        String(pos.symbol),
        token,
        pos.instrumentKey,
      ).catch(() => null);
      if (meta?.expiryDate) {
        pos.expiryDate = meta.expiryDate;
      } else {
        pos.expiryDate = getNextExpiry(String(pos.symbol));
      }
      if (meta?.underlyingInstrumentKey && !pos.underlyingInstrumentKey) {
        pos.underlyingInstrumentKey = meta.underlyingInstrumentKey;
      }
    }
    const chainUnderlyingKey =
      pos.underlyingInstrumentKey || getUnderlyingOptionInstrumentKey(String(pos.symbol || ''));
    const chainCacheKey =
      chainUnderlyingKey && pos.expiryDate ? `${chainUnderlyingKey}_${pos.expiryDate}` : '';
    const cachedChain = chainCacheKey ? optionChainCache[chainCacheKey] : undefined;
    if (chainCacheKey && (!cachedChain || Date.now() - (cachedChain.timestamp || 0) > 3_000)) {
      try {
        const chJson: any = await resilientFetchJson(
          `https://api.upstox.com/v2/option/chain?instrument_key=${encodeURIComponent(chainUnderlyingKey)}&expiry_date=${encodeURIComponent(String(pos.expiryDate).slice(0, 10))}`,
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
        if (chJson?.data && Array.isArray(chJson.data) && chJson.data.length > 0) {
          optionChainCache[chainCacheKey] = {
            timestamp: Date.now(),
            data: chJson,
          };
        }
      } catch {
        // Keep previous cache on transient error
      }
    }
  }

  const liveChainMetrics = extractLiveChainMetricsForPosition(
    pos,
    quoteObj,
    latestUnderlyingSig,
    liveQuotesMap,
  );

  const { shouldSell, sellReason, dynamicStopLossPrice, qty, posProdCode, posTrackerKey } =
    await decideOptionExit({
      pos,
      isEodSquareOff,
      isBtstHoldRecommended,
      latestUnderlyingSig,
      openedMs,
      optCandlesActive,
      liveChainMetrics,
    });

  if (shouldSell) {
    const isLiveModeExit =
      !(pos.mode === 'PAPER_TRADING' || paperPositions.some((p) => p.id === pos.id)) &&
      botConfig.mode === 'UPSTOX_LIVE';
    const exitMutexKey = posTrackerKey || `${pos.instrumentKey || pos.symbol}|${posProdCode}`;
    if (
      isLiveModeExit &&
      exitMutexKey &&
      (Date.now() - (recentLiveExitOrderMs[exitMutexKey] || 0) < 30000 ||
        Date.now() - (pendingClosedPositions[exitMutexKey] || 0) < 20000)
    ) {
      return;
    }
    // In Paper Mode, honour exchange SL trigger price; in UPSTOX_LIVE, record conservative live LTP (never inflate above live market!)
    const finalExecExitPrice =
      !isLiveModeExit && ltp <= dynamicStopLossPrice && dynamicStopLossPrice > 0
        ? Number(Math.max(ltp, dynamicStopLossPrice).toFixed(2))
        : Number(ltp.toFixed(2));
    const finalGrossPnL = Number(((finalExecExitPrice - pos.buyPrice) * qty).toFixed(2));
    let finalBrokerage = calculateTradeCharges(
      pos.buyPrice,
      qty,
      true,
      finalExecExitPrice,
      pos.instrumentKey || pos.symbol,
    ).roundTripCharges;
    try {
      const liveExitCharges = await fetchLiveUpstoxCharges(
        pos.instrumentKey || pos.symbol,
        qty,
        pos.buyPrice,
        finalExecExitPrice,
        pos.product || pos.productType || 'D',
      );
      if (liveExitCharges && liveExitCharges.totalRoundTrip > 0) {
        finalBrokerage = liveExitCharges.totalRoundTrip;
      }
    } catch {
      // Ignored
    }
    const finalNetPnL = Number((finalGrossPnL - finalBrokerage).toFixed(2));
    const finalPnlPercent =
      pos.buyPrice > 0 ? ((finalExecExitPrice - pos.buyPrice) / pos.buyPrice) * 100 : 0;
    const syncedSellReason = syncExitReasonNetPnl(sellReason, finalNetPnL, finalPnlPercent);

    const isPaperExit =
      pos.mode === 'PAPER_TRADING' || paperPositions.some((p) => p.id === pos.id);
    let exitSucceeded = false;

    if (isPaperExit) {
      closePaperOptionPosition({
        pos,
        finalExecExitPrice,
        finalGrossPnL,
        finalBrokerage,
        finalNetPnL,
        sellReason: syncedSellReason,
      });
      exitSucceeded = true;
    } else if (botConfig.mode === 'UPSTOX_LIVE' && token) {
      exitSucceeded = await executeLiveOptionExit({
        pos,
        token,
        posProdCode,
        exitMutexKey,
        activePositions,
        finalExecExitPrice,
        finalGrossPnL,
        finalBrokerage,
        finalNetPnL,
        sellReason: syncedSellReason,
        recentLiveExitOrderMs,
      });
    }

    if (!exitSucceeded) {
      return;
    }

    setLastTradeExitTime(Date.now());
    if (pos.instrumentKey) {
      recentClosedStrikes[pos.instrumentKey] = {
        exitTime: Date.now(),
        highestLTP: Math.max(pos.highestLTP || pos.buyPrice, finalExecExitPrice),
        buyPrice: pos.buyPrice,
        sellPrice: finalExecExitPrice,
        netRealizedPnL: finalNetPnL,
      };
    }
    botLogs.unshift({
      id: Date.now().toString(),
      time: formatIstTimeString(),
      message: syncedSellReason,
      type: finalNetPnL >= 0 ? 'SUCCESS' : 'ERROR',
    });
    if (botLogs.length > 200) botLogs.length = 200;

    // Send Telegram exit notification strictly after confirmed exit
    sendTelegramNotification(
      `${finalNetPnL >= 0 ? '🎉 <b>PROFIT LOCKED & POSITION EXITED</b>' : '⚠️ <b>STOP-LOSS EXIT TRIGGERED</b>'}\n\n` +
        `📊 <b>Symbol:</b> <code>${pos.symbol}</code>\n` +
        `💵 <b>Gross PnL:</b> ${finalGrossPnL >= 0 ? '+' : ''}₹${finalGrossPnL.toFixed(2)} | <b>Net PnL:</b> ${finalNetPnL >= 0 ? '+' : ''}₹${finalNetPnL.toFixed(2)} (${finalPnlPercent.toFixed(2)}%)\n` +
        `🛡️ <b>Exit Reason:</b> ${syncedSellReason}\n` +
        `⏰ <b>Time:</b> ${new Date().toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata' })} IST`,
    ).catch(() => {
      /* ignore */
    });
  }
}

/** Keeps the rupee net-profit figure printed inside exitReason aligned with exact exit brokerage. */
export function syncExitReasonNetPnl(
  reason: string,
  finalNetPnL: number,
  finalPnlPercent: number,
): string {
  if (!reason) return reason;
  const sign = finalNetPnL >= 0 ? '+' : '-';
  const absNet = Math.abs(finalNetPnL).toFixed(2);
  const pctSign = finalPnlPercent >= 0 ? '+' : '';
  let updated = reason
    .replace(
      /Secured\s+[+-]?₹[+-]?[\d.,]+\s+NET PROFIT\s*\([+-]?[\d.]+%\)/,
      `Secured ${sign}₹${absNet} NET PROFIT (${pctSign}${finalPnlPercent.toFixed(1)}%)`,
    )
    .replace(
      /Captured peak profit\s*\([+-]?₹[+-]?[\d.,]+\)/,
      `Captured peak profit (${sign}₹${absNet})`,
    )
    .replace(
      /Secured\s+[+-]?₹[+-]?[\d.,]+\s+net profit/,
      `Secured ${sign}₹${absNet} net profit`,
    )
    .replace(
      /Cut early at Net\s+[+-]?₹[+-]?[\d.,]+/,
      `Cut early at Net ${sign}₹${absNet}`,
    );
  if (finalNetPnL >= 0 && updated.startsWith('[SMART STOP HIT]')) {
    updated = `[BREAKEVEN PROFIT LOCK] Exited at brokerage-protected Stop-Loss (${pctSign}${finalPnlPercent.toFixed(2)}%). Secured +₹${absNet} net profit after brokerage!`;
  }
  return updated;
}

export function resolveUnderlyingSpotLtp(
  underlyingKey: string,
  latestUnderlyingSig: any,
  liveQuotesMap?: Record<string, any>,
): number {
  const quoteLtp =
    Number(liveQuotesMap?.[underlyingKey]?.last_price || 0) ||
    Number(globalLiveQuotes?.[underlyingKey]?.last_price || 0);
  if (quoteLtp > 0) return quoteLtp;

  const recSpot = Number(latestUnderlyingSig?.recommendedOptionStrike?.underlyingSpot || 0);
  if (recSpot > 0) return recSpot;

  const quantSpot = Number(latestUnderlyingSig?.institutionalQuantAnalysis?.underlyingSpotLtp || 0);
  if (quantSpot > 0) return quantSpot;

  // Never read signal.price when the signal was re-analyzed onto an option contract (signal.price === optEntry)
  const isOptionSignal =
    Boolean(latestUnderlyingSig?.recommendedOptionStrike) ||
    (latestUnderlyingSig?.instrumentKey &&
      underlyingKey &&
      latestUnderlyingSig.instrumentKey !== underlyingKey);
  if (!isOptionSignal && Number(latestUnderlyingSig?.price || 0) > 0) {
    return Number(latestUnderlyingSig.price);
  }
  return 0;
}

export function extractLiveChainMetricsForPosition(
  pos: any,
  quoteObj: any,
  latestUnderlyingSig: any,
  liveQuotesMap?: Record<string, any>,
): LiveChainOptionMetrics | undefined {
  const underlyingKey =
    pos.underlyingInstrumentKey || getUnderlyingOptionInstrumentKey(String(pos.symbol || ''));
  const underlyingLtp = resolveUnderlyingSpotLtp(underlyingKey, latestUnderlyingSig, liveQuotesMap);
  const isCall = /\bCE\b|CE$/i.test(String(pos.symbol || '').trim());

  let matchedRows: any[] | null = null;
  let matchedRow: any = null;

  const preferredKey = pos.expiryDate && underlyingKey ? `${underlyingKey}_${pos.expiryDate}` : '';
  const candidateEntries: Array<[string, { timestamp: number; data: any }]> = [];
  if (preferredKey && optionChainCache[preferredKey]) {
    candidateEntries.push([preferredKey, optionChainCache[preferredKey]]);
  }
  for (const [k, entry] of Object.entries(optionChainCache)) {
    if (k !== preferredKey && (!underlyingKey || k.startsWith(`${underlyingKey}_`))) {
      candidateEntries.push([k, entry]);
    }
  }
  candidateEntries.sort((a, b) => (b[1]?.timestamp || 0) - (a[1]?.timestamp || 0));

  for (const [, entry] of candidateEntries) {
    const rows = entry?.data?.data;
    if (!Array.isArray(rows) || rows.length === 0) continue;
    const hit = rows.find(
      (r: any) =>
        (pos.instrumentKey &&
          (r?.call_options?.instrument_key === pos.instrumentKey ||
            r?.put_options?.instrument_key === pos.instrumentKey)) ||
        (pos.symbol &&
          (r?.call_options?.trading_symbol === pos.symbol ||
            r?.put_options?.trading_symbol === pos.symbol)),
    );
    if (hit) {
      matchedRows = rows;
      matchedRow = hit;
      break;
    }
  }

  const metrics: LiveChainOptionMetrics = {};
  if (underlyingLtp > 0) {
    metrics.underlyingLtp = underlyingLtp;
  }

  if (matchedRows && matchedRow) {
    const optObj = isCall ? matchedRow.call_options : matchedRow.put_options;
    if (optObj?.option_greeks) {
      if (optObj.option_greeks.delta !== undefined) metrics.delta = Number(optObj.option_greeks.delta);
      if (optObj.option_greeks.gamma !== undefined) metrics.gamma = Number(optObj.option_greeks.gamma);
      if (optObj.option_greeks.theta !== undefined) metrics.theta = Number(optObj.option_greeks.theta);
      if (optObj.option_greeks.iv !== undefined) metrics.iv = Number(optObj.option_greeks.iv);
    }
    if (optObj?.market_data) {
      const md = optObj.market_data;
      if (md.oi !== undefined) metrics.oi = Number(md.oi);
      if (md.oi_change !== undefined) {
        metrics.oiChange = Number(md.oi_change);
      } else if (md.oi !== undefined && md.prev_oi !== undefined) {
        metrics.oiChange = Number(md.oi) - Number(md.prev_oi);
      }
      if (md.volume !== undefined) metrics.volume = Number(md.volume);
      const bq = Number(md.bid_qty || 0);
      const aq = Number(md.ask_qty || 0);
      if (bq > 0 && aq > 0) {
        metrics.bidAskRatio = Number((bq / aq).toFixed(2));
      }
    }
    if (underlyingLtp > 0) {
      const walls = computeChainOiMetrics(matchedRows, underlyingLtp);
      if (walls.callWallStrike > 0) metrics.callWallStrike = walls.callWallStrike;
      if (walls.putWallStrike > 0) metrics.putWallStrike = walls.putWallStrike;
    }
  }

  if (quoteObj) {
    if (Number(quoteObj.oi) > 0) metrics.oi = Number(quoteObj.oi);
    if (Number(quoteObj.volume) > 0) metrics.volume = Number(quoteObj.volume);
    const totalBuy = Number(
      quoteObj.total_buy_quantity ?? quoteObj.depth?.buy?.[0]?.quantity ?? 0,
    );
    const totalSell = Number(
      quoteObj.total_sell_quantity ?? quoteObj.depth?.sell?.[0]?.quantity ?? 0,
    );
    if (totalBuy > 0 && totalSell > 0) {
      metrics.bidAskRatio = Number((totalBuy / totalSell).toFixed(2));
    }
  }

  return Object.keys(metrics).length > 0 ? metrics : undefined;
}

