// Sanitizes persisted bot/Upstox config and reconciles paper trading state on load.
import { calculateTradeCharges } from '../../src/utils/indicators';
import { botConfig, upstoxConfig, paperOrders, paperPositions, paperTradeHistory } from '../state';
import { enforceOptionsOnlyConfig } from '../lib/optionTradeRules';
import { isCorruptedDoubleOptionSymbol } from '../lib/optionTradeRules/paperOrder';
import { isJwtTokenActuallyExpired, loadTokenBackupFromDisk } from '../lib/tokens';
import { resolveUpstoxRedirectUri } from '../lib/upstoxRedirect';
import { resolveExecutionModeAfterTokenActivation } from './tokenActivationState';

export function sanitizeLoadedState() {
  if (
    !upstoxConfig.redirectUri ||
    upstoxConfig.redirectUri.includes('localhost') ||
    upstoxConfig.redirectUri.includes('127.0.0.1')
  ) {
    upstoxConfig.redirectUri = resolveUpstoxRedirectUri();
  }
  if (!upstoxConfig.apiKey) {
    upstoxConfig.apiKey = process.env.UPSTOX_API_KEY || '';
  }
  if (!upstoxConfig.apiSecret || upstoxConfig.apiSecret.includes('•')) {
    upstoxConfig.apiSecret = process.env.UPSTOX_API_SECRET || '';
  }
  if (!upstoxConfig.mobile || String(upstoxConfig.mobile).replace(/\D+/g, '').length !== 10) {
    upstoxConfig.mobile = process.env.UPSTOX_MOBILE || '';
  }
  if (!upstoxConfig.pin) {
    upstoxConfig.pin = process.env.UPSTOX_PIN || '';
  }
  if (!upstoxConfig.outboundProxyUrl) {
    upstoxConfig.outboundProxyUrl = process.env.UPSTOX_PROXY_URL || '';
  }
  botConfig.maxOptionLossCount = Math.min(
    10,
    Math.max(1, Number(botConfig.maxOptionLossCount || 3)),
  );
  // Maintain clean position state (and purge corrupted multi-strike positions like "NIFTY 25400 CE 23500 CE")
  const droppedCorruptPosIds = new Set<string>();
  if (Array.isArray(paperPositions)) {
    paperPositions.splice(
      0,
      paperPositions.length,
      ...paperPositions.filter((p) => {
        if (!p || !p.instrumentKey || String(p.instrumentKey).includes('INDEX')) return false;
        if (Number(p.quantity || 0) <= 0 || Number(p.buyPrice || 0) <= 0) return false;
        if (isCorruptedDoubleOptionSymbol(String(p.symbol || ''))) {
          if (p.id) droppedCorruptPosIds.add(String(p.id));
          return false;
        }
        return true;
      }),
    );
  }
  if (droppedCorruptPosIds.size > 0 && Array.isArray(paperOrders)) {
    paperOrders.forEach((o) => {
      if (o && (droppedCorruptPosIds.has(String(o.positionId || '')) || isCorruptedDoubleOptionSymbol(String(o.symbol || ''))) && !o.sellPrice) {
        o.status = 'CANCELLED';
      }
    });
  }
  if (Array.isArray(paperTradeHistory)) {
    paperTradeHistory.splice(
      0,
      paperTradeHistory.length,
      ...paperTradeHistory.filter((t) => t && Number(t.quantity || 0) > 0),
    );
    paperTradeHistory.forEach((t) => {
      // Ensure every closed trade has brokerageCharges and netRealizedPnL populated
      const qty = Math.max(1, Number(t.quantity || 1));
      const buyPx = Number(t.buyPrice || 0);
      const sellPx = Number(t.sellPrice || t.currentLTP || buyPx);
      const isShort = t.type === 'SELL';
      const fallbackGross = isShort ? (buyPx - sellPx) * qty : (sellPx - buyPx) * qty;
      const gross = Number(t.realizedPnL ?? fallbackGross);
      const isOpt = Boolean(
        t.isOption ||
          /\b(CE|PE)\b/i.test(String(t.symbol || '')) ||
          String(t.instrumentKey || '').includes('FO'),
      );
      const chg = calculateTradeCharges(
        isShort ? sellPx : buyPx,
        qty,
        isOpt,
        isShort ? buyPx : sellPx,
        t.instrumentKey || t.symbol,
      );
      if (!t.brokerageCharges || Number(t.brokerageCharges) === 0) {
        t.brokerageCharges = chg.roundTripCharges;
      }
      t.netRealizedPnL = Number((gross - Number(t.brokerageCharges)).toFixed(2));
    });
  }
  if (Array.isArray(paperOrders)) {
    paperOrders.splice(
      0,
      paperOrders.length,
      ...paperOrders.filter((o) => o && Number(o.quantity || 0) > 0),
    );
    // Pair every BUY and SELL order with its exact trade history entry within the same execution mode
    if (Array.isArray(paperTradeHistory)) {
      paperOrders.forEach((ord) => {
        const ordMode = ord.mode || 'PAPER_TRADING';
        const ordTimeMs = ord.time ? new Date(ord.time).getTime() : 0;
        const isBuy = (ord.transactionType || ord.type) === 'BUY';
        const execPx = Number(ord.executedPrice || ord.price || 0);
        const matchedTrade = paperTradeHistory.find((t) => {
          const tMode = t.mode || 'PAPER_TRADING';
          if (tMode !== ordMode) return false;
          if (t.symbol !== ord.symbol) return false;
          if (ord.positionId && t.id === ord.positionId) return true;
          if (ord.positionId && t.id && ord.positionId !== t.id) return false;
          const isShortTrade = t.type === 'SELL';
          if (isShortTrade) {
            if (!isBuy && Math.abs(Number(t.buyPrice || 0) - execPx) < 0.05) return true;
            if (isBuy && Math.abs(Number(t.sellPrice || 0) - execPx) < 0.05) return true;
          } else {
            if (isBuy && Math.abs(Number(t.buyPrice || 0) - execPx) < 0.05) return true;
            if (!isBuy && Math.abs(Number(t.sellPrice || 0) - execPx) < 0.05) return true;
          }
          const closeMs = t.closeTime ? new Date(t.closeTime).getTime() : 0;
          return ordTimeMs > 0 && closeMs > 0 && Math.abs(closeMs - ordTimeMs) < 15 * 60 * 1000;
        });
        if (matchedTrade) {
          ord.positionId = matchedTrade.id;
          ord.buyPrice = matchedTrade.buyPrice;
          ord.sellPrice = matchedTrade.sellPrice;
          ord.realizedPnL = matchedTrade.realizedPnL;
          ord.brokerageCharges = matchedTrade.brokerageCharges;
          ord.netRealizedPnL = matchedTrade.netRealizedPnL;
        }
      });
    }
  }
  if (!upstoxConfig.accessToken || isJwtTokenActuallyExpired(upstoxConfig.accessToken)) {
    if (
      process.env.UPSTOX_ACCESS_TOKEN &&
      !isJwtTokenActuallyExpired(process.env.UPSTOX_ACCESS_TOKEN)
    ) {
      upstoxConfig.accessToken = process.env.UPSTOX_ACCESS_TOKEN.trim();
    } else {
      const backupTok = loadTokenBackupFromDisk();
      if (backupTok) {
        upstoxConfig.accessToken = backupTok;
      } else {
        upstoxConfig.accessToken = '';
      }
    }
  }
  if (upstoxConfig.accessToken && !isJwtTokenActuallyExpired(upstoxConfig.accessToken)) {
    if (!upstoxConfig.userName && process.env.UPSTOX_USER_NAME) {
      upstoxConfig.userName = process.env.UPSTOX_USER_NAME;
    }
    if (!upstoxConfig.userClientCode && (process.env.UPSTOX_CLIENT_CODE || process.env.UPSTOX_ID)) {
      upstoxConfig.userClientCode =
        process.env.UPSTOX_CLIENT_CODE || process.env.UPSTOX_ID || '';
    }
    if (!upstoxConfig.userEmail && process.env.UPSTOX_USER_EMAIL) {
      upstoxConfig.userEmail = process.env.UPSTOX_USER_EMAIL;
    }
  }
  botConfig.mode = resolveExecutionModeAfterTokenActivation(
    botConfig.mode,
    botConfig.userExplicitlySelectedMode,
  );
  if (!Number.isFinite(Number(botConfig.stopLossPercent)) || Number(botConfig.stopLossPercent) <= 0) {
    botConfig.stopLossPercent = 12.0;
  }
  botConfig.minConfidence = Math.max(0, Math.min(95, Number(botConfig.minConfidence ?? 72)));
  botConfig.minOptionProfitAmount = Math.max(350, Number(botConfig.minOptionProfitAmount || 350));
  enforceOptionsOnlyConfig(botConfig);
  if (botConfig.dailyLossLocked) {
    const lockedAtMs = Number((botConfig as any).circuitBreakerLockedAt || 0);
    const todayIstDate = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    const lockedIstDate =
      lockedAtMs > 0
        ? new Date(lockedAtMs).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
        : todayIstDate;
    if (lockedAtMs > 0 && lockedIstDate < todayIstDate) {
      botConfig.dailyLossLocked = false;
      botConfig.enabled = true;
      (botConfig as any).circuitBreakerResetAt = Date.now();
    }
  }
}
