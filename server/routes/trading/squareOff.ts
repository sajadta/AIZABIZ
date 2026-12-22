// Square-off-all route for paper and live positions.
import express from "express";
import type { Request, Response } from "express";
import { upstoxConfig, paperOrders, paperPositions, paperTradeHistory, recentClosedStrikes, setLastTradeExitTime, setCachedUpstoxLivePositions } from "../../state";
import { savePostgresDb } from "../../services/persistence";
import { recordClosedTradeToHistory } from "../../services/tradeHistoryArchive";
import { placeUpstoxOrderIpv4 } from "../../services/upstoxTransport";
import { isDeliverySoldHoldingPosition, isOptionInstrument } from "../../lib/portfolioNormalize";
import { calculateTradeCharges } from "../../../src/utils/indicators";
import { requireTerminalAuth } from "../../lib/securityLock";
import { invalidateCachedLiveDayOrders } from "../../lib/upstoxHistory";
import { formatIstTimeString } from "../../lib/history/timeUtils";
import { sendTelegramNotification } from "../../services/notifications";

function closePaperPositionSnapshot(p: any) {
  const exitPx = Number(p.currentLTP || p.buyPrice || 0);
  const entryPx = Number(p.buyPrice || 0);
  const qty = Math.max(1, Number(p.quantity || 1));
  const isShort = p.type === "SELL" || p.transactionType === "SELL";
  const isOpt = Boolean(p.isOption || /\b(CE|PE)\b/i.test(String(p.symbol || "")));
  const gross = Number(((isShort ? entryPx - exitPx : exitPx - entryPx) * qty).toFixed(2));
  const chg = calculateTradeCharges(
    isShort ? exitPx : entryPx,
    qty,
    isOpt,
    isShort ? entryPx : exitPx,
    p.instrumentKey || p.symbol,
  );
  p.sellPrice = exitPx;
  p.realizedPnL = gross;
  p.brokerageCharges = chg.roundTripCharges;
  p.netRealizedPnL = Number((gross - chg.roundTripCharges).toFixed(2));
  p.closeTime = new Date().toISOString();
  p.mode = "PAPER_TRADING";
  recordClosedTradeToHistory(paperTradeHistory, p);

  const exitTxType = isShort ? "BUY" : "SELL";
  const entryTxType = isShort ? "SELL" : "BUY";
  paperOrders.unshift({
    id: "ORD" + Date.now() + Math.floor(Math.random() * 100),
    orderId: "PAP_SQ_" + Date.now().toString().slice(-6),
    positionId: p.id,
    symbol: p.symbol,
    instrumentKey: p.instrumentKey,
    transactionType: exitTxType,
    type: exitTxType,
    orderType: "MARKET",
    productType: p.productType || "INTRADAY",
    quantity: qty,
    buyPrice: entryPx,
    sellPrice: exitPx,
    price: exitPx,
    executedPrice: exitPx,
    realizedPnL: p.realizedPnL,
    brokerageCharges: p.brokerageCharges,
    netRealizedPnL: p.netRealizedPnL,
    status: "COMPLETE",
    timestamp: formatIstTimeString(),
    time: p.closeTime,
    mode: "PAPER_TRADING",
    isOption: isOpt,
  });
  const matchingEntryOrder = paperOrders.find(
    (o: any) =>
      (!o.mode || o.mode === "PAPER_TRADING") &&
      (o.transactionType === entryTxType || o.type === entryTxType) &&
      (o.positionId === p.id || (o.symbol === p.symbol && !o.sellPrice)),
  );
  if (matchingEntryOrder) {
    matchingEntryOrder.positionId = p.id;
    matchingEntryOrder.sellPrice = exitPx;
    matchingEntryOrder.realizedPnL = p.realizedPnL;
    matchingEntryOrder.brokerageCharges = p.brokerageCharges;
    matchingEntryOrder.netRealizedPnL = p.netRealizedPnL;
  }
  if (paperOrders.length > 200) paperOrders.length = 200;

  setLastTradeExitTime(Date.now());
  if (p.instrumentKey) {
    recentClosedStrikes[p.instrumentKey] = {
      exitTime: Date.now(),
      highestLTP: Math.max(Number(p.highestLTP || entryPx), exitPx),
      buyPrice: entryPx,
      sellPrice: exitPx,
      netRealizedPnL: p.netRealizedPnL,
    };
  }
}

export function registerSquareOffRoutes(app: express.Application) {
  // Exit all equity trades (short-term positions) while leaving long-term holdings untouched
  app.post("/api/trading/squareoff-equity-only", requireTerminalAuth, async (req: Request, res: Response) => {
    const { mode } = req.body;
    if (mode === "PAPER_TRADING") {
      const equityPositions = paperPositions.filter(
        (p) => !p.isOption && !p.symbol.includes("CE") && !p.symbol.includes("PE")
      );
      equityPositions.forEach(closePaperPositionSnapshot);
      for (const ep of equityPositions) {
        const idx = paperPositions.findIndex((p) => p.id === ep.id);
        if (idx !== -1) paperPositions.splice(idx, 1);
      }
      savePostgresDb().catch(() => { /* ignore */ });
      return res.json({ success: true, squaredOffCount: equityPositions.length });
    }

    const token =
      req.headers.authorization?.replace("Bearer ", "").trim() ||
      upstoxConfig.accessToken;
    if (!token) {
      return res.status(401).json({ success: false, error: "Upstox Token missing" });
    }

    try {
      const posRes = await fetch(
        "https://api.upstox.com/v2/portfolio/short-term-positions",
        {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: "application/json",
            "Api-Version": "2.0",
          },
        },
      );
      const posData = await posRes.json();
      const openList = Array.isArray(posData?.data)
        ? posData.data.filter((p: any) => {
            const qty = Math.abs(Number(p.quantity ?? p.net_quantity ?? 0));
            if (qty <= 0) return false;
            if (isDeliverySoldHoldingPosition(p)) return false;
            return !isOptionInstrument(p.trading_symbol, p.instrument_token);
          })
        : [];

      let squaredOffCount = 0;
      const errors: string[] = [];
      for (const p of openList) {
        const qty = Math.abs(Number(p.quantity ?? p.net_quantity ?? 0));
        const txType = Number(p.quantity ?? p.net_quantity ?? 0) < 0 ? "BUY" : "SELL";
        try {
          const out = await placeUpstoxOrderIpv4({
            quantity: qty,
            product: p.product || "D",
            validity: "DAY",
            price: 0,
            tag: "square_off_equity_only",
            instrument_token: p.instrument_token,
            order_type: "MARKET",
            transaction_type: txType,
            disclosed_quantity: 0,
            trigger_price: 0,
            is_amo: false,
          }, token);
          if (out?.status === "success") {
            squaredOffCount++;
            const sym = p.trading_symbol || p.instrument_token;
            const exitPx = Number(p.last_price || 0);
            paperOrders.unshift({
              id: "ORD" + Date.now() + Math.floor(Math.random() * 100),
              orderId: out.data?.order_id || "LIVE_EQ_SQ_" + Date.now().toString().slice(-6),
              symbol: sym,
              instrumentKey: p.instrument_token,
              transactionType: txType,
              type: txType,
              orderType: "MARKET",
              productType: (p.product || "D") === "I" ? "INTRADAY" : "DELIVERY",
              quantity: qty,
              price: exitPx,
              executedPrice: exitPx,
              status: "COMPLETE",
              timestamp: formatIstTimeString(),
              time: new Date().toISOString(),
              mode: "UPSTOX_LIVE",
              isOption: false,
            });
          } else {
            errors.push(`${p.trading_symbol || p.instrument_token}: ${out?.errors?.[0]?.message || out?.message || "Order rejected"}`);
          }
        } catch (orderErr: any) {
          errors.push(`${p.trading_symbol || p.instrument_token}: ${orderErr?.message || "Network error"}`);
        }
      }
      if (squaredOffCount > 0) {
        if (paperOrders.length > 200) paperOrders.length = 200;
        setLastTradeExitTime(Date.now());
        savePostgresDb().catch(() => { /* ignore */ });
        sendTelegramNotification(
          `🛑 <b>EQUITY SQUARE-OFF EXECUTED</b>\n` +
            `📦 Exited ${squaredOffCount} live equity position(s)\n` +
            `⏰ <b>Time:</b> ${formatIstTimeString()} IST`,
        ).catch(() => { /* ignore */ });
      }
      invalidateCachedLiveDayOrders();
      setCachedUpstoxLivePositions({ timestamp: 0, list: [] });
      return res.json({
        success: errors.length === 0,
        squaredOffCount,
        failedCount: errors.length,
        error: errors.length > 0 ? errors.join("; ") : undefined,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        error: err?.message || "Failed to square off equity positions",
      });
    }
  });

  app.post("/api/trading/squareoff-all", requireTerminalAuth, async (req: Request, res: Response) => {
    const { mode } = req.body;
    if (mode === "PAPER_TRADING") {
      paperPositions.forEach(closePaperPositionSnapshot);
      paperPositions.length = 0;
      savePostgresDb().catch(() => { /* ignore */ });
      return res.json({ success: true });
    }

    const token =
      req.headers.authorization?.replace("Bearer ", "").trim() ||
      upstoxConfig.accessToken;
    if (!token) {
      return res.status(401).json({ success: false, error: "Upstox Token missing" });
    }

    try {
      const posRes = await fetch(
        "https://api.upstox.com/v2/portfolio/short-term-positions",
        {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: "application/json",
            "Api-Version": "2.0",
          },
        },
      );
      const posData = await posRes.json();
      const openList = Array.isArray(posData?.data)
        ? posData.data.filter(
            (p: any) =>
              Math.abs(Number(p.quantity ?? p.net_quantity ?? 0)) > 0 &&
              !isDeliverySoldHoldingPosition(p),
          )
        : [];

      let squaredOffCount = 0;
      const errors: string[] = [];
      for (const p of openList) {
        const qty = Math.abs(Number(p.quantity ?? p.net_quantity ?? 0));
        const txType = Number(p.quantity ?? p.net_quantity ?? 0) < 0 ? "BUY" : "SELL";
        try {
          const out = await placeUpstoxOrderIpv4({
            quantity: qty,
            product: p.product || "D",
            validity: "DAY",
            price: 0,
            tag: "square_off_all",
            instrument_token: p.instrument_token,
            order_type: "MARKET",
            transaction_type: txType,
            disclosed_quantity: 0,
            trigger_price: 0,
            is_amo: false,
          }, token);
          if (out?.status === "success") {
            squaredOffCount++;
            const sym = p.trading_symbol || p.instrument_token;
            const exitPx = Number(p.last_price || 0);
            paperOrders.unshift({
              id: "ORD" + Date.now() + Math.floor(Math.random() * 100),
              orderId: out.data?.order_id || "LIVE_ALL_SQ_" + Date.now().toString().slice(-6),
              symbol: sym,
              instrumentKey: p.instrument_token,
              transactionType: txType,
              type: txType,
              orderType: "MARKET",
              productType: (p.product || "D") === "I" ? "INTRADAY" : "DELIVERY",
              quantity: qty,
              price: exitPx,
              executedPrice: exitPx,
              status: "COMPLETE",
              timestamp: formatIstTimeString(),
              time: new Date().toISOString(),
              mode: "UPSTOX_LIVE",
              isOption: isOptionInstrument(sym, p.instrument_token),
            });
          } else {
            errors.push(`${p.trading_symbol || p.instrument_token}: ${out?.errors?.[0]?.message || out?.message || "Order rejected"}`);
          }
        } catch (orderErr: any) {
          errors.push(`${p.trading_symbol || p.instrument_token}: ${orderErr?.message || "Network error"}`);
        }
      }
      if (squaredOffCount > 0) {
        if (paperOrders.length > 200) paperOrders.length = 200;
        setLastTradeExitTime(Date.now());
        savePostgresDb().catch(() => { /* ignore */ });
        sendTelegramNotification(
          `🛑 <b>SQUARE-OFF ALL EXECUTED</b>\n` +
            `📦 Exited ${squaredOffCount} live position(s)\n` +
            `⏰ <b>Time:</b> ${formatIstTimeString()} IST`,
        ).catch(() => { /* ignore */ });
      }
      invalidateCachedLiveDayOrders();
      setCachedUpstoxLivePositions({ timestamp: 0, list: [] });
      return res.json({
        success: errors.length === 0,
        squaredOffCount,
        failedCount: errors.length,
        error: errors.length > 0 ? errors.join("; ") : undefined,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        error: err?.message || "Failed to square off live positions",
      });
    }
  });
}
