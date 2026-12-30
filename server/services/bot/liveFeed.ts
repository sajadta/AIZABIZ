// Bot tick live-feed phase: resolves active positions, refreshes live quotes/LTP
// and computes the IST clock + EOD square-off flag used by the rest of the tick.
import { botConfig, upstoxConfig, botSignals, paperPositions, globalLiveQuotes, livePositionStateTracker, pendingClosedPositions, lastQuotesCache, getLastQuotesCache, getCachedUpstoxLivePositions, setCachedUpstoxLivePositions } from "../../state";
import { resilientFetch, resilientFetchJson } from "../../lib/http";
import { normalizeUpstoxShortTermPosition, findOpenFifoLotForRawPosition } from "../../lib/portfolioNormalize";
import { getCachedLiveDayOrders, computeOpenFifoPositionsFromOrders } from "../../lib/upstoxHistory";
import { fetchRealNseQuotesFallback, isQuotesRateLimited, markQuotesRateLimited, syncGlobalQuotesFromMap } from "../marketData";
import { isNumericOptionInstrumentKey, resolveRealOptionInstrumentKey } from "../../lib/instruments";

export interface BotTickContext {
  token: string;
  activePositions: any[];
  liveQuotesMap: any;
  nowIst: Date;
  isEodSquareOff: boolean;
}

const attemptedOptionKeyRepairAt: Record<string, number> = {};

export async function prepareTickContext(): Promise<BotTickContext | null> {
  let activePositions: any[] =
    botConfig.mode === "PAPER_TRADING" ? [...paperPositions] : [];

  // Fetch live positions if in UPSTOX_LIVE mode (cached for 2s so 1s loop never triggers 429)
  if (botConfig.mode === "UPSTOX_LIVE" && upstoxConfig.accessToken) {
    try {
      if (Date.now() - getCachedUpstoxLivePositions().timestamp < 3500) {
        activePositions = getCachedUpstoxLivePositions().list;
      } else {
        setCachedUpstoxLivePositions({ ...getCachedUpstoxLivePositions(), timestamp: Date.now() });
        const [pData, dayOrders]: [any, any[]] = await Promise.all([
          resilientFetchJson(
            "https://api.upstox.com/v2/portfolio/short-term-positions",
            {
              headers: {
                Authorization: `Bearer ${upstoxConfig.accessToken}`,
                Accept: "application/json",
                "Api-Version": "2.0",
              },
            },
            1,
            4000,
          ),
          getCachedLiveDayOrders(upstoxConfig.accessToken, 2500),
        ]);
        if (pData?.status === "success" && pData?.data) {
          const openLotsMap = computeOpenFifoPositionsFromOrders(dayOrders);
          const nowMs = Date.now();
          for (const pk of Object.keys(pendingClosedPositions)) {
            if (nowMs - pendingClosedPositions[pk] > 25000) {
              delete pendingClosedPositions[pk];
            }
          }
          activePositions = pData.data
            .map((p: any) => {
              const baseKey = p.instrument_token || p.trading_symbol;
              const prodCode = String(p.product || "D").toUpperCase() === "I" ? "I" : "D";
              const trackerKey = `${baseKey}|${prodCode}`;
              if (pendingClosedPositions[trackerKey] && nowMs - pendingClosedPositions[trackerKey] < 20000) {
                return null;
              }
              const lotCost = findOpenFifoLotForRawPosition(p, openLotsMap);
              const prelim = normalizeUpstoxShortTermPosition(p, undefined, lotCost);
              if (!prelim) return null;

              const existingTracker = livePositionStateTracker[trackerKey];
              const priceShiftThreshold = Math.max(0.5, Number(existingTracker?.entryBuyPrice || 0) * 0.02);
              const isMaterialBuyPriceChange =
                existingTracker &&
                Math.abs(Number(existingTracker.entryBuyPrice || 0) - prelim.buyPrice) > priceShiftThreshold;
              const isStrictlyNewerTrade =
                existingTracker &&
                prelim.openedAtMs &&
                existingTracker.entryOpenedAtMs &&
                prelim.openedAtMs - existingTracker.entryOpenedAtMs > 60000;
              const isFreshReEntry =
                !existingTracker || isMaterialBuyPriceChange || isStrictlyNewerTrade;

              if (isFreshReEntry) {
                livePositionStateTracker[trackerKey] = {
                  openedAtMs: prelim.openedAtMs || Date.now(),
                  entryOpenedAtMs: prelim.openedAtMs || Date.now(),
                  entryBuyPrice: prelim.buyPrice,
                  highestLTP: Math.max(prelim.buyPrice, prelim.currentLTP),
                  highestPnl: 0,
                  highestNetPnl: 0,
                  lockedStopLossPrice: undefined,
                  _slBreachAtMs: 0,
                };
              }
              const tracker = livePositionStateTracker[trackerKey];
              if (prelim.openedAtMs && (!tracker.openedAtMs || prelim.openedAtMs < tracker.openedAtMs)) {
                tracker.openedAtMs = prelim.openedAtMs;
              }
              tracker.highestLTP = Math.max(tracker.highestLTP, prelim.buyPrice, prelim.currentLTP);
              return normalizeUpstoxShortTermPosition(p, tracker, lotCost);
            })
            .filter((p: any): p is NonNullable<typeof p> => p !== null);
          setCachedUpstoxLivePositions({ timestamp: Date.now(), list: activePositions });
        } else {
          setCachedUpstoxLivePositions({ ...getCachedUpstoxLivePositions(), timestamp: Date.now() });
        }
      }
    } catch (err) {
      setCachedUpstoxLivePositions({ ...getCachedUpstoxLivePositions(), timestamp: Date.now() });
      console.error("Error fetching live positions for bot:", err);
    }
  }

  let currentLiveQuote = 24200; // Fallback

  // Fetch live quotes to update PNL + Corporate Heavyweights + Active Option Positions on EVERY tick!
  const token = upstoxConfig.accessToken;
  if (!token && botConfig.mode === "UPSTOX_LIVE") {
    botSignals.length = 0;
    return null;
  }
  if (token && botConfig.mode === "PAPER_TRADING" && paperPositions.length > 0) {
    for (const pos of paperPositions) {
      const isOpt = Boolean(pos?.isOption || /\b(CE|PE|CALL|PUT)\b/i.test(String(pos?.symbol || "")));
      if (isOpt && !isNumericOptionInstrumentKey(pos.instrumentKey)) {
        const repairId = String(pos.id || pos.symbol);
        if (!attemptedOptionKeyRepairAt[repairId] || Date.now() - attemptedOptionKeyRepairAt[repairId] > 60000) {
          attemptedOptionKeyRepairAt[repairId] = Date.now();
          const realKey = await resolveRealOptionInstrumentKey(pos.symbol, token, pos.instrumentKey).catch(() => null);
          if (realKey) {
            pos.instrumentKey = realKey;
          }
        }
      }
    }
  }
  let instruments = [
    (botConfig as any).selectedInstrumentKey || "NSE_INDEX|Nifty 50",
    "NSE_INDEX|Nifty 50",
    "NSE_INDEX|Nifty Bank",
    "BSE_INDEX|SENSEX",
    "NSE_INDEX|Nifty Fin Service",
    "NSE_INDEX|NIFTY MID SELECT",
    "BSE_INDEX|BANKEX",
    "NSE_INDEX|India VIX",
    "NSE_EQ|INE040A01034", // HDFCBANK
    "NSE_EQ|INE002A01018", // RELIANCE
    "NSE_EQ|INE090A01021", // ICICIBANK
    "NSE_EQ|INE009A01021", // INFY
    "NSE_EQ|INE467B01029", // TCS
    "NSE_EQ|INE154A01025", // ITC
    "NSE_EQ|INE018A01030", // LT
    "NSE_EQ|INE062A01020", // SBIN
    "NSE_EQ|INE238A01034", // AXISBANK
    "NSE_EQ|INE237A01028", // KOTAKBANK
    "NSE_EQ|INE095A01012", // INDUSINDBK
  ];
  activePositions.forEach((p) => {
    if (
      p.instrumentKey &&
      !instruments.includes(p.instrumentKey) &&
      (!String(p.instrumentKey).includes("FO|") || isNumericOptionInstrumentKey(p.instrumentKey))
    ) {
      instruments.push(p.instrumentKey);
    }
  });
  instruments = Array.from(new Set(instruments));

  let liveQuotesMap: any = { ...(lastQuotesCache.data || {}), ...(getLastQuotesCache().data || {}) };
  // Avoid UDAPI10005 Rate-Limit on heavy /v2/market-quote/quotes: refresh batch at most every 4000ms
  // and immediately fall back to lightweight /v2/market-quote/ltp whenever /quotes is rate-limited.
  const quoteRefreshThresholdMs = 4000;
  const newestCentralTs = getLastQuotesCache().timestamp || 0;
  const newestQuoteTs = Math.max(lastQuotesCache.timestamp || 0, newestCentralTs);
  if (
    token &&
    (Object.keys(liveQuotesMap).length === 0 ||
      Date.now() - newestQuoteTs >= quoteRefreshThresholdMs)
  ) {
    try {
      let qData: any = null;
      if (!isQuotesRateLimited()) {
        const res = await resilientFetch(
          `https://api.upstox.com/v2/market-quote/quotes?instrument_key=${encodeURIComponent(instruments.join(","))}`,
          {
            headers: {
              Authorization: `Bearer ${token}`,
              Accept: "application/json",
              "Api-Version": "2.0",
            },
          },
          0,
          4000
        );
        if (res?.status === 429) {
          markQuotesRateLimited(15000);
        } else if (res?.ok) {
          qData = await res.json().catch(() => null);
        }
      }
      if (!qData?.data) {
        const ltpFallback: any = await resilientFetchJson(
          `https://api.upstox.com/v2/market-quote/ltp?instrument_key=${encodeURIComponent(instruments.join(","))}`,
          {
            headers: {
              Authorization: `Bearer ${token}`,
              Accept: "application/json",
              "Api-Version": "2.0",
            },
          },
          0,
          3500
        );
        if (ltpFallback?.data) {
          qData = ltpFallback;
        }
      }
      if (qData?.data) {
        liveQuotesMap = { ...liveQuotesMap };
        for (const [k, v] of Object.entries(qData.data)) {
          liveQuotesMap[k] = { ...(liveQuotesMap[k] || {}), ...(v as any) };
          const tok = (v as any)?.instrument_token;
          if (tok) {
            liveQuotesMap[tok] = { ...(liveQuotesMap[tok] || {}), ...(v as any) };
          }
        }
        lastQuotesCache.timestamp = Date.now();
        lastQuotesCache.data = liveQuotesMap;
        syncGlobalQuotesFromMap(qData.data);
      }
    } catch {
      // Ignored
    }
  } else if (!token && botConfig.mode === "PAPER_TRADING") {
    try {
      const fbQuotes = await fetchRealNseQuotesFallback();
      if (fbQuotes.length > 0) {
        globalLiveQuotes["last_update"] = new Date().toISOString();
      }
    } catch {
      // Ignored
    }
  }

  // Dedicated Ultra-Fast Lightweight LTP Poll (/v2/market-quote/ltp) specifically for Active Option Positions!
  // Never suffers from UDAPI10005 rate limit and guarantees pos.currentLTP updates in real time!
  if (token && activePositions.length > 0) {
    const activeKeys = Array.from(
      new Set(activePositions.map((p) => p.instrumentKey).filter(Boolean)),
    );
    if (activeKeys.length > 0) {
      try {
        const ltpJson: any = await resilientFetchJson(
          `https://api.upstox.com/v2/market-quote/ltp?instrument_key=${encodeURIComponent(activeKeys.join(","))}`,
          {
            headers: {
              Authorization: `Bearer ${token}`,
              Accept: "application/json",
              "Api-Version": "2.0",
            },
          },
          1,
          3000
        );
        if (ltpJson?.status === "success" && ltpJson?.data) {
          const receivedAtMs = Date.now();
          for (const [k, v] of Object.entries(ltpJson.data)) {
            const item = v as any;
            if (item && Number(item.last_price) > 0) {
              liveQuotesMap[k] = {
                ...(liveQuotesMap[k] || {}),
                ...item,
                _receivedAtMs: receivedAtMs,
              };
              globalLiveQuotes[k] = liveQuotesMap[k];
              if (item.instrument_token) {
                liveQuotesMap[item.instrument_token] = {
                  ...(liveQuotesMap[item.instrument_token] || {}),
                  ...item,
                  _receivedAtMs: receivedAtMs,
                };
                globalLiveQuotes[item.instrument_token] =
                  liveQuotesMap[item.instrument_token];
              }
            }
          }
        }
      } catch {
    // Ignored
  }
    }
  }

  const mainKey =
    (botConfig as any).selectedInstrumentKey || "NSE_INDEX|Nifty 50";
  const mq =
    liveQuotesMap[mainKey] ||
    Object.values(liveQuotesMap).find(
      (q: any) => q && q.instrument_token === mainKey,
    );
  if (mq?.last_price) {
    currentLiveQuote = mq.last_price;
  }

  // Merge with global WS quotes
  for (const k in globalLiveQuotes) {
    if (!liveQuotesMap[k]) liveQuotesMap[k] = globalLiveQuotes[k];
  }

  // Sanitize paperPositions: remove any corrupted position missing a valid instrumentKey/price or mistakenly holding an INDEX key
  paperPositions.splice(0, paperPositions.length, ...paperPositions.filter(
    (p) =>
      p &&
      p.instrumentKey &&
      !String(p.instrumentKey).includes("INDEX") &&
      Number(p.quantity || 0) > 0 &&
      Number(p.buyPrice || 0) > 0,
  ));

  const nowIst = new Date(
    new Date().toLocaleString("en-US", { timeZone: "Asia/Kolkata" }),
  );
  // Only trigger EOD square off between 15:25 and 15:30 to prevent API spam after market hours
  const isEodSquareOff =
    nowIst.getHours() === 15 &&
    nowIst.getMinutes() >= 25 &&
    nowIst.getMinutes() < 30;

  return { token, activePositions, liveQuotesMap, nowIst, isEodSquareOff };
}
