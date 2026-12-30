// Central market-data service: Upstox quote polling, normalization, and
// the Yahoo/NSE fallback used when Upstox is rate-limited or unauthenticated.
import {
  upstoxConfig,
  invalidTokens,
  paperPositions,
  subscribedKeys,
  getLastQuotesCache,
  setLastQuotesCache,
} from '../state';
import { globalLiveQuotes } from '../state';
import { resilientFetchJson } from '../lib/http';
import { YAHOO_NSE_MAP } from '../data/yahooMap';

import { formatUpstoxQuotesToStandardList } from './market/quoteFormatter';
import { isNumericOptionInstrumentKey } from '../lib/instruments';

export { formatUpstoxQuotesToStandardList };

let inFlightCentralQuotes: Promise<ReturnType<typeof getLastQuotesCache>> | null = null;
let centralQuote429UntilMs = 0;
let inFlightYahooFallback: Promise<any[]> | null = null;
let lastYahooFallbackQuotes: { timestamp: number; quotes: any[] } = {
  timestamp: 0,
  quotes: [],
};

export function getCachedYahooFallbackQuotes(): any[] {
  return lastYahooFallbackQuotes.quotes;
}

export function isQuotesRateLimited(): boolean {
  return Date.now() < centralQuote429UntilMs;
}

export function markQuotesRateLimited(durationMs = 15000): void {
  centralQuote429UntilMs = Math.max(centralQuote429UntilMs, Date.now() + durationMs);
}

export function syncGlobalQuotesFromMap(quoteDataMap: Record<string, any>): void {
  if (!quoteDataMap || typeof quoteDataMap !== 'object') return;
  for (const [k, v] of Object.entries(quoteDataMap)) {
    if (!v || typeof v !== 'object') continue;
    globalLiveQuotes[k] = { ...(globalLiveQuotes[k] || {}), ...v };
    const tok = (v as any)?.instrument_token;
    if (tok) {
      globalLiveQuotes[tok] = { ...(globalLiveQuotes[tok] || {}), ...v };
    }
  }
  globalLiveQuotes['last_update'] = new Date().toISOString();
}

export async function refreshCentralUpstoxQuotes(tokenOverride?: string, customSymbols?: string) {
  const token = tokenOverride || upstoxConfig.accessToken;
  if (!token || invalidTokens.has(token)) return getLastQuotesCache();

  if (!customSymbols && inFlightCentralQuotes) {
    return inFlightCentralQuotes;
  }

  const runRefresh = async () => {
    const keysArray = Array.from(subscribedKeys).filter(
      (k) => !String(k).includes('FO|') || isNumericOptionInstrumentKey(k),
    );
    const defaultKeys = [
      'NSE_INDEX|Nifty 50',
      'NSE_INDEX|Nifty Bank',
      'BSE_INDEX|SENSEX',
      'BSE_INDEX|BANKEX',
      'NSE_INDEX|Nifty Fin Service',
      'NSE_INDEX|NIFTY MID SELECT',
      'NSE_INDEX|India VIX',
      'NSE_EQ|INE002A01018', // RELIANCE
      'NSE_EQ|INE040A01034', // HDFCBANK
      'NSE_EQ|INE467B01029', // TCS
      'NSE_EQ|INE009A01021', // INFY
      'NSE_EQ|INE090A01021', // ICICIBANK
      'NSE_EQ|INE062A01020', // SBI
      'NSE_EQ|INE238A01034', // AXISBANK
      'NSE_EQ|INE030A01027', // HINDUNILVR
      'NSE_EQ|INE154A01025', // ITC
      'NSE_EQ|INE018A01030', // LT
      'NSE_EQ|INE397D01024', // BHARTIARTL
      'NSE_EQ|INE296A01024', // BAJFINANCE
      'NSE_EQ|INE860A01027', // HCLTECH
      'NSE_EQ|INE021A01026', // ASIANPAINT
    ];
    defaultKeys.forEach((k) => {
      if (!keysArray.includes(k)) keysArray.push(k);
    });
    paperPositions.forEach((p: any) => {
      if (
        p.instrumentKey &&
        !keysArray.includes(p.instrumentKey) &&
        (!String(p.instrumentKey).includes('FO|') || isNumericOptionInstrumentKey(p.instrumentKey))
      ) {
        keysArray.push(p.instrumentKey);
      }
    });

    const symbols = customSymbols || keysArray.join(',');
  if (!customSymbols && isQuotesRateLimited()) {
    if (getLastQuotesCache().quotes.length > 0 && Date.now() - getLastQuotesCache().timestamp < 6000) {
      return getLastQuotesCache();
    }
    try {
      const ltpJson: any = await resilientFetchJson(
        `https://api.upstox.com/v2/market-quote/ltp?instrument_key=${encodeURIComponent(symbols)}`,
        {
          headers: {
            Accept: 'application/json',
            Authorization: `Bearer ${token}`,
            'Api-Version': '2.0',
          },
        },
        0,
        4000,
      );
      if (ltpJson?.status === 'success' && ltpJson?.data) {
        syncGlobalQuotesFromMap(ltpJson.data);
        const ltpQuotes = formatUpstoxQuotesToStandardList(ltpJson.data);
        if (ltpQuotes.length > 0) {
          setLastQuotesCache({
            timestamp: Date.now(),
            data: { ...(getLastQuotesCache().data || {}), ...ltpJson.data },
            quotes: ltpQuotes,
          });
          return getLastQuotesCache();
        }
      }
    } catch {
      // Ignored
    }
    if (getLastQuotesCache().quotes.length > 0) return getLastQuotesCache();
    const fb = await fetchRealNseQuotesFallback();
    if (fb.length > 0) return { timestamp: Date.now(), data: {}, quotes: fb };
    return getLastQuotesCache();
  }

  try {
    const upstoxCtrl = new AbortController();
    const upstoxTimer = setTimeout(() => upstoxCtrl.abort(), 4500);
    const response = await fetch(
      `https://api.upstox.com/v2/market-quote/quotes?instrument_key=${encodeURIComponent(symbols)}`,
      {
        signal: upstoxCtrl.signal,
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${token}`,
          'Api-Version': '2.0',
        },
      },
    ).finally(() => clearTimeout(upstoxTimer));
    if (response.status === 429) {
      markQuotesRateLimited(15000);
      if (!customSymbols) {
        const ltpJson: any = await resilientFetchJson(
          `https://api.upstox.com/v2/market-quote/ltp?instrument_key=${encodeURIComponent(symbols)}`,
          {
            headers: {
              Accept: 'application/json',
              Authorization: `Bearer ${token}`,
              'Api-Version': '2.0',
            },
          },
          0,
          4000,
        );
        if (ltpJson?.status === 'success' && ltpJson?.data) {
          syncGlobalQuotesFromMap(ltpJson.data);
          const ltpQuotes = formatUpstoxQuotesToStandardList(ltpJson.data);
          if (ltpQuotes.length > 0) {
            setLastQuotesCache({
              timestamp: Date.now(),
              data: { ...(getLastQuotesCache().data || {}), ...ltpJson.data },
              quotes: ltpQuotes,
            });
            return getLastQuotesCache();
          }
        }
      }
    } else if (response.ok) {
      const data = await response.json();
      if (data?.status === 'success' && data?.data) {
        syncGlobalQuotesFromMap(data.data);
        const formattedQuotes = formatUpstoxQuotesToStandardList(data.data);
        if (formattedQuotes.length > 0 && !customSymbols) {
          // Trigger background Yahoo refresh for MCX/Global/Futures without blocking Upstox live ticks
          if (Date.now() - lastYahooFallbackQuotes.timestamp > 20000 && !inFlightYahooFallback) {
            void fetchRealNseQuotesFallback().catch(() => {});
          }
          const fallbackQuotes = lastYahooFallbackQuotes.quotes;
          const mergedMap = new Map<string, any>();
          formattedQuotes.forEach((q: any) => {
            if (q && (q.instrumentKey || q.symbol)) {
              mergedMap.set(q.instrumentKey || q.symbol, q);
            }
          });
          fallbackQuotes.forEach((fb: any) => {
            if (fb && (fb.instrumentKey || fb.symbol)) {
              const key = fb.instrumentKey || fb.symbol;
              if (!mergedMap.has(key) || (mergedMap.get(key)?.ltp || 0) <= 0) {
                mergedMap.set(key, fb);
              }
            }
          });
          const combinedQuotes = Array.from(mergedMap.values());
          setLastQuotesCache({
            timestamp: Date.now(),
            data: data.data,
            quotes: combinedQuotes,
          });
          return { timestamp: Date.now(), data: data.data, quotes: combinedQuotes };
        }
        return { timestamp: Date.now(), data: data.data, quotes: formattedQuotes };
      }
    }
  } catch (e) {
    // Return cached quotes on network/rate-limit hiccup
  }
  return getLastQuotesCache();
  };

  if (customSymbols) {
    return runRefresh();
  }
  inFlightCentralQuotes = runRefresh().finally(() => {
    inFlightCentralQuotes = null;
  });
  return inFlightCentralQuotes;
}

export async function fetchRealNseQuotesFallback(): Promise<any[]> {
  if (
    lastYahooFallbackQuotes.quotes.length > 0 &&
    Date.now() - lastYahooFallbackQuotes.timestamp < 15000
  ) {
    return lastYahooFallbackQuotes.quotes;
  }
  if (inFlightYahooFallback) {
    if (
      lastYahooFallbackQuotes.quotes.length > 0 &&
      Date.now() - lastYahooFallbackQuotes.timestamp < 60000
    ) {
      return lastYahooFallbackQuotes.quotes;
    }
    return inFlightYahooFallback;
  }

  inFlightYahooFallback = (async () => {
    try {
      const validQuotes: any[] = [];
      const fetchWithTimeout = Promise.allSettled(
        YAHOO_NSE_MAP.map(async (item) => {
          const ctrl = new AbortController();
          const timer = setTimeout(() => ctrl.abort(), 2800);
          try {
            const res = await fetch(
              `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(item.yahooTicker)}?interval=5m&range=1d`,
              {
                signal: ctrl.signal,
                headers: {
                  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
                  Accept: 'application/json',
                },
              },
            );
            if (!res.ok) return null;
            const json = await res.json();
            const meta = json?.chart?.result?.[0]?.meta;
            const quote = json?.chart?.result?.[0]?.indicators?.quote?.[0];
            if (!meta || !meta.regularMarketPrice) return null;
            const ltp = Number(meta.regularMarketPrice.toFixed(2));
            const prevClose = Number(
              (meta.chartPreviousClose || meta.previousClose || ltp).toFixed(2),
            );
            const change = Number((ltp - prevClose).toFixed(2));
            const changePercent =
              prevClose > 0 ? Number(((change / prevClose) * 100).toFixed(2)) : 0;
            const highs = (quote?.high || []).filter((x: any) => typeof x === 'number' && x > 0);
            const lows = (quote?.low || []).filter((x: any) => typeof x === 'number' && x > 0);
            const opens = (quote?.open || []).filter((x: any) => typeof x === 'number' && x > 0);
            const vols = (quote?.volume || []).filter((x: any) => typeof x === 'number' && x >= 0);
            const totalVol = vols.reduce((a: number, b: number) => a + b, 0);

            globalLiveQuotes[item.instrumentKey] = {
              last_price: ltp,
              net_change: change,
              changePercent,
              instrument_token: item.instrumentKey,
            };
            globalLiveQuotes['last_update'] = new Date().toISOString();

            const normalized = {
              symbol: item.symbol,
              name: item.name,
              exchange: item.exchange,
              segment: item.segment,
              instrumentKey: item.instrumentKey,
              ltp,
              change,
              changePercent,
              volume: Number(meta.regularMarketVolume || totalVol || 0),
              open: Number((meta.regularMarketOpen || opens[0] || ltp).toFixed(2)),
              high: Number(
                (meta.regularMarketDayHigh || (highs.length ? Math.max(...highs) : ltp)).toFixed(2),
              ),
              low: Number(
                (meta.regularMarketDayLow || (lows.length ? Math.min(...lows) : ltp)).toFixed(2),
              ),
              close: prevClose,
            };
            validQuotes.push(normalized);
            return normalized;
          } catch {
            return null;
          } finally {
            clearTimeout(timer);
          }
        }),
      );

      await Promise.race([
        fetchWithTimeout,
        new Promise<void>((resolve) => setTimeout(resolve, 3200)),
      ]);

      // Merge with previous Yahoo quotes so a partial timeout never erases MCX/Global/Futures prices
      const uniqueQuotesMap = new Map<string, any>();
      for (const prevQ of lastYahooFallbackQuotes.quotes) {
        if (prevQ && prevQ.instrumentKey) {
          uniqueQuotesMap.set(prevQ.instrumentKey, prevQ);
        }
      }
      for (const q of validQuotes) {
        if (q && q.instrumentKey) {
          uniqueQuotesMap.set(q.instrumentKey, q);
        }
      }
      const deduplicatedQuotes = Array.from(uniqueQuotesMap.values());

      if (deduplicatedQuotes.length > 0) {
        lastYahooFallbackQuotes = {
          timestamp: validQuotes.length >= 4 ? Date.now() : lastYahooFallbackQuotes.timestamp,
          quotes: deduplicatedQuotes,
        };
        if (getLastQuotesCache().quotes.length === 0) {
          setLastQuotesCache({
            timestamp: Date.now(),
            data: {},
            quotes: deduplicatedQuotes,
          });
        }
        return deduplicatedQuotes;
      }
      return lastYahooFallbackQuotes.quotes;
    } catch {
      return lastYahooFallbackQuotes.quotes;
    } finally {
      inFlightYahooFallback = null;
    }
  })();

  return inFlightYahooFallback;
}
