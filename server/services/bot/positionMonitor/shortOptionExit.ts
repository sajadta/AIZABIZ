// Option-selling (short CE / short PE / straddle & strangle) theta-decay engine:
// tracks the lowest premium, locks a trailing buy-back stop and squares off when the
// decay target or the capped stop is reached.
import {
  botConfig,
  botLogs,
  paperOrders,
  paperPositions,
  paperTradeHistory,
  livePositionStateTracker,
  pendingClosedPositions,
  recentClosedStrikes,
  setLastTradeExitTime,
  setCachedUpstoxLivePositions,
} from '../../../state';
import { calculateTradeCharges } from '../../../../src/utils/indicators';
import { invalidateCachedLiveDayOrders } from '../../../lib/upstoxHistory';
import { placeUpstoxOrderIpv4 } from '../../upstoxTransport';
import { sendTelegramNotification } from '../../notifications';
import { savePostgresDb } from '../../persistence';
import { recordClosedTradeToHistory } from '../../tradeHistoryArchive';
import { formatIstTimeString } from '../../../lib/history/timeUtils';

interface ShortOptionContext {
  token: string;
  isEodSquareOff: boolean;
  isBtstHoldRecommended: boolean;
}

// Match both spaced ("NIFTY 25000 CE") and compact Upstox ("NIFTY2531325000CE") symbols without matching "RELIANCE".
const OPTION_SYMBOL_RE = /(?:\b|\d)(CE|PE)(?:\b|$)/i;

export const isShortOptionPosition = (pos: any): boolean =>
  (pos.type === 'SELL' || pos.transactionType === 'SELL') &&
  (OPTION_SYMBOL_RE.test(String(pos.symbol || '')) || Boolean(pos.isOption));

// Returns true once the position has been squared off.
export async function handleShortOptionExit(
  pos: any,
  { token, isEodSquareOff, isBtstHoldRecommended }: ShortOptionContext,
): Promise<boolean> {
  if (!isShortOptionPosition(pos)) return false;

  const ltpShort = Number(pos.currentLTP || pos.buyPrice);
  pos.lowestLTP = Math.min(pos.lowestLTP || pos.buyPrice, ltpShort);
  const qtyShort = Math.max(1, Number(pos.quantity || 1));
  const shortGrossPnL = (pos.buyPrice - ltpShort) * qtyShort;
  const shortCharges = calculateTradeCharges(
    pos.buyPrice,
    qtyShort,
    true,
    ltpShort,
    pos.instrumentKey || pos.symbol,
  );
  const shortNetPnL = shortGrossPnL - shortCharges.roundTripCharges;
  const peakShortGross = (pos.buyPrice - (pos.lowestLTP || ltpShort)) * qtyShort;
  const peakShortNet = peakShortGross - shortCharges.roundTripCharges;
  pos.highestPnl = Math.max(pos.highestPnl || 0, shortGrossPnL, peakShortGross);
  pos.highestNetPnl = Math.max(pos.highestNetPnl || 0, shortNetPnL, peakShortNet);

  // For Option Selling: Profit increases as Option Premium decays toward ₹0!
  // 100% dynamic scaling from position premium value & brokerage (zero fixed rupee numbers).
  const shortNotional = Math.max(1, pos.buyPrice * qtyShort);
  const maxShortLossCap = Math.round(
    Math.max(shortCharges.roundTripCharges * 4, shortNotional * 0.05),
  );
  const staticShortStopPrice = Math.min(
    pos.buyPrice * 1.15,
    pos.buyPrice + maxShortLossCap / qtyShort,
  );
  const breakEvenShortPrice = pos.buyPrice - (shortCharges.roundTripCharges * 1.3) / qtyShort;
  const shortCostLockTrigger = Math.max(shortCharges.roundTripCharges * 2.2, maxShortLossCap * 0.4);
  const shortProfitLockTrigger = Math.max(
    shortCharges.roundTripCharges * 3.5,
    maxShortLossCap * 0.85,
  );
  const shortTightLockTrigger = maxShortLossCap * 1.8;
  let dynamicShortStopPrice = staticShortStopPrice;
  if (pos.highestNetPnl >= shortProfitLockTrigger) {
    const lockRatio = pos.highestNetPnl >= shortTightLockTrigger ? 0.85 : 0.72;
    dynamicShortStopPrice = Math.min(
      breakEvenShortPrice,
      pos.buyPrice - (pos.buyPrice - (pos.lowestLTP || ltpShort)) * lockRatio,
    );
  } else if (pos.highestNetPnl >= shortCostLockTrigger) {
    dynamicShortStopPrice = breakEvenShortPrice;
  }
  const prevShortStop = Number(pos.lockedStopLossPrice || staticShortStopPrice);
  dynamicShortStopPrice = Number(Math.min(prevShortStop, dynamicShortStopPrice).toFixed(2));
  pos.lockedStopLossPrice = dynamicShortStopPrice;
  pos.stopLoss = dynamicShortStopPrice;
  const shortTargetPrice = Number(Math.max(0.05, pos.buyPrice * 0.55).toFixed(2));
  pos.target = shortTargetPrice;
  const isDecayTargetHit = ltpShort <= shortTargetPrice && ltpShort < pos.buyPrice && shortNetPnL > 0;

  pos.liveTrajectoryRadar = {
    nextMomentState:
      ltpShort >= dynamicShortStopPrice
        ? 'REVERSING_EXIT'
        : ltpShort <= shortTargetPrice * 1.05
          ? 'PEAK_EXHAUSTION'
          : 'ACCELERATING_UP',
    nextMomentLabel: `Option Selling (Theta Decay Active) — Target Decay ₹${shortTargetPrice} | Stop-Loss Cap ₹${dynamicShortStopPrice}`,
    nextMomentLabelMl: `ഓപ്ഷൻ സെല്ലിംഗ് (Theta Time Decay അനുകൂലം) — പ്രീമിയം കുറയുമ്പോൾ ലാഭം കൂടുന്നു (Target ₹${shortTargetPrice} | Auto SL ₹${dynamicShortStopPrice})`,
    holdOrExitVerdict: `SHORT THETA DECAY (Target ₹${shortTargetPrice} | SL ₹${dynamicShortStopPrice})`,
    holdOrExitVerdictMl: `തീറ്റ ഡികെയ് ലാഭം ലോക്ക് ചെയ്യുന്നു (Target ₹${shortTargetPrice} | SL ₹${dynamicShortStopPrice})`,
    dynamicStopLossPrice: dynamicShortStopPrice,
    dynamicTargetPrice: shortTargetPrice,
    protectedNetFloor:
      pos.highestNetPnl >= shortCostLockTrigger
        ? Math.round(
            (pos.buyPrice - dynamicShortStopPrice) * qtyShort - shortCharges.roundTripCharges,
          )
        : -maxShortLossCap,
    forecastedMaxOptionPrice: shortTargetPrice,
    option1mTrendIntact: ltpShort <= pos.buyPrice,
    underlyingAligned: true,
    updatedAt: new Date().toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata' }),
  };

  if (
    (isEodSquareOff && !isBtstHoldRecommended) ||
    ltpShort >= dynamicShortStopPrice ||
    isDecayTargetHit
  ) {
    const isPaperShort = pos.mode === 'PAPER_TRADING' || paperPositions.some((p) => p.id === pos.id);
    const exitPx =
      isPaperShort && ltpShort >= dynamicShortStopPrice && dynamicShortStopPrice > 0
        ? Number(Math.min(ltpShort, dynamicShortStopPrice).toFixed(2))
        : Number(ltpShort.toFixed(2));
    const exitCharges = calculateTradeCharges(exitPx, qtyShort, true, pos.buyPrice, pos.instrumentKey || pos.symbol);
    const finalGross = Number(((pos.buyPrice - exitPx) * qtyShort).toFixed(2));
    const finalNet = Number((finalGross - exitCharges.roundTripCharges).toFixed(2));
    const formattedSignedNet = `${finalNet >= 0 ? '+' : '-'}₹${Math.abs(finalNet).toFixed(2)}`;

    const shortExitReason =
      isDecayTargetHit && finalNet > 0
        ? `[OPTION SELLING THETA TARGET HIT] ${pos.symbol} decayed from ₹${pos.buyPrice} to ₹${exitPx} -> Locked ${formattedSignedNet} Net Profit!`
        : finalNet >= 0
          ? `[OPTION SELLING TRAILING SL LOCKED] ${pos.symbol} exited at ₹${exitPx} -> Locked ${formattedSignedNet} Net Profit!`
          : `[OPTION SELLING STOP-LOSS CAP] ${pos.symbol} rose to ₹${exitPx} (SL ₹${dynamicShortStopPrice}) -> Net ${formattedSignedNet} (Capped loss early!)`;

    let exitSucceeded = false;

    if (isPaperShort) {
      const closedShort = paperPositions.find((p) => p.id === pos.id);
      const targetPosId = closedShort?.id || pos.id;
      const alreadyClosedInRecords =
        Boolean(targetPosId) &&
        (paperOrders.some(
          (o) =>
            o.positionId === targetPosId &&
            (o.transactionType === 'BUY' || o.type === 'BUY') &&
            (o.mode === 'PAPER_TRADING' || !o.mode),
        ) ||
          paperTradeHistory.some((t) => t.id === targetPosId));
      if (!closedShort && alreadyClosedInRecords) {
        return false;
      }
      if (closedShort) {
        closedShort.type = 'SELL';
        closedShort.sellPrice = exitPx;
        closedShort.currentLTP = exitPx;
        closedShort.realizedPnL = finalGross;
        closedShort.brokerageCharges = exitCharges.roundTripCharges;
        closedShort.netRealizedPnL = finalNet;
        closedShort.exitReason = shortExitReason;
        closedShort.closeTime = new Date().toISOString();
        closedShort.mode = 'PAPER_TRADING';
        recordClosedTradeToHistory(paperTradeHistory, closedShort);
      }
      paperOrders.unshift({
        id: 'ORD' + Date.now(),
        orderId: 'PAP_' + Date.now().toString().slice(-6),
        positionId: targetPosId,
        symbol: pos.symbol,
        instrumentKey: pos.instrumentKey,
        transactionType: 'BUY',
        type: 'BUY',
        orderType: 'MARKET',
        productType: pos.productType || 'INTRADAY',
        quantity: qtyShort,
        buyPrice: pos.buyPrice,
        sellPrice: exitPx,
        price: exitPx,
        executedPrice: exitPx,
        realizedPnL: finalGross,
        brokerageCharges: exitCharges.roundTripCharges,
        netRealizedPnL: finalNet,
        status: 'COMPLETE',
        timestamp: formatIstTimeString(),
        time: new Date().toISOString(),
        mode: 'PAPER_TRADING',
        isOption: true,
      });
      const matchingSellOrder = paperOrders.find(
        (o) =>
          (o.mode === 'PAPER_TRADING' || !o.mode) &&
          (o.transactionType === 'SELL' || o.type === 'SELL') &&
          (o.positionId === targetPosId ||
            (!o.positionId && o.symbol === pos.symbol && !o.sellPrice)),
      );
      if (matchingSellOrder) {
        matchingSellOrder.positionId = targetPosId;
        matchingSellOrder.sellPrice = exitPx;
        matchingSellOrder.realizedPnL = finalGross;
        matchingSellOrder.brokerageCharges = exitCharges.roundTripCharges;
        matchingSellOrder.netRealizedPnL = finalNet;
      }
      if (paperOrders.length > 200) paperOrders.length = 200;
      const shortProd = pos.product || (pos.productType === 'INTRADAY' ? 'I' : 'D');
      const shortTrackerKey = `${pos.instrumentKey || pos.id}|${shortProd}`;
      delete livePositionStateTracker[shortTrackerKey];
      if (pos.instrumentKey) delete livePositionStateTracker[pos.instrumentKey];
      if (pos.id) delete livePositionStateTracker[pos.id];
      paperPositions.splice(
        0,
        paperPositions.length,
        ...paperPositions.filter((p) => p.id !== pos.id),
      );
      savePostgresDb().catch(() => {
        /* ignore */
      });
      exitSucceeded = true;
    } else if (botConfig.mode === 'UPSTOX_LIVE' && token) {
      try {
        const buyBackRes = await placeUpstoxOrderIpv4(
          {
            quantity: qtyShort,
            product: pos.product || (pos.productType === 'INTRADAY' ? 'I' : 'D'),
            validity: 'DAY',
            price: 0,
            tag: 'bot_short_exit',
            instrument_token: pos.instrumentKey,
            order_type: 'MARKET',
            transaction_type: 'BUY',
            disclosed_quantity: 0,
            trigger_price: 0,
            is_amo: false,
          },
          token,
        );

        if (buyBackRes?.status === 'success') {
          const shortProd = pos.product || (pos.productType === 'INTRADAY' ? 'I' : 'D');
          const shortTrackerKey = `${pos.instrumentKey || pos.id}|${shortProd}`;
          pendingClosedPositions[shortTrackerKey] = Date.now();
          delete livePositionStateTracker[shortTrackerKey];
          delete livePositionStateTracker[pos.instrumentKey || pos.id];
          invalidateCachedLiveDayOrders();
          setCachedUpstoxLivePositions({ timestamp: 0, list: [] });
          paperOrders.unshift({
            id: 'ORD' + Date.now(),
            orderId: buyBackRes.data?.order_id || 'LIVE_' + Date.now().toString().slice(-6),
            symbol: pos.symbol,
            instrumentKey: pos.instrumentKey,
            transactionType: 'BUY',
            type: 'BUY',
            orderType: 'MARKET',
            productType: pos.productType || 'DELIVERY',
            quantity: qtyShort,
            buyPrice: pos.buyPrice,
            sellPrice: exitPx,
            price: exitPx,
            executedPrice: exitPx,
            realizedPnL: finalGross,
            brokerageCharges: exitCharges.roundTripCharges,
            netRealizedPnL: finalNet,
            status: 'COMPLETE',
            timestamp: formatIstTimeString(),
            time: new Date().toISOString(),
            mode: 'UPSTOX_LIVE',
          });
          if (paperOrders.length > 200) paperOrders.length = 200;
          recordClosedTradeToHistory(paperTradeHistory, {
            id: pos.id || 'LIVE_' + Date.now(),
            symbol: pos.symbol,
            instrumentKey: pos.instrumentKey,
            type: 'SELL',
            productType: pos.productType || 'DELIVERY',
            quantity: qtyShort,
            buyPrice: pos.buyPrice,
            sellPrice: exitPx,
            currentLTP: exitPx,
            realizedPnL: finalGross,
            brokerageCharges: exitCharges.roundTripCharges,
            netRealizedPnL: finalNet,
            pnl: finalGross,
            exitReason: shortExitReason,
            openedAt: pos.openedAt || (pos.openedAtMs ? formatIstTimeString(pos.openedAtMs) : undefined),
            openedAtMs: pos.openedAtMs,
            closeTime: new Date().toISOString(),
            mode: 'UPSTOX_LIVE',
            isOption: true,
          });
          savePostgresDb().catch(() => {
            /* ignore */
          });
          exitSucceeded = true;
        } else {
          let errDetail =
            buyBackRes?.errors?.[0]?.message || buyBackRes?.message || JSON.stringify(buyBackRes);
          if (
            errDetail.includes('static IP') ||
            errDetail.includes('34.96.48') ||
            errDetail.includes('UDAPI1154')
          ) {
            const { getDetectedContainerIp, FIXED_PRIMARY_IP } = await import('../../upstoxTransport');
            const liveIpNow = await getDetectedContainerIp();
            const ipHint = [FIXED_PRIMARY_IP, liveIpNow].filter(Boolean).join(', ') || 'server outbound IP';
            errDetail = `⚠️ Upstox static IP restriction: Whitelist ${ipHint} in Upstox Developer Console. (${errDetail})`;
          }
          botLogs.unshift({
            id: Date.now().toString(),
            time: formatIstTimeString(),
            message: `[UPSTOX LIVE SHORT EXIT REJECTED] Buy-back for ${pos.symbol} rejected: ${errDetail}`,
            type: 'ERROR',
          });
          if (botLogs.length > 200) botLogs.length = 200;
          sendTelegramNotification(
            `🔴 <b>UPSTOX LIVE SHORT EXIT FAILED</b>\n\n` +
              `⚠️ Could not buy back short position: <code>${pos.symbol}</code>\n` +
              `❌ Reason: ${errDetail}`,
          ).catch(() => {
            /* ignore */
          });
          return false;
        }
      } catch (e: any) {
        const errMsg = e?.message || 'Network/API error during live short exit';
        botLogs.unshift({
          id: Date.now().toString(),
          time: formatIstTimeString(),
          message: `[UPSTOX LIVE SHORT EXIT ERROR] ${pos.symbol}: ${errMsg}`,
          type: 'ERROR',
        });
        if (botLogs.length > 200) botLogs.length = 200;
        sendTelegramNotification(
          `🔴 <b>UPSTOX LIVE SHORT EXIT FAILED</b>\n\n` +
            `⚠️ Could not buy back short position: <code>${pos.symbol}</code>\n` +
            `❌ Reason: ${errMsg}`,
        ).catch(() => {
          /* ignore */
        });
        return false;
      }
    }

    if (!exitSucceeded) {
      return false;
    }

    // Stamp cooldowns, logs, and Telegram alert ONLY after confirmed exit
    setLastTradeExitTime(Date.now());
    if (pos.instrumentKey) {
      recentClosedStrikes[pos.instrumentKey] = {
        exitTime: Date.now(),
        highestLTP: Math.max(pos.buyPrice, exitPx),
        buyPrice: pos.buyPrice,
        sellPrice: exitPx,
        netRealizedPnL: finalNet,
      };
    }
    botLogs.unshift({
      id: Date.now().toString(),
      time: formatIstTimeString(),
      message: shortExitReason,
      type: finalGross >= 0 ? 'SUCCESS' : 'ERROR',
    });
    if (botLogs.length > 200) botLogs.length = 200;

    const shortPnlPct = pos.buyPrice > 0 ? ((pos.buyPrice - exitPx) / pos.buyPrice) * 100 : 0;
    sendTelegramNotification(
      `${finalNet >= 0 ? '🎉 <b>SHORT OPTION PROFIT BOOKED</b>' : '⚠️ <b>SHORT OPTION STOP-LOSS EXIT</b>'}\n\n` +
        `📊 <b>Symbol:</b> <code>${pos.symbol}</code>\n` +
        `💵 <b>Gross PnL:</b> ${finalGross >= 0 ? '+' : ''}₹${finalGross.toFixed(2)} | <b>Net PnL:</b> ${finalNet >= 0 ? '+' : ''}₹${finalNet.toFixed(2)} (${shortPnlPct.toFixed(2)}%)\n` +
        `🛡️ <b>Exit Reason:</b> ${shortExitReason}\n` +
        `⏰ <b>Time:</b> ${formatIstTimeString()} IST`,
    ).catch(() => {
      /* ignore */
    });

    return true;
  }
  return false;
}
