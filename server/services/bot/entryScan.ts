// Bot entry-scan phase: circuit-breaker gating, market-hours checks, signal
// generation and live/paper order placement for new trades.
import {
  botConfig,
  botSignals,
  paperPositions,
  paperTradeHistory,
  recentClosedStrikes,
  getLastFullEntryScanAtMs,
  setLastFullEntryScanAtMs,
  getLastTradeExitTime,
  getCachedUpstoxLiveMargin,
  setCachedUpstoxLiveMargin,
  setLatestMultiIndexAlphaMatrix,
} from '../../state';
import { resilientFetchJson } from '../../lib/http';
import { parseUpstoxFundsData } from '.././upstoxTransport';
import { getPaperInitialCapital } from '.././persistence';

import {
  refreshLiveDayClosedTrades,
  computeSessionCircuitMetrics,
  getTradeNetPnL,
} from './entryScan/sessionCircuit';
import { computeEffectiveCapital } from './entryScan/capitalSizing';
import { resolveScanIndices } from './entryScan/scanIndices';
import { rankAlphaCandidates } from './entryScan/alphaMatrix';
import { executeTopCandidates } from './entryScan/executeCandidates';
import { scanIndexCandidates } from './entryScan/scanIndexCandidates';
import type { SizedOptionCandidate } from './entryScan/tradeTypes';
import {
  computeConcurrentSlots,
  computePerTradeCapitalBudget,
} from './entryScan/concurrentAllocation';
import {
  GLOBAL_POST_EXIT_COOLDOWN_MS,
  QUICK_SL_WHIPSAW_COOLDOWN_MS,
  CONSECUTIVE_LOSS_GLOBAL_COOLDOWN_MS,
  PROFIT_POST_EXIT_COOLDOWN_MS,
  MAX_QUALITY_TRADES_PER_DAY,
} from './antiChurn';
import {
  buildMarketScanStatusLog,
  shouldEmitThrottledLog,
} from './entryScan/scanVisibility';
import { botLogs } from '../../state';
import { formatIstTimeString } from '../../lib/history/timeUtils';

const lastIdleScanLogMap: Record<string, number> = {};

let cachedLiveDayClosedTrades: { timestamp: number; token: string; trades: any[] } = {
  timestamp: 0,
  token: '',
  trades: [],
};

export async function runEntryScan(ctx: {
  token: string;
  activePositions: any[];
  liveQuotesMap: any;
  nowIst: Date;
}): Promise<void> {
  const { token, activePositions, liveQuotesMap, nowIst } = ctx;
  cachedLiveDayClosedTrades = await refreshLiveDayClosedTrades(cachedLiveDayClosedTrades, token);

  const {
    resetCutoff,
    activeSessionTrades,
    todayOptionLossCount,
    maxAllowedOptionLosses,
    todayRealizedPnL,
    liveOrPaperCapForCircuit,
    isSmallCapForCircuit,
    dynamicDailyLossLimit,
  } = computeSessionCircuitMetrics(cachedLiveDayClosedTrades);

  // Enforce 3-minute global post-exit cooldown so fresh 1m/3m candles settle before new entries
  const nowCooldownCheckMs = Date.now();
  const sortedRecentTrades = activeSessionTrades
    .map((t: any) => {
      const openTs = t.openTime ? new Date(t.openTime).getTime() : Number(t.openedAtMs || 0);
      const closeTs = t.closeTime ? new Date(t.closeTime).getTime() : 0;
      return {
        ts: closeTs,
        holdSeconds: openTs > 0 && closeTs > openTs ? (closeTs - openTs) / 1000 : 999,
        net: getTradeNetPnL(t),
      };
    })
    .sort((a: any, b: any) => b.ts - a.ts);
  let trailingConsecutiveLosses = 0;
  for (const t of sortedRecentTrades) {
    if (t.net < 0) trailingConsecutiveLosses++;
    else break;
  }
  const latestLiveExitTrade = sortedRecentTrades[0];
  const latestClosedMeta = Object.values(recentClosedStrikes).sort(
    (a: any, b: any) => (b?.exitTime || 0) - (a?.exitTime || 0),
  )[0] as any;
  const latestClosedTs = latestClosedMeta?.exitTime || 0;
  const liveExitTs = latestLiveExitTrade?.ts || 0;
  const effectiveLastExitMs = Math.max(getLastTradeExitTime(), liveExitTs, latestClosedTs);
  const latestExitWasProfit =
    latestClosedTs >= liveExitTs && latestClosedMeta
      ? Number(latestClosedMeta?.netRealizedPnL ?? 0) > 0
      : Number(latestLiveExitTrade?.net ?? 0) > 0;
  const latestWasQuickSlWhipsaw =
    !latestExitWasProfit &&
    Number(latestLiveExitTrade?.holdSeconds ?? 999) <= 60;
  const requiredCooldownMs = latestExitWasProfit
    ? PROFIT_POST_EXIT_COOLDOWN_MS
    : trailingConsecutiveLosses >= 2
      ? CONSECUTIVE_LOSS_GLOBAL_COOLDOWN_MS
      : latestWasQuickSlWhipsaw
        ? QUICK_SL_WHIPSAW_COOLDOWN_MS
        : GLOBAL_POST_EXIT_COOLDOWN_MS;
  const isInPostExitCooldown =
    effectiveLastExitMs > 0 && nowCooldownCheckMs - effectiveLastExitMs < requiredCooldownMs;

  // Check Market Open Time Window (09:15 AM to 14:59 PM IST for NEW NSE/BSE Options entries).
  // Cut off fresh entries 25 min before 15:25 IST EOD auto square-off so trades have runway.
  const currentHour = nowIst.getHours();
  const currentMinute = nowIst.getMinutes();
  const currentDay = nowIst.getDay(); // 0: Sun, 6: Sat
  const isTradingDay = currentDay >= 1 && currentDay <= 5;
  const isNseTradingHours =
    (currentHour > 9 || (currentHour === 9 && currentMinute >= 15)) && currentHour < 15;
  const isTradingHours = isNseTradingHours;

  const scanIntervalMs = token ? 4500 : 8000;
  const elapsedSinceLastScan = Date.now() - getLastFullEntryScanAtMs();
  const shouldRunEntryScanThisTick = elapsedSinceLastScan >= scanIntervalMs;
  if ((token || botConfig.mode === 'PAPER_TRADING') && shouldRunEntryScanThisTick) {
    setLastFullEntryScanAtMs(Date.now());
    // Fetch live Upstox available margin (cached 5s to avoid 429 on 200ms loop)
    let liveAvailableMargin = getCachedUpstoxLiveMargin().margin;
    if (token && Date.now() - getCachedUpstoxLiveMargin().timestamp > 5000) {
      try {
        const fundsData: any = await resilientFetchJson(
          'https://api.upstox.com/v2/user/get-funds-and-margin?segment=SEC',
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
        if (fundsData?.status === 'success' && fundsData?.data) {
          const parsedFunds = parseUpstoxFundsData(fundsData);
          liveAvailableMargin = parsedFunds.usableCash;
          setCachedUpstoxLiveMargin({
            timestamp: Date.now(),
            margin: liveAvailableMargin,
            utilizedMargin: parsedFunds.utilizedMargin,
            payin: parsedFunds.payin,
            payout: parsedFunds.payout,
          });
        }
      } catch {
        // Ignored
      }
    }

    // Strict capital separation: UPSTOX_LIVE uses only real Upstox cash, PAPER uses virtual funds.
    // A manual override (> 0) caps either source.
    const configuredCap = Number((botConfig as any).maxCapitalPerTrade || 0);
    const effectiveCapital = computeEffectiveCapital({
      mode: botConfig.mode,
      configuredCap,
      liveAvailableMargin,
      initialCapital: getPaperInitialCapital(),
      paperBalanceResetAt: Number((botConfig as any).paperBalanceResetAt || 0),
      openPaperPositions: paperPositions,
      paperTradeHistory,
    });

    const scanIndices = resolveScanIndices(botConfig);

    // PASS 1: Collect verified real option candidates across all scanned indices to compare institutional alpha
    const marketAlphaCandidates: SizedOptionCandidate[] = [];
    const currentTickMultiIndexComparison: any[] = [];

    // Unlimited profitable trades per day: winning days never get capped.
    // Only pause new entries if the day is net negative AND hits max losing trades.
    const maxDailyLossTrades = Math.max(
      3,
      Number((botConfig as any).maxDailyLossTrades || MAX_QUALITY_TRADES_PER_DAY),
    );
    const isDailyTradeLimitReached =
      todayRealizedPnL < 0 && todayOptionLossCount >= maxDailyLossTrades;
    const userConfiguredMax = Number((botConfig as any).maxConcurrentTrades ?? 0);
    const { maxAllowedConcurrent, remainingSlots } = computeConcurrentSlots({
      effectiveCapital,
      userConfiguredMax,
      openPositionsCount: activePositions.length,
      mode: botConfig.mode,
    });
    const slotCapitalBudget = computePerTradeCapitalBudget({
      effectiveCapital,
      remainingSlots,
    });

    const canFallbackToFullCapital =
      slotCapitalBudget < effectiveCapital &&
      effectiveCapital > 0 &&
      remainingSlots > 1;

    await scanIndexCandidates({
      token,
      scanIndices,
      activePositions,
      activeSessionTrades,
      liveQuotesMap,
      effectiveCapital: slotCapitalBudget,
      remainingConcurrentSlots: remainingSlots,
      allowShortfallLog: !canFallbackToFullCapital,
      isDailyTradeLimitReached,
      isInPostExitCooldown,
      isTradingDay,
      isTradingHours,
      marketAlphaCandidates,
      currentTickMultiIndexComparison,
    });

    if (marketAlphaCandidates.length === 0 && canFallbackToFullCapital) {
      currentTickMultiIndexComparison.length = 0;
      await scanIndexCandidates({
        token,
        scanIndices,
        activePositions,
        activeSessionTrades,
        liveQuotesMap,
        effectiveCapital,
        remainingConcurrentSlots: 1,
        allowShortfallLog: true,
        isDailyTradeLimitReached,
        isInPostExitCooldown,
        isTradingDay,
        isTradingHours,
        marketAlphaCandidates,
        currentTickMultiIndexComparison,
      });
    }

    // Update global multi-index comparative alpha matrix & rank indices
    if (currentTickMultiIndexComparison.length > 0) {
      setLatestMultiIndexAlphaMatrix(rankAlphaCandidates(currentTickMultiIndexComparison));
    }

    if (
      isTradingDay &&
      isTradingHours &&
      marketAlphaCandidates.length === 0 &&
      activePositions.length === 0 &&
      currentTickMultiIndexComparison.length > 0 &&
      shouldEmitThrottledLog(lastIdleScanLogMap, 'market-idle-scan', Date.now(), 180_000)
    ) {
      const statusMsg = buildMarketScanStatusLog({
        mode: botConfig.mode,
        effectiveCapital,
        rows: currentTickMultiIndexComparison,
        dailyLossLocked: Boolean(botConfig.dailyLossLocked),
        isInPostExitCooldown,
      });
      if (statusMsg) {
        botLogs.unshift({
          id: `${Date.now()}-scan`,
          time: formatIstTimeString(),
          message: statusMsg,
          type: botConfig.dailyLossLocked ? 'WARN' : 'INFO',
        });
        if (botLogs.length > 200) botLogs.length = 200;
      }
    }

    // PASS 2: Multi-Index Alpha Comparison & Concurrent Multi-Slot Execution
    await executeTopCandidates({
      token,
      marketAlphaCandidates,
      activePositions,
      maxAllowedConcurrent,
      effectiveCapital,
      isDailyTradeLimitReached,
      isInPostExitCooldown,
      isTradingDay,
      isTradingHours,
      liveAvailableMargin,
    });
  }
}
