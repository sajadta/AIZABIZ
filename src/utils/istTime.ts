// Centralized IST (Asia/Kolkata) timestamp parsing & formatting helpers.
// Always uses explicit non-POSIX locales (en-IN / en-CA / en-US) because
// containerized runtimes may expose navigator.language = "en-US@posix".

const MONTHS_SHORT_EN = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

const MONTHS_SHORT_ML = [
  'ജനു',
  'ഫെബ്രു',
  'മാർ',
  'ഏപ്രി',
  'മേയ്',
  'ജൂൺ',
  'ജൂലൈ',
  'ഓഗ',
  'സെപ്',
  'ഒക്ടോ',
  'നവം',
  'ഡിസം',
];

export function toEpochMs(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 1e11) {
    return raw;
  }
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s) return null;
  if (/^\d{12,15}$/.test(s)) {
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }
  const normalized =
    /^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}(:\d{2})?$/.test(s)
      ? `${s.replace(' ', 'T')}+05:30`
      : /^\d{4}-\d{2}-\d{2}$/.test(s)
        ? `${s}T09:15:00+05:30`
        : s;
  const parsed = Date.parse(normalized);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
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

export function getIstDateKey(raw: unknown): string {
  const ms = toEpochMs(raw);
  if (ms === null) return '';
  return new Date(ms).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}

export function getIstClockParts(msOrDate: number | Date = Date.now()): {
  year: number;
  month: number; // 1-12
  day: number; // 1-31
  hour: number; // 0-23
  minute: number; // 0-59
  second: number; // 0-59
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
  return {
    year,
    month,
    day,
    hour: timeParts[0] || 0,
    minute: timeParts[1] || 0,
    second: timeParts[2] || 0,
    dateStr,
  };
}

export function formatIstTime(
  msOrRaw: number | string | Date = Date.now(),
  options: { withSeconds?: boolean } = {},
): string {
  const ms =
    msOrRaw instanceof Date
      ? msOrRaw.getTime()
      : typeof msOrRaw === 'number'
        ? msOrRaw
        : toEpochMs(msOrRaw);
  if (ms === null || Number.isNaN(ms)) {
    return typeof msOrRaw === 'string' ? msOrRaw : '';
  }
  return new Date(ms).toLocaleTimeString('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: 'numeric',
    minute: '2-digit',
    ...(options.withSeconds === false ? {} : { second: '2-digit' }),
    hour12: true,
  });
}

export function formatIstDateLabel(
  msOrRaw: number | string | Date,
  lang: 'en' | 'ml' = 'en',
): string {
  const ms =
    msOrRaw instanceof Date
      ? msOrRaw.getTime()
      : typeof msOrRaw === 'number'
        ? msOrRaw
        : toEpochMs(msOrRaw);
  if (ms === null || Number.isNaN(ms)) return '';
  const { year, month, day, dateStr } = getIstClockParts(ms);
  const todayIst = getTodayIstDateString();
  const yesterdayIst = getIstDateOffsetString(-1);
  if (dateStr === todayIst) return lang === 'ml' ? 'ഇന്ന്' : 'Today';
  if (dateStr === yesterdayIst) return lang === 'ml' ? 'ഇന്നലെ' : 'Yesterday';
  const months = lang === 'ml' ? MONTHS_SHORT_ML : MONTHS_SHORT_EN;
  const monLabel = months[(month - 1) % 12] || MONTHS_SHORT_EN[0];
  return `${day} ${monLabel} ${year}`;
}

export function formatIstDateTime(
  msOrRaw: number | string | Date,
  lang: 'en' | 'ml' = 'en',
): { dateStr: string; timeStr: string; fullStr: string; isoDate: string } {
  const ms =
    msOrRaw instanceof Date
      ? msOrRaw.getTime()
      : typeof msOrRaw === 'number'
        ? msOrRaw
        : toEpochMs(msOrRaw);
  if (ms === null || Number.isNaN(ms)) {
    const rawStr = typeof msOrRaw === 'string' ? msOrRaw : '';
    return {
      dateStr: lang === 'ml' ? 'ഇന്ന്' : 'Today',
      timeStr: rawStr || '---',
      fullStr: rawStr || '---',
      isoDate: '',
    };
  }
  const dateStr = formatIstDateLabel(ms, lang);
  const timeStr = formatIstTime(ms, { withSeconds: true });
  const isoDate = getTodayIstDateString(ms);
  return {
    dateStr,
    timeStr,
    fullStr: `${dateStr}, ${timeStr}`,
    isoDate,
  };
}
