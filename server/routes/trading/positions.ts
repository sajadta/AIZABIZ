// Positions route (paper + live Upstox positions).
import express from "express";
import type { Request, Response } from "express";
import {
  upstoxConfig,
  paperOrders,
  paperPositions,
  paperTradeHistory,
  livePositionStateTracker,
  recentClosedStrikes,
  setLastTradeExitTime,
  setCachedUpstoxLivePositions,
  getCachedUpstoxLivePositions,
} from "../../state";
import { savePostgresDb } from "../../services/persistence";
import { recordClosedTradeToHistory } from "../../services/tradeHistoryArchive";
import { calculateTradeCharges } from "../../../src/utils/indicators";
import { getInstrumentKey } from "../../lib/instruments";
import { placeUpstoxOrderIpv4 } from "../../services/upstoxTransport";
import { normalizeUpstoxShortTermPositionsWithOrders, isDeliverySoldHoldingPosition } from "../../lib/portfolioNormalize";
import { getCachedLiveDayOrders, invalidateCachedLiveDayOrders } from "../../lib/upstoxHistory";
import { requireTerminalAuth } from "../../lib/securityLock";
import { formatIstTimeString } from "../../lib/history/timeUtils";
import { sendTelegramNotification } from "../../services/notifications";

export function registerPositionsRoutes(app: express.Application) {
app.get("/api/trading/positions", requireTerminalAuth, async (req: Request, res: Response) => {
  const mode = req.query.mode;
  if (mode === "PAPER_TRADING") {
    return res.json(paperPositions);
  }
  const token =
    req.headers.authorization?.replace("Bearer ", "") ||
    upstoxConfig.accessToken;
  if (!token) return res.json([]);
  try {
    const [response, dayOrders] = await Promise.all([
      fetch("https://api.upstox.com/v2/portfolio/short-term-positions", {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
          "Api-Version": "2.0",
        },
      }),
      getCachedLiveDayOrders(token, 2500),
    ]);
    const data = await response.json();
    if (data.status === "success" && data.data) {
      return res.json(normalizeUpstoxShortTermPositionsWithOrders(data.data, dayOrders, livePositionStateTracker));
    }
  } catch { /* ignore */ }
  return res.json([]);
});

app.post(
  "/api/trading/squareoff/:positionId",
  requireTerminalAuth,
  async (req: Request, res: Response) => {
    const { mode, symbol, instrumentKey, quantity, productType, sellPrice, type } = req.body;
    const posId = req.params.positionId;

    if (mode === "PAPER_TRADING") {
      const idx = paperPositions.findIndex(
        (p) => p.id === posId || p.symbol === posId || (symbol && p.symbol === symbol),
      );
      if (idx >= 0) {
        const closedPos = paperPositions.splice(idx, 1)[0];
        const finalSellPrice = Number(sellPrice || closedPos.currentLTP || closedPos.buyPrice);
        const qty = Math.max(1, Number(closedPos.quantity || 1));
        const isShort = closedPos.type === "SELL" || closedPos.transactionType === "SELL";
        const gross = isShort
          ? (Number(closedPos.buyPrice || 0) - finalSellPrice) * qty
          : (finalSellPrice - Number(closedPos.buyPrice || 0)) * qty;
        const sqCharges = calculateTradeCharges(
          isShort ? finalSellPrice : Number(closedPos.buyPrice || 0),
          qty,
          Boolean(closedPos.isOption || /\b(CE|PE)\b/i.test(String(closedPos.symbol || ""))),
          isShort ? Number(closedPos.buyPrice || 0) : finalSellPrice,
          closedPos.instrumentKey || closedPos.symbol,
        );
        closedPos.sellPrice = finalSellPrice;
        closedPos.realizedPnL = Number(gross.toFixed(2));
        closedPos.brokerageCharges = sqCharges.roundTripCharges;
        closedPos.netRealizedPnL = Number(
          (closedPos.realizedPnL - sqCharges.roundTripCharges).toFixed(2),
        );
        closedPos.closeTime = new Date().toISOString();
        closedPos.mode = "PAPER_TRADING";
        recordClosedTradeToHistory(paperTradeHistory, closedPos);

        setLastTradeExitTime(Date.now());
        if (closedPos.instrumentKey) {
          recentClosedStrikes[closedPos.instrumentKey] = {
            exitTime: Date.now(),
            highestLTP: Math.max(Number(closedPos.highestLTP || closedPos.buyPrice || 0), finalSellPrice),
            buyPrice: Number(closedPos.buyPrice || 0),
            sellPrice: finalSellPrice,
            netRealizedPnL: closedPos.netRealizedPnL,
          };
        }

        const exitTxType = isShort ? "BUY" : "SELL";
        const entryTxType = isShort ? "SELL" : "BUY";
        paperOrders.unshift({
          id: "ORD" + Date.now(),
          orderId: "PAP_" + Date.now().toString().slice(-6),
          positionId: closedPos.id,
          symbol: closedPos.symbol,
          instrumentKey: closedPos.instrumentKey,
          transactionType: exitTxType,
          type: exitTxType,
          orderType: "MARKET",
          productType: closedPos.productType || "INTRADAY",
          quantity: closedPos.quantity,
          buyPrice: closedPos.buyPrice,
          sellPrice: finalSellPrice,
          price: finalSellPrice,
          executedPrice: finalSellPrice,
          realizedPnL: closedPos.realizedPnL,
          brokerageCharges: closedPos.brokerageCharges,
          netRealizedPnL: closedPos.netRealizedPnL,
          status: "COMPLETE",
          timestamp: formatIstTimeString(),
          time: new Date().toISOString(),
          mode: "PAPER_TRADING",
          isOption: Boolean(closedPos.isOption || /\b(CE|PE)\b/i.test(String(closedPos.symbol || ""))),
        });
        const matchingEntryOrder = paperOrders.find(
          (o: any) =>
            (!o.mode || o.mode === "PAPER_TRADING") &&
            (o.transactionType === entryTxType || o.type === entryTxType) &&
            (o.positionId === closedPos.id || (o.symbol === closedPos.symbol && !o.sellPrice)),
        );
        if (matchingEntryOrder) {
          matchingEntryOrder.positionId = closedPos.id;
          matchingEntryOrder.sellPrice = finalSellPrice;
          matchingEntryOrder.realizedPnL = closedPos.realizedPnL;
          matchingEntryOrder.brokerageCharges = closedPos.brokerageCharges;
          matchingEntryOrder.netRealizedPnL = closedPos.netRealizedPnL;
        }
        if (paperOrders.length > 200) paperOrders.length = 200;
        savePostgresDb().catch(() => { /* ignore */ });
        return res.json({ success: true, closedPosition: closedPos });
      }
      return res.json({ success: true });
    }

    // UPSTOX_LIVE Square-off via Upstox Order API
    const token =
      req.headers.authorization?.replace("Bearer ", "").trim() ||
      upstoxConfig.accessToken;
    if (!token) {
      return res.status(401).json({ success: false, error: "Upstox Token missing" });
    }

    try {
      if (isDeliverySoldHoldingPosition({ symbol: symbol || posId, instrumentKey, productType, type })) {
        return res.json({
          success: false,
          error: "This Delivery holding was already sold today — no open trade to square off.",
        });
      }
      let instrKey = instrumentKey || getInstrumentKey(symbol || posId);
      if (!instrKey) {
        const cachedPos = (getCachedUpstoxLivePositions().list || []).find(
          (p: any) => p.id === posId || p.symbol === (symbol || posId),
        );
        if (cachedPos?.instrumentKey) {
          instrKey = cachedPos.instrumentKey;
        }
      }
      const upstoxProduct = productType === "INTRADAY" ? "I" : "D";
      const exitTxType = String(type || "BUY").toUpperCase() === "SELL" ? "BUY" : "SELL";

      const data = await placeUpstoxOrderIpv4({
        quantity: Math.abs(Number(quantity) || 1),
        product: upstoxProduct,
        validity: "DAY",
        price: 0,
        tag: "square_off_order",
        instrument_token: instrKey,
        order_type: "MARKET",
        transaction_type: exitTxType,
        disclosed_quantity: 0,
        trigger_price: 0,
        is_amo: false,
      }, token);
      if (data.status === "success") {
        setLastTradeExitTime(Date.now());
        const cachedMatch = (getCachedUpstoxLivePositions().list || []).find(
          (p: any) => p.id === posId || p.symbol === (symbol || posId) || (instrKey && p.instrumentKey === instrKey),
        );
        const exitPx = Number(sellPrice || cachedMatch?.currentLTP || cachedMatch?.buyPrice || 0);
        const entryPx = Number(cachedMatch?.buyPrice || 0);
        const absQty = Math.max(1, Math.abs(Number(quantity || cachedMatch?.quantity || 1)));
        const isShortLive = String(type || cachedMatch?.type || "BUY").toUpperCase() === "SELL";
        const isOptLive = Boolean(cachedMatch?.isOption || /\b(CE|PE)\b/i.test(String(symbol || posId || "")) || String(instrKey || "").includes("FO|"));
        const liveGross = entryPx > 0 && exitPx > 0 ? Number(((isShortLive ? entryPx - exitPx : exitPx - entryPx) * absQty).toFixed(2)) : 0;
        const liveChg = entryPx > 0 && exitPx > 0
          ? calculateTradeCharges(
              isShortLive ? exitPx : entryPx,
              absQty,
              isOptLive,
              isShortLive ? entryPx : exitPx,
              instrKey || symbol || posId,
            ).roundTripCharges
          : 0;
        const liveNet = entryPx > 0 && exitPx > 0 ? Number((liveGross - liveChg).toFixed(2)) : 0;

        if (instrKey) {
          recentClosedStrikes[instrKey] = {
            exitTime: Date.now(),
            highestLTP: Number(exitPx || 0),
            buyPrice: entryPx,
            sellPrice: exitPx,
            netRealizedPnL: liveNet,
          };
        }
        paperOrders.unshift({
          id: "ORD" + Date.now(),
          orderId: data.data?.order_id || "LIVE_SQ_" + Date.now().toString().slice(-6),
          symbol: symbol || cachedMatch?.symbol || posId,
          instrumentKey: instrKey,
          transactionType: exitTxType,
          type: exitTxType,
          orderType: "MARKET",
          productType: productType || cachedMatch?.productType || "DELIVERY",
          quantity: absQty,
          buyPrice: entryPx || exitPx,
          sellPrice: exitPx,
          price: exitPx,
          executedPrice: exitPx,
          realizedPnL: liveGross,
          brokerageCharges: liveChg,
          netRealizedPnL: liveNet,
          status: "COMPLETE",
          timestamp: formatIstTimeString(),
          time: new Date().toISOString(),
          mode: "UPSTOX_LIVE",
        });
        if (paperOrders.length > 200) paperOrders.length = 200;
        if (entryPx > 0 && exitPx > 0) {
          recordClosedTradeToHistory(paperTradeHistory, {
            id: cachedMatch?.id || `LIVE_SQ_${symbol || posId}_${Date.now()}`,
            symbol: symbol || cachedMatch?.symbol || posId,
            instrumentKey: instrKey,
            type: isShortLive ? "SELL" : "BUY",
            productType: productType || cachedMatch?.productType || "DELIVERY",
            quantity: absQty,
            buyPrice: entryPx,
            sellPrice: exitPx,
            currentLTP: exitPx,
            realizedPnL: liveGross,
            brokerageCharges: liveChg,
            netRealizedPnL: liveNet,
            pnl: liveGross,
            exitReason: "[MANUAL SQUARE-OFF] Exited by user from terminal",
            openedAt: cachedMatch?.openedAt,
            openedAtMs: cachedMatch?.openedAtMs,
            closeTime: new Date().toISOString(),
            mode: "UPSTOX_LIVE",
            isOption: isOptLive,
          });
        }
        savePostgresDb().catch(() => { /* ignore */ });
        sendTelegramNotification(
          `🛑 <b>MANUAL LIVE SQUARE-OFF</b>\n\n` +
            `📊 <b>Symbol:</b> <code>${symbol || cachedMatch?.symbol || posId}</code>\n` +
            `📦 <b>Qty:</b> ${absQty} @ ₹${exitPx || "MKT"}\n` +
            (entryPx > 0 && exitPx > 0 ? `💵 <b>Gross PnL:</b> ${liveGross >= 0 ? "+" : ""}₹${liveGross.toFixed(2)} | <b>Net PnL:</b> ${liveNet >= 0 ? "+" : ""}₹${liveNet.toFixed(2)}\n` : "") +
            `⏰ <b>Time:</b> ${formatIstTimeString()} IST`,
        ).catch(() => { /* ignore */ });

        invalidateCachedLiveDayOrders();
        setCachedUpstoxLivePositions({ timestamp: 0, list: [] });
        return res.json({ success: true, order: data.data });
      }
      return res.json({
        success: false,
        error: data.errors?.[0]?.message || "Live square-off order failed",
      });
    } catch (err: any) {
      return res.json({ success: false, error: err.message });
    }
  },
);
}
