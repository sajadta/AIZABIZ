// Paper & live order placement route.
import express from "express";
import type { Request, Response } from "express";
import { upstoxConfig, botConfig, invalidTokens, botLogs, paperOrders, paperPositions, paperTradeHistory, globalLiveQuotes } from "../../state";
import { getPaperInitialCapital, savePostgresDb } from "../../services/persistence";
import { recordClosedTradeToHistory } from "../../services/tradeHistoryArchive";
import { calculateTradeCharges } from "../../../src/utils/indicators";
import { getInstrumentKey, getNextExpiry, getUnderlyingOptionInstrumentKey, resolveRealOptionContractMetadata, isNumericOptionInstrumentKey } from "../../lib/instruments";
import { validatePaperOrderInput, isCorruptedDoubleOptionSymbol } from "../../lib/optionTradeRules/paperOrder";
import { isUpstoxAuthFailureError } from "../../utils";
import { placeUpstoxOrderIpv4, getDetectedContainerIp } from "../../services/upstoxTransport";
import { requireTerminalAuth } from "../../lib/securityLock";
import { formatIstTimeString } from "../../lib/history/timeUtils";

export function registerOrderRoutes(app: express.Application) {
app.post("/api/trading/order", requireTerminalAuth, async (req: Request, res: Response) => {
  const { mode, symbol, instrumentKey, productType, orderType, initialType, quantity, price, stopLoss, target } = req.body;
  const txType = String(initialType || "BUY").toUpperCase() === "SELL" ? "SELL" : "BUY";
  const orderQty = Number(quantity);
  if (!Number.isFinite(orderQty) || orderQty <= 0) {
    return res.status(400).json({
      success: false,
      error: "Quantity must be greater than 0.",
    });
  }

  if (mode === "PAPER_TRADING") {
    let resolvedKey =
      instrumentKey ||
      getInstrumentKey(symbol);
    if (
      resolvedKey.startsWith("NSE_INDEX|") ||
      resolvedKey.startsWith("BSE_INDEX|") ||
      resolvedKey.startsWith("GLOBAL_INDEX|")
    ) {
      return res.status(400).json({
        success: false,
        error: "Spot Index cannot be traded or short-sold directly. Select a CE/PE strike from the Option Chain.",
      });
    }
    const isOptionSym = /(?:\b|\d)(CE|PE|CALL|PUT)\b/i.test(symbol || "");
    let resolvedExpiryDate: string | undefined;
    let resolvedUnderlyingKey: string | undefined = isOptionSym ? getUnderlyingOptionInstrumentKey(symbol || "") : undefined;
    if (isOptionSym && upstoxConfig.accessToken) {
      const optMeta = await resolveRealOptionContractMetadata(symbol || "", upstoxConfig.accessToken, resolvedKey).catch(() => null);
      if (optMeta) {
        if (!isNumericOptionInstrumentKey(resolvedKey) && optMeta.instrumentKey) {
          resolvedKey = optMeta.instrumentKey;
        }
        resolvedExpiryDate = optMeta.expiryDate || resolvedExpiryDate;
        resolvedUnderlyingKey = optMeta.underlyingInstrumentKey || resolvedUnderlyingKey;
      }
    }
    if (isOptionSym && !resolvedExpiryDate) {
      resolvedExpiryDate = getNextExpiry(symbol || "");
    }
    const prelimOpt = /(?:\b|\d)(CE|PE|CALL|PUT)\b/i.test(symbol || "");
    const normProduct = productType || "INTRADAY";
    const orderPrice = Number(price) || 0;
    const totalOrderCost = orderQty * orderPrice;
    const existingPosIdx = paperPositions.findIndex(
      (p: any) =>
        (p.instrumentKey === resolvedKey || p.symbol === symbol) &&
        (p.productType || "INTRADAY") === normProduct,
    );
    const existingPos = existingPosIdx >= 0 ? paperPositions[existingPosIdx] : null;
    const isClosingExisting = Boolean(
      existingPos &&
        ((txType === "SELL" && (existingPos.type || "BUY") === "BUY") ||
          (txType === "BUY" && existingPos.type === "SELL")),
    );
    const prelimCharges = calculateTradeCharges(orderPrice, orderQty, prelimOpt, orderPrice * 0.55, resolvedKey);
    const liveQuoteLtp = Number(globalLiveQuotes[resolvedKey]?.last_price || 0);

    const validation = validatePaperOrderInput({
      symbol: symbol || "",
      resolvedKey,
      price: orderPrice,
      txType,
      quantity: orderQty,
      isClosing: isClosingExisting,
      roundTripCharges: prelimCharges.roundTripCharges,
      liveQuoteLtp,
    });
    if (!validation.valid) {
      return res.status(400).json({
        success: false,
        error: validation.error,
      });
    }
    const isOpt = validation.isOption;

    if (!isOpt && txType === "SELL" && normProduct === "DELIVERY" && !isClosingExisting) {
      return res.status(400).json({
        success: false,
        error: "Equity short selling is only allowed in INTRADAY (MIS), not DELIVERY (CNC).",
      });
    }

    // Check available paper balance whenever opening or scaling a position (both BUY and opening SELL short)
    if (!isClosingExisting) {
      const balanceResetAt = Number((botConfig as any).paperBalanceResetAt || 0);
      const realizedPnLSum = paperTradeHistory
        .filter((t: any) => {
          if (t.mode && t.mode !== "PAPER_TRADING") return false;
          if (balanceResetAt > 0 && t.closeTime) {
            const closeMs = new Date(t.closeTime).getTime();
            if (Number.isFinite(closeMs) && closeMs > 0 && closeMs <= balanceResetAt) return false;
          }
          return true;
        })
        .reduce((sum: number, t: any) => sum + Number(t.netRealizedPnL ?? t.realizedPnL ?? 0), 0);
      const openPositionsCost = paperPositions
        .filter((p: any) => !p.mode || p.mode === "PAPER_TRADING")
        .reduce((sum: number, p: any) => sum + (Number(p.buyPrice || 0) * Number(p.quantity || 1)), 0);
      const availablePaperCash = Math.max(0, getPaperInitialCapital() + realizedPnLSum - openPositionsCost);
      const charges = calculateTradeCharges(orderPrice, orderQty, isOpt, orderPrice * 1.25, resolvedKey);
      const totalRequired = totalOrderCost + charges.roundTripCharges;
      if (totalRequired > availablePaperCash) {
        return res.status(400).json({
          success: false,
          error: `Insufficient paper balance! Required: ₹${totalRequired.toFixed(2)} (Premium: ₹${totalOrderCost.toFixed(2)} + Charges: ₹${charges.roundTripCharges.toFixed(2)}), but available paper balance is only ₹${availablePaperCash.toFixed(2)}. Order rejected.`,
        });
      }
    }

    const newPosId = existingPos?.id || "POS" + Date.now();
    const newOrder: Record<string, any> = {
      id: "ORD" + Date.now(),
      orderId: "PAP_" + Date.now().toString().slice(-6),
      positionId: newPosId,
      symbol,
      instrumentKey: resolvedKey,
      transactionType: txType,
      type: txType,
      orderType: orderType || "MARKET",
      productType: normProduct,
      quantity: orderQty,
      buyPrice: isClosingExisting && existingPos ? existingPos.buyPrice : orderPrice,
      price: orderPrice,
      executedPrice: orderPrice,
      status: "COMPLETE",
      timestamp: formatIstTimeString(),
      time: new Date().toISOString(),
      mode: "PAPER_TRADING",
      isOption: isOpt,
    };
    paperOrders.unshift(newOrder);
    if (paperOrders.length > 200) paperOrders.length = 200;

    // Add or update paper positions
    if (existingPos) {
      if (isClosingExisting) {
        const closeQty = Math.min(existingPos.quantity, orderQty);
        const isShortPos = existingPos.type === "SELL";
        const realized = isShortPos
          ? (Number(existingPos.buyPrice || 0) - orderPrice) * closeQty
          : (orderPrice - Number(existingPos.buyPrice || 0)) * closeQty;
        const sqCharges = calculateTradeCharges(
          isShortPos ? orderPrice : Number(existingPos.buyPrice || 0),
          Math.max(1, closeQty),
          isOpt,
          isShortPos ? Number(existingPos.buyPrice || 0) : orderPrice,
          resolvedKey,
        );
        const closedSnapshot = {
          ...existingPos,
          quantity: closeQty,
          sellPrice: orderPrice,
          realizedPnL: Number(realized.toFixed(2)),
          brokerageCharges: sqCharges.roundTripCharges,
          netRealizedPnL: Number((realized - sqCharges.roundTripCharges).toFixed(2)),
          closeTime: new Date().toISOString(),
          mode: "PAPER_TRADING",
        };
        newOrder.sellPrice = orderPrice;
        newOrder.realizedPnL = closedSnapshot.realizedPnL;
        newOrder.brokerageCharges = closedSnapshot.brokerageCharges;
        newOrder.netRealizedPnL = closedSnapshot.netRealizedPnL;

        const entryTxType = isShortPos ? "SELL" : "BUY";
        const matchingEntryOrder = paperOrders.find(
          (o: any) =>
            o.id !== newOrder.id &&
            (!o.mode || o.mode === "PAPER_TRADING") &&
            (o.transactionType === entryTxType || o.type === entryTxType) &&
            (o.positionId === existingPos.id || (o.symbol === existingPos.symbol && !o.sellPrice)),
        );
        if (matchingEntryOrder) {
          matchingEntryOrder.positionId = existingPos.id;
          matchingEntryOrder.sellPrice = orderPrice;
          matchingEntryOrder.realizedPnL = closedSnapshot.realizedPnL;
          matchingEntryOrder.brokerageCharges = closedSnapshot.brokerageCharges;
          matchingEntryOrder.netRealizedPnL = closedSnapshot.netRealizedPnL;
        }

        recordClosedTradeToHistory(paperTradeHistory, closedSnapshot);
        existingPos.quantity -= closeQty;
        if (existingPos.quantity <= 0) {
          paperPositions.splice(existingPosIdx, 1);
        }
      } else {
        const totalCost = existingPos.buyPrice * existingPos.quantity + orderPrice * orderQty;
        existingPos.quantity += orderQty;
        existingPos.buyPrice = Number((totalCost / (existingPos.quantity || 1)).toFixed(2));
        existingPos.currentLTP = orderPrice;
      }
    } else {
      paperPositions.push({
        id: newPosId,
        openedAtMs: Date.now(),
        symbol,
        instrumentKey: resolvedKey,
        ...(resolvedUnderlyingKey ? { underlyingInstrumentKey: resolvedUnderlyingKey } : {}),
        ...(resolvedExpiryDate ? { expiryDate: resolvedExpiryDate } : {}),
        productType: normProduct,
        quantity: orderQty,
        buyPrice: orderPrice,
        currentLTP: orderPrice,
        pnl: 0,
        pnlPercent: 0,
        stopLoss,
        target,
        type: txType,
        mode: "PAPER_TRADING",
        openedAt: formatIstTimeString(),
        isOption: isOpt,
      });
    }
    savePostgresDb().catch(() => { /* ignore */ });
    return res.json({ success: true, order: newOrder, positions: paperPositions });
  }
  if (mode === "UPSTOX_LIVE") {
    const headerToken = req.headers.authorization?.replace("Bearer ", "").trim() || "";
    const token =
      headerToken && !invalidTokens.has(headerToken)
        ? headerToken
        : upstoxConfig.accessToken;
    if (!token || invalidTokens.has(token)) {
      return res
        .status(401)
        .json({ success: false, error: "Upstox Token missing or expired" });
    }

    // Attempt real order
    try {
      const { instrumentKey, productType, orderType, triggerPrice, is_amo } = req.body;
      let instrKey = instrumentKey || getInstrumentKey(symbol);
      if (!instrKey.includes("|")) {
        if (/(?:\b|\d)(CE|PE)\b/.test(symbol)) instrKey = "NSE_FO|" + symbol;
        else if (symbol.includes("CRUDEOIL")) instrKey = "MCX_FO|" + symbol;
        else instrKey = "NSE_EQ|" + symbol;
      }
      if (isCorruptedDoubleOptionSymbol(symbol || "")) {
        return res.status(400).json({
          success: false,
          error: `Invalid multi-strike option symbol "${symbol}". Select a single CE or PE strike.`,
        });
      }
      if (
        instrKey.startsWith("NSE_INDEX|") ||
        instrKey.startsWith("BSE_INDEX|") ||
        instrKey.startsWith("GLOBAL_INDEX|")
      ) {
        return res.status(400).json({
          success: false,
          error: "Spot Index cannot be traded or short-sold directly. Select a CE/PE strike from the Option Chain.",
        });
      }

      // If it looks like NSE_EQ|SYMBOL (not an ISIN INE...), check Upstox holdings for exact ISIN instrument_token
      if (instrKey.startsWith("NSE_EQ|") && !instrKey.includes("INE")) {
        try {
          const hRes = await fetch("https://api.upstox.com/v2/portfolio/long-term-holdings", {
            headers: {
              Authorization: `Bearer ${token}`,
              Accept: "application/json",
              "Api-Version": "2.0",
            },
          });
          const hData = await hRes.json();
          if (hData.status === "success" && Array.isArray(hData.data)) {
            const matchedH = hData.data.find(
              (item: any) =>
                (item.trading_symbol || item.tradingsymbol || "").toUpperCase() ===
                String(symbol).toUpperCase(),
            );
            if (matchedH?.instrument_token) {
              instrKey = matchedH.instrument_token;
            }
          }
        } catch {
      // Ignored
    }
      }

      const upstoxProduct = productType === "INTRADAY" ? "I" : "D";
      const upstoxOrderType =
        orderType === "LIMIT" || orderType === "SL" || orderType === "SL-M"
          ? orderType
          : Number(price) > 0
            ? "LIMIT"
            : "MARKET";

      const data = await placeUpstoxOrderIpv4({
        quantity: orderQty,
        product: upstoxProduct,
        validity: "DAY",
        price: upstoxOrderType === "MARKET" || upstoxOrderType === "SL-M" ? 0 : Number((Math.round(Number(price || 0) * 20) / 20).toFixed(2)),
        tag: "manual_ui_order",
        instrument_token: instrKey,
        order_type: upstoxOrderType,
        transaction_type: txType,
        disclosed_quantity: 0,
        trigger_price: Number(triggerPrice) > 0 ? Number((Math.round(Number(triggerPrice) * 20) / 20).toFixed(2)) : 0,
        is_amo: Boolean(is_amo),
      }, token);
      if (data.status === "success") {
        paperOrders.unshift({
          id: "ORD" + Date.now(),
          orderId: data.data?.order_id || "LIVE_" + Date.now().toString().slice(-6),
          symbol,
          instrumentKey: instrKey,
          transactionType: txType,
          type: txType,
          orderType: upstoxOrderType,
          productType: productType || "INTRADAY",
          quantity: orderQty,
          price: Number(price) || 0,
          executedPrice: Number(price) || 0,
          status: "COMPLETE",
          timestamp: formatIstTimeString(),
          time: new Date().toISOString(),
          mode: "UPSTOX_LIVE",
        });
        if (paperOrders.length > 200) paperOrders.length = 200;
        savePostgresDb().catch(() => { /* ignore */ });
        return res.json({ success: true, order: data.data });
      } else {
        if (isUpstoxAuthFailureError(200, data)) {
          invalidTokens.add(token);
        }
        let errDetail = data.errors?.[0]?.message || data.message || "Order failed";
        if (errDetail.includes("static IP") || errDetail.includes("UDAPI1154")) {
          const detectedIp = await getDetectedContainerIp();
          errDetail = `Upstox Static IP error: Whitelist ${detectedIp || "container IP"} in Upstox Developer Console. (${errDetail})`;
        }
        botLogs.unshift({
          id: Date.now().toString(),
          time: formatIstTimeString(),
          message: `[MANUAL LIVE ORDER REJECTED] ${symbol}: ${errDetail}`,
          type: "ERROR",
        });
        if (botLogs.length > 200) botLogs.length = 200;
        return res.status(400).json({
          success: false,
          error: errDetail,
        });
      }
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err.message });
    }
  }
  res.json({ success: false, error: "Invalid mode" });
});
}
