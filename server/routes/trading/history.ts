// Live/paper trade history route with chronological FIFO pairing + FY Upstox history.
import express from "express";
import type { Request, Response } from "express";
import { upstoxConfig, paperTradeHistory } from "../../state";
import { pairLiveDayOrders, getCachedHistoricalUpstoxTrades } from "../../lib/upstoxHistory";
import { isDeliverySoldHoldingPosition } from "../../lib/portfolioNormalize";

import { fetchLiveUpstoxCharges } from "../../lib/charges";
import { calculateTradeCharges } from "../../../src/utils/indicators";
import {
  loadTradeHistoryArchive,
  mergeUniqueTradeHistory,
  MAX_ARCHIVED_TRADES,
} from "../../services/tradeHistoryArchive";
import {
  filterPaperTradeHistory,
  mergeLiveTradesWithArchive,
} from "../../lib/history/mergeLiveHistory";
import { requireTerminalAuth } from "../../lib/securityLock";

export function registerTradeHistoryRoutes(app: express.Application) {
  let cachedUpstoxLiveHistory: { timestamp: number; list: any[] } = { timestamp: 0, list: [] };

  app.get("/api/trading/history", requireTerminalAuth, async (req: Request, res: Response) => {
    const mode = req.query.mode;
    const archiveTrades = loadTradeHistoryArchive();
    if (mode === "PAPER_TRADING") {
      const paperOnlyMem = filterPaperTradeHistory(paperTradeHistory);
      const paperOnlyArch = filterPaperTradeHistory(archiveTrades);
      return res.json(mergeUniqueTradeHistory(paperOnlyMem, paperOnlyArch, MAX_ARCHIVED_TRADES));
    }

    const forceRefresh = req.query.refresh === "1";

    // If cached within 4s, return cache
    if (!forceRefresh && Date.now() - cachedUpstoxLiveHistory.timestamp < 4000 && cachedUpstoxLiveHistory.list.length > 0) {
      return res.json(cachedUpstoxLiveHistory.list);
    }

    const archivedLivePool = mergeUniqueTradeHistory(
      paperTradeHistory.filter((t: any) => t?.mode === "UPSTOX_LIVE"),
      archiveTrades.filter((t: any) => t?.mode === "UPSTOX_LIVE"),
      MAX_ARCHIVED_TRADES,
    );

    const token =
      req.headers.authorization?.replace("Bearer ", "") ||
      upstoxConfig.accessToken;
    if (!token) {
      const offlineLive = mergeLiveTradesWithArchive([], archivedLivePool);
      return res.json(cachedUpstoxLiveHistory.list.length > 0 ? cachedUpstoxLiveHistory.list : offlineLive);
    }

    try {
      const [ordRes, historicalTrades] = await Promise.all([
        fetch("https://api.upstox.com/v2/order/retrieve-all", {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: "application/json",
            "Api-Version": "2.0",
          },
        }).catch(() => null),
        getCachedHistoricalUpstoxTrades(token, forceRefresh).catch(() => []),
      ]);

      let todayTrades: any[] = [];
      if (ordRes && ordRes.ok) {
        const ordData = await ordRes.json().catch(() => null);
        const completed = (ordData?.data || []).filter((o: any) => o.status === "complete");
        todayTrades = pairLiveDayOrders(completed);
        await Promise.all(
          todayTrades.map(async (trd) => {
            if (trd.instrumentKey && trd.quantity > 0 && trd.buyPrice > 0 && trd.sellPrice > 0) {
              try {
                const liveChg = await fetchLiveUpstoxCharges(
                  trd.instrumentKey,
                  trd.quantity,
                  trd.buyPrice,
                  trd.sellPrice,
                  trd.productType === "INTRADAY" ? "I" : "D",
                );
                if (liveChg?.totalRoundTrip > 0) {
                  trd.brokerageCharges = liveChg.totalRoundTrip;
                  trd.netRealizedPnL = Number((trd.realizedPnL - liveChg.totalRoundTrip).toFixed(2));
                }
              } catch {
                // Keep calculated fallback
              }
            }
          }),
        );
      }

      // If no orders paired via order/retrieve-all today, fall back to closed short-term-positions only
      if (todayTrades.length === 0) {
        const posRes = await fetch(
          "https://api.upstox.com/v2/portfolio/short-term-positions",
          {
            headers: {
              Authorization: `Bearer ${token}`,
              Accept: "application/json",
              "Api-Version": "2.0",
            },
          },
        ).catch(() => null);
        const posJson = posRes ? await posRes.json().catch(() => null) : null;
        if (posJson?.status === "success" && Array.isArray(posJson.data)) {
          todayTrades = posJson.data
            .filter((p: any) => !isDeliverySoldHoldingPosition(p) && (Number(p.quantity || 0) === 0 || Number(p.net_quantity || 0) === 0))
            .map((p: any) => {
              const buyQty = Number(p.buy_quantity || 0);
              const sellQty = Number(p.sell_quantity || 0);
              const qty = Math.max(1, Math.abs(buyQty || sellQty || 1));
              const buyPrice = buyQty > 0 ? Number(p.buy_amount || 0) / buyQty : 0;
              const sellPrice = sellQty > 0 ? Number(p.sell_amount || 0) / sellQty : 0;
              const realizedPnL = Number(p.realised || p.pnl || p.m2m || 0);
              const sym = String(p.trading_symbol || p.instrument_token || "");
              const instKey = String(p.instrument_token || "");
              const isOpt = /\b(CE|PE)\b/i.test(sym) || instKey.includes("FO|");
              const isShort = Number(p.overnight_sell_quantity || 0) > Number(p.overnight_buy_quantity || 0);
              const brokerageCharges =
                buyPrice > 0 && sellPrice > 0
                  ? calculateTradeCharges(
                      isShort ? sellPrice : buyPrice,
                      qty,
                      isOpt,
                      isShort ? buyPrice : sellPrice,
                      instKey || sym,
                    ).roundTripCharges
                  : 0;
              return {
                id: `POS_CLOSED_${p.trading_symbol || p.instrument_token}`,
                symbol: sym,
                instrumentKey: instKey,
                productType: p.product === "I" ? "INTRADAY" : "DELIVERY",
                type: isShort ? "SELL" : "BUY",
                quantity: qty,
                buyPrice,
                sellPrice,
                realizedPnL,
                brokerageCharges,
                netRealizedPnL: Number((realizedPnL - brokerageCharges).toFixed(2)),
                closeTime: new Date().toISOString(),
                openedAtMs: Date.now(),
                mode: "UPSTOX_LIVE",
              };
            });
        }
      }

      const combined = mergeLiveTradesWithArchive(
        [...todayTrades, ...historicalTrades],
        archivedLivePool,
      );
      cachedUpstoxLiveHistory = { timestamp: Date.now(), list: combined };
      return res.json(combined);
    } catch {
      /* ignore */
    }
    const fallbackLive = mergeLiveTradesWithArchive([], archivedLivePool);
    return res.json(cachedUpstoxLiveHistory.list.length > 0 ? cachedUpstoxLiveHistory.list : fallbackLive);
  });
}
