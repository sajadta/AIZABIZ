// Equity (cash & intraday) exit engine: dynamic target/stop-loss, break-even lock
// and trailing profit lock for stock positions.
import {
  botConfig,
  botLogs,
  paperOrders,
  paperPositions,
  paperTradeHistory,
  setLastTradeExitTime,
} from '../../../state';
import { calculateTradeCharges } from '../../../../src/utils/indicators';
import { placeUpstoxOrderIpv4 } from '../../upstoxTransport';
import { sendTelegramNotification } from '../../notifications';
import { savePostgresDb } from '../../persistence';
import { recordClosedTradeToHistory } from '../../tradeHistoryArchive';
import { shouldMonitorEquityPosition } from '../../../lib/portfolioNormalize';
import { formatIstTimeString } from '../../../lib/history/timeUtils';

interface EquityExitContext {
  token: string;
  isEodSquareOff: boolean;
}

/**
 * Applies the equity trailing/exit rules for one position.
 * Returns true when the position was handled by this engine.
 */
export async function monitorEquityPosition(
  pos: any,
  { token, isEodSquareOff }: EquityExitContext,
): Promise<boolean> {
  if (!shouldMonitorEquityPosition(pos, botConfig.tradeMode)) return false;

  const ltp = Number(pos.currentLTP || pos.buyPrice);
  const isShortPos = pos.type === 'SELL' || pos.transactionType === 'SELL';
  if (isShortPos) {
    pos.lowestLTP = Math.min(pos.lowestLTP || pos.buyPrice, ltp);
  } else {
    pos.highestLTP = Math.max(pos.highestLTP || pos.buyPrice, ltp);
  }
  const grossPnL = isShortPos
    ? (pos.buyPrice - ltp) * pos.quantity
    : (ltp - pos.buyPrice) * pos.quantity;
  const charges = calculateTradeCharges(
    isShortPos ? ltp : pos.buyPrice,
    pos.quantity,
    false,
    isShortPos ? pos.buyPrice : ltp,
    pos.instrumentKey || pos.symbol,
  );
  const netPnL = Number((grossPnL - charges.roundTripCharges).toFixed(2));
  pos.pnl = Number(grossPnL.toFixed(2));
  pos.netPnL = netPnL;
  pos.brokerageCharges = charges.roundTripCharges;

  const peakPnlPct =
    pos.buyPrice > 0
      ? Number(
          (
            ((isShortPos ? pos.buyPrice - (pos.lowestLTP || ltp) : (pos.highestLTP || ltp) - pos.buyPrice) /
              pos.buyPrice) *
            100
          ).toFixed(2),
        )
      : 0;

  // Dynamic Target & Stop-Loss for Stocks:
  // Long: Target +2.5%, Initial SL -1.5% | Short: Target -2.5%, Initial SL +1.5%
  const targetPx = Number(
    pos.target || (isShortPos ? pos.buyPrice * 0.975 : pos.buyPrice * 1.025).toFixed(2),
  );
  const initialSlPx = Number(
    pos.stopLoss || (isShortPos ? pos.buyPrice * 1.015 : pos.buyPrice * 0.985).toFixed(2),
  );

  // Smart Trailing Stop Loss for Equity Compounding:
  // Break-even lock: Once gain >= +0.7%, lock SL beyond entry + brokerage buffer (+0.20%)
  // Trailing lock: Once gain >= +1.3%, trail SL locking 75% of peak gain!
  let dynamicSlPx = initialSlPx;
  if (isShortPos) {
    if (peakPnlPct >= 1.3) {
      dynamicSlPx = Number((pos.buyPrice * (1 - (peakPnlPct * 0.75) / 100)).toFixed(2));
    } else if (peakPnlPct >= 0.7) {
      dynamicSlPx = Number((pos.buyPrice * 0.998).toFixed(2));
    }
    const prevSl = Number(pos.lockedStopLossPrice || initialSlPx);
    dynamicSlPx = Number(Math.min(prevSl, dynamicSlPx).toFixed(2));
  } else {
    if (peakPnlPct >= 1.3) {
      dynamicSlPx = Number((pos.buyPrice * (1 + (peakPnlPct * 0.75) / 100)).toFixed(2));
    } else if (peakPnlPct >= 0.7) {
      dynamicSlPx = Number((pos.buyPrice * 1.002).toFixed(2));
    }
    const prevSl = Number(pos.lockedStopLossPrice || initialSlPx);
    dynamicSlPx = Number(Math.max(prevSl, dynamicSlPx).toFixed(2));
  }
  pos.lockedStopLossPrice = dynamicSlPx;
  pos.stopLoss = dynamicSlPx;
  pos.target = targetPx;

  const hitTarget = isShortPos ? ltp <= targetPx : ltp >= targetPx;
  const hitStop = isShortPos ? ltp >= dynamicSlPx : ltp <= dynamicSlPx;

  pos.liveTrajectoryRadar = {
    nextMomentState: hitTarget
      ? 'PEAK_EXHAUSTION'
      : hitStop
        ? 'REVERSING_EXIT'
        : 'ACCELERATING_UP',
    nextMomentLabel: `Micro-Capital Equity Compounding — Target ₹${targetPx} | Trailing SL ₹${dynamicSlPx}`,
    nextMomentLabelMl: `മൂലധന വർദ്ധനവ് (Equity Compounding) — ലക്ഷ്യം ₹${targetPx} | സുരക്ഷിത SL ₹${dynamicSlPx}`,
    holdOrExitVerdict:
      netPnL >= 0 ? `PROFIT LOCK (+₹${netPnL})` : `MONITORING (-₹${Math.abs(netPnL)})`,
    holdOrExitVerdictMl: netPnL >= 0 ? `ലാഭം ലോക്ക് ചെയ്യുന്നു (+₹${netPnL})` : `നിരീക്ഷിക്കുന്നു`,
    dynamicStopLossPrice: dynamicSlPx,
    dynamicTargetPrice: targetPx,
    protectedNetFloor: netPnL,
    forecastedMaxOptionPrice: targetPx,
    option1mTrendIntact: true,
    underlyingAligned: true,
    updatedAt: new Date().toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata' }),
  };

  const shouldExit = (isEodSquareOff && !pos.isBtstHoldRecommended) || hitTarget || hitStop;
  if (shouldExit) {
    const exitPx = ltp;
    const finalGross = Number(
      (isShortPos
        ? (pos.buyPrice - exitPx) * pos.quantity
        : (exitPx - pos.buyPrice) * pos.quantity
      ).toFixed(2),
    );
    const finalNet = Number((finalGross - charges.roundTripCharges).toFixed(2));
    const exitReason = hitTarget
      ? `[EQUITY TARGET HIT] ${pos.symbol} reached target ₹${exitPx} (Entry: ₹${pos.buyPrice}) -> Locked +₹${finalNet.toFixed(2)} Net Profit! Capital Compounded.`
      : finalNet >= 0
        ? `[EQUITY TRAILING SL LOCKED] ${pos.symbol} locked profit at ₹${exitPx} -> +₹${finalNet.toFixed(2)} Net Profit preserved!`
        : `[EQUITY RISK CAP] ${pos.symbol} touched SL at ₹${exitPx} -> Loss capped safely at -₹${Math.abs(finalNet).toFixed(2)}.`;

    let exitSucceeded = false;

    // Paper exit
    if (pos.mode === 'PAPER_TRADING' || paperPositions.some((p) => p.id === pos.id)) {
      const closed = paperPositions.find((p) => p.id === pos.id);
      if (closed) {
        closed.sellPrice = exitPx;
        closed.realizedPnL = finalGross;
        closed.brokerageCharges = charges.roundTripCharges;
        closed.netRealizedPnL = finalNet;
        closed.exitReason = exitReason;
        closed.closeTime = new Date().toISOString();
        closed.isOption = false;
        closed.mode = 'PAPER_TRADING';
        recordClosedTradeToHistory(paperTradeHistory, closed);
      }
      const exitTxType = isShortPos ? 'BUY' : 'SELL';
      paperOrders.unshift({
        id: 'ORD' + Date.now(),
        orderId: 'PAP_EQ_' + Date.now().toString().slice(-6),
        positionId: closed?.id || pos.id,
        symbol: pos.symbol,
        instrumentKey: pos.instrumentKey,
        transactionType: exitTxType,
        type: exitTxType,
        orderType: 'MARKET',
        productType: pos.productType || 'INTRADAY',
        quantity: pos.quantity,
        buyPrice: pos.buyPrice,
        sellPrice: exitPx,
        price: exitPx,
        executedPrice: exitPx,
        realizedPnL: finalGross,
        brokerageCharges: charges.roundTripCharges,
        netRealizedPnL: finalNet,
        status: 'COMPLETE',
        timestamp: formatIstTimeString(),
        time: new Date().toISOString(),
        mode: 'PAPER_TRADING',
        isOption: false,
      });
      const entryTxType = isShortPos ? 'SELL' : 'BUY';
      const matchingEntryOrder = paperOrders.find(
        (o) =>
          (o.mode === 'PAPER_TRADING' || !o.mode) &&
          (o.transactionType === entryTxType || o.type === entryTxType) &&
          (o.positionId === (closed?.id || pos.id) || (o.symbol === pos.symbol && !o.sellPrice)),
      );
      if (matchingEntryOrder) {
        matchingEntryOrder.positionId = closed?.id || pos.id;
        matchingEntryOrder.sellPrice = exitPx;
        matchingEntryOrder.realizedPnL = finalGross;
        matchingEntryOrder.brokerageCharges = charges.roundTripCharges;
        matchingEntryOrder.netRealizedPnL = finalNet;
      }
      if (paperOrders.length > 200) paperOrders.length = 200;
      const idxToRemove = paperPositions.findIndex((p) => p.id === pos.id);
      if (idxToRemove !== -1) paperPositions.splice(idxToRemove, 1);
      savePostgresDb().catch(() => {});
      exitSucceeded = true;
    } else if (botConfig.mode === 'UPSTOX_LIVE' && token) {
      // Live exit order via Upstox API
      try {
        const exitRes = await placeUpstoxOrderIpv4(
          {
            quantity: pos.quantity,
            product: pos.productType === 'INTRADAY' ? 'I' : 'D',
            validity: 'DAY',
            price: 0,
            tag: 'bot_equity_exit',
            instrument_token: pos.instrumentKey,
            order_type: 'MARKET',
            transaction_type: pos.type === 'SELL' ? 'BUY' : 'SELL',
            disclosed_quantity: 0,
            trigger_price: 0,
            is_amo: false,
          },
          token,
        );

        if (exitRes?.status === 'success') {
          paperOrders.unshift({
            id: 'ORD' + Date.now(),
            orderId: exitRes.data?.order_id || 'LIVE_EQ_' + Date.now().toString().slice(-6),
            symbol: pos.symbol,
            instrumentKey: pos.instrumentKey,
            transactionType: pos.type === 'SELL' ? 'BUY' : 'SELL',
            type: pos.type === 'SELL' ? 'BUY' : 'SELL',
            orderType: 'MARKET',
            productType: pos.productType || 'DELIVERY',
            quantity: pos.quantity,
            buyPrice: pos.buyPrice,
            sellPrice: exitPx,
            price: exitPx,
            executedPrice: exitPx,
            realizedPnL: finalGross,
            brokerageCharges: charges.roundTripCharges,
            netRealizedPnL: finalNet,
            status: 'COMPLETE',
            timestamp: formatIstTimeString(),
            time: new Date().toISOString(),
            mode: 'UPSTOX_LIVE',
            isOption: false,
          });
          if (paperOrders.length > 200) paperOrders.length = 200;

          recordClosedTradeToHistory(paperTradeHistory, {
            id: pos.id || 'LIVE_EQ_' + Date.now(),
            symbol: pos.symbol,
            instrumentKey: pos.instrumentKey,
            type: pos.type || 'BUY',
            productType: pos.productType || 'DELIVERY',
            quantity: pos.quantity,
            buyPrice: pos.buyPrice,
            sellPrice: exitPx,
            currentLTP: exitPx,
            highestLTP: Math.max(pos.highestLTP || pos.buyPrice, exitPx),
            realizedPnL: finalGross,
            brokerageCharges: charges.roundTripCharges,
            netRealizedPnL: finalNet,
            pnl: finalGross,
            exitReason,
            openedAt: pos.openedAt || (pos.openedAtMs ? formatIstTimeString(pos.openedAtMs) : undefined),
            openedAtMs: pos.openedAtMs,
            closeTime: new Date().toISOString(),
            mode: 'UPSTOX_LIVE',
            isOption: false,
          });
          savePostgresDb().catch(() => {});
          exitSucceeded = true;
        } else {
          const errDetail = exitRes?.errors?.[0]?.message || exitRes?.message || JSON.stringify(exitRes);
          botLogs.unshift({
            id: Date.now().toString(),
            time: formatIstTimeString(),
            message: `[UPSTOX LIVE EQUITY EXIT REJECTED] ${pos.symbol}: ${errDetail}`,
            type: 'ERROR',
          });
          if (botLogs.length > 200) botLogs.length = 200;
          sendTelegramNotification(
            `🔴 <b>UPSTOX LIVE EQUITY EXIT FAILED</b>\n\n` +
              `⚠️ Could not exit equity position: <code>${pos.symbol}</code>\n` +
              `❌ Reason: ${errDetail}`,
          ).catch(() => {});
        }
      } catch (e: any) {
        const errMsg = e?.message || 'Live equity exit error';
        botLogs.unshift({
          id: Date.now().toString(),
          time: formatIstTimeString(),
          message: `[UPSTOX LIVE EQUITY EXIT ERROR] ${pos.symbol}: ${errMsg}`,
          type: 'ERROR',
        });
        if (botLogs.length > 200) botLogs.length = 200;
      }
    }

    if (exitSucceeded) {
      setLastTradeExitTime(Date.now());
      botLogs.unshift({
        id: Date.now().toString(),
        time: formatIstTimeString(),
        message: exitReason,
        type: finalNet >= 0 ? 'SUCCESS' : 'ERROR',
      });
      if (botLogs.length > 200) botLogs.length = 200;

      sendTelegramNotification(
        `${finalNet >= 0 ? '🎉 <b>EQUITY PROFIT EXIT</b>' : '⚠️ <b>EQUITY STOP-LOSS EXIT</b>'}\n\n` +
          `📊 <b>Symbol:</b> <code>${pos.symbol}</code>\n` +
          `💵 <b>Gross PnL:</b> ${finalGross >= 0 ? '+' : ''}₹${finalGross.toFixed(2)} | <b>Net PnL:</b> ${finalNet >= 0 ? '+' : ''}₹${finalNet.toFixed(2)}\n` +
          `🛡️ <b>Exit Reason:</b> ${exitReason}\n` +
          `⏰ <b>Time:</b> ${formatIstTimeString()} IST`,
      ).catch(() => {});
    }
  }
  return true;
}
