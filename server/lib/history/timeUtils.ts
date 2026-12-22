// Symbol normalization, IST timestamp helpers and trade-id ordering used by the
// historical trade pairing logic.

export function normalizeEquityBaseSymbol(symbol: string): string {
  return String(symbol || '')
    .trim()
    .toUpperCase()
    .replace(/-(EQ|BE|BZ|SM|ST)$/i, '');
}

export function toIstIsoTimestamp(raw?: string): string {
  const s = String(raw || '').trim();
  if (!s) return new Date().toISOString();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    return `${s}T15:30:00+05:30`;
  }
  if (/^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}$/.test(s)) {
    return s.replace(' ', 'T') + '+05:30';
  }
  const parsed = new Date(s);
  return isNaN(parsed.getTime()) ? new Date().toISOString() : parsed.toISOString();
}

export function getTodayIstDateString(nowMs = Date.now()): string {
  return new Date(nowMs).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}

export function getIstDateOffsetString(daysDelta: number, baseMs = Date.now()): string {
  const todayIst = getTodayIstDateString(baseMs);
  const [y, m, d] = todayIst.split('-').map(Number);
  const utcMid = Date.UTC(y, (m || 1) - 1, (d || 1) + daysDelta, 12, 0, 0);
  return new Date(utcMid).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}

export function getIstDateParts(msOrDate: number | Date = Date.now()): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  weekdayIndex: number; // 0 = Sun ... 6 = Sat
  dateStr: string;
} {
  const dt = msOrDate instanceof Date ? msOrDate : new Date(msOrDate);
  const safeDt = Number.isNaN(dt.getTime()) ? new Date() : dt;
  const dateStr = safeDt.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const [year, month, day] = dateStr.split('-').map(Number);
  const timeParts = safeDt
    .toLocaleTimeString('en-GB', {
      timeZone: 'Asia/Kolkata',
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
    .split(':')
    .map(Number);
  const weekdayShort = safeDt.toLocaleDateString('en-US', {
    timeZone: 'Asia/Kolkata',
    weekday: 'short',
  });
  const weekdayMap: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
  };
  return {
    year,
    month,
    day,
    hour: timeParts[0] || 0,
    minute: timeParts[1] || 0,
    second: timeParts[2] || 0,
    weekdayIndex: weekdayMap[weekdayShort] ?? safeDt.getUTCDay(),
    dateStr,
  };
}

export function getIstDayOfWeek(msOrDate: number | Date = Date.now()): number {
  return getIstDateParts(msOrDate).weekdayIndex;
}

export function formatIstTimeString(msOrDate: number | Date | string = Date.now()): string {
  const dt =
    typeof msOrDate === 'string'
      ? new Date(msOrDate)
      : msOrDate instanceof Date
        ? msOrDate
        : new Date(msOrDate);
  const safeDt = Number.isNaN(dt.getTime()) ? new Date() : dt;
  return safeDt.toLocaleTimeString('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  });
}

export function formatIstDateTimeString(msOrDate: number | Date | string = Date.now()): string {
  const dt =
    typeof msOrDate === 'string'
      ? new Date(msOrDate)
      : msOrDate instanceof Date
        ? msOrDate
        : new Date(msOrDate);
  const safeDt = Number.isNaN(dt.getTime()) ? new Date() : dt;
  return safeDt.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  });
}

export function getCurrentIndianFinancialYearStart(todayIst: string): string {
  const [yStr, mStr] = todayIst.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  const fyStartYear = m >= 4 ? y : y - 1;
  return `${fyStartYear}-04-01`;
}

export function isOptionSymbolOrToken(sym: string, token = '', optionType = ''): boolean {
  if (optionType === 'CE' || optionType === 'PE') return true;
  if (/\b(CE|PE)\b/i.test(sym) || /(CE|PE)$/i.test(sym.trim())) return true;
  if (token.includes('_FO|')) return true;
  return false;
}

export function compareTradeIds(aId: unknown, bId: unknown): number {
  const sA = String(aId || '').trim();
  const sB = String(bId || '').trim();
  const nA = Number(sA);
  const nB = Number(sB);
  if (sA !== '' && sB !== '' && Number.isFinite(nA) && Number.isFinite(nB) && nA !== nB) {
    return nA - nB;
  }
  return sA.localeCompare(sB);
}
