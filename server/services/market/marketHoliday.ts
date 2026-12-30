// Official Upstox Market Holiday & NSE Exchange Status service.
// Cached per IST day (holidays) and 5 minutes (live status) for zero-latency bot checks.

import { upstoxConfig } from '../../state';
import { getTodayIstDateString } from '../../lib/history/timeUtils';

export interface MarketHolidayStatus {
  date: string;
  isHoliday: boolean;
  description: string;
  holidayType: string;
  closedExchanges: string[];
  marketStatus: string;
  checkedAt: string;
  source: 'UPSTOX_API' | 'FALLBACK_CLOCK';
}

const DEFAULT_FALLBACK_HOLIDAYS_MM_DD: Record<string, string> = {
  '01-26': 'Republic Day',
  '08-15': 'Independence Day',
  '10-02': 'Mahatma Gandhi Jayanti',
  '12-25': 'Christmas',
};

let cachedHoliday: {
  date: string;
  checkedAtMs: number;
  status: MarketHolidayStatus;
} | null = null;

let inFlightHolidayPromise: Promise<MarketHolidayStatus> | null = null;

export function getCachedMarketHolidayStatus(): MarketHolidayStatus {
  const todayIst = getTodayIstDateString();
  if (cachedHoliday && cachedHoliday.date === todayIst) {
    return cachedHoliday.status;
  }
  const mmdd = todayIst.slice(5);
  const desc = DEFAULT_FALLBACK_HOLIDAYS_MM_DD[mmdd] || '';
  return {
    date: todayIst,
    isHoliday: Boolean(desc),
    description: desc,
    holidayType: desc ? 'TRADING_HOLIDAY' : 'REGULAR_DAY',
    closedExchanges: desc ? ['NSE', 'NFO', 'BSE', 'BFO', 'MCX'] : [],
    marketStatus: desc ? 'HOLIDAY_CLOSED' : 'UNKNOWN',
    checkedAt: new Date().toISOString(),
    source: 'FALLBACK_CLOCK',
  };
}

export async function getLiveMarketHolidayStatus(
  tokenOverride?: string,
  forceRefresh = false,
): Promise<MarketHolidayStatus> {
  const todayIst = getTodayIstDateString();
  const nowMs = Date.now();
  const maxAgeMs = cachedHoliday?.status.isHoliday ? 6 * 60 * 60 * 1000 : 15 * 60 * 1000;

  if (
    !forceRefresh &&
    cachedHoliday &&
    cachedHoliday.date === todayIst &&
    cachedHoliday.status.source === 'UPSTOX_API' &&
    nowMs - cachedHoliday.checkedAtMs < maxAgeMs
  ) {
    return cachedHoliday.status;
  }

  if (inFlightHolidayPromise) {
    return inFlightHolidayPromise;
  }

  const token = tokenOverride || upstoxConfig.accessToken || '';
  if (!token) {
    return getCachedMarketHolidayStatus();
  }

  inFlightHolidayPromise = (async () => {
    const headers = {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      'Api-Version': '2.0',
    };
    const fallback = getCachedMarketHolidayStatus();

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const ctrl = new AbortController();
      timer = setTimeout(() => ctrl.abort(), 5000);
      const [holidayRes, statusRes] = await Promise.allSettled([
        fetch(`https://api.upstox.com/v2/market/holidays/${encodeURIComponent(todayIst)}`, {
          headers,
          signal: ctrl.signal,
        }).then((r) => (r.ok ? r.json() : null)),
        fetch('https://api.upstox.com/v2/market/status/NSE', {
          headers,
          signal: ctrl.signal,
        }).then((r) => (r.ok ? r.json() : null)),
      ]);

      const holidayJson = holidayRes.status === 'fulfilled' ? holidayRes.value : null;
      const statusJson = statusRes.status === 'fulfilled' ? statusRes.value : null;
      const marketStatus = String(statusJson?.data?.status || fallback.marketStatus || 'UNKNOWN');

      if (!holidayJson) {
        return { ...fallback, marketStatus };
      }

      const entries: any[] = Array.isArray(holidayJson?.data) ? holidayJson.data : [];
      const nseHoliday = entries.find((entry: any) => {
        const closed: string[] = Array.isArray(entry?.closed_exchanges)
          ? entry.closed_exchanges.map((x: any) => String(x).toUpperCase())
          : [];
        return (
          entry?.holiday_type === 'TRADING_HOLIDAY' &&
          (closed.length === 0 || closed.includes('NSE') || closed.includes('NFO'))
        );
      });

      const nextStatus: MarketHolidayStatus = {
        date: todayIst,
        isHoliday: Boolean(nseHoliday),
        description: nseHoliday ? String(nseHoliday.description || 'Trading Holiday') : '',
        holidayType: nseHoliday ? String(nseHoliday.holiday_type || 'TRADING_HOLIDAY') : 'REGULAR_DAY',
        closedExchanges: nseHoliday && Array.isArray(nseHoliday.closed_exchanges)
          ? nseHoliday.closed_exchanges.map((x: any) => String(x).toUpperCase())
          : [],
        marketStatus,
        checkedAt: new Date().toISOString(),
        source: 'UPSTOX_API',
      };

      cachedHoliday = {
        date: todayIst,
        checkedAtMs: Date.now(),
        status: nextStatus,
      };
      return nextStatus;
    } catch {
      return fallback;
    } finally {
      if (timer) clearTimeout(timer);
      inFlightHolidayPromise = null;
    }
  })();

  return inFlightHolidayPromise;
}
