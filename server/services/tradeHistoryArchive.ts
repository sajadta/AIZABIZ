import fsSync from 'fs';
import path from 'path';
import { isRunningUnderTest } from '../lib/testEnv';

export const MAX_ARCHIVED_TRADES = 5000;

export function buildArchivePath(cwd = process.cwd()): string {
  return path.join(cwd, '.upstox_trade_history_archive.json');
}

function tradeTimestampMs(row: any): number {
  const candidates = [row?.closeTime, row?.openedAtMs, row?.openTime, row?.openedAt, row?.timestamp];
  for (const val of candidates) {
    if (typeof val === 'number' && Number.isFinite(val) && val > 0) return val;
    if (typeof val === 'string' && val.trim()) {
      const parsed = new Date(val).getTime();
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
  }
  return 0;
}

function buildTradeDedupeKey(row: any): string {
  if (row?.id && String(row.id).trim()) return `id:${String(row.id).trim()}`;
  const sym = String(row?.symbol || '').trim().toUpperCase();
  const buy = Number(row?.buyPrice || 0).toFixed(2);
  const stamp = String(row?.closeTime || row?.openedAtMs || row?.openedAt || '');
  return `comp:${sym}|${buy}|${stamp}`;
}

export function mergeUniqueTradeHistory<T extends Record<string, any>>(
  existing: T[],
  incoming: T[],
  maxCount = MAX_ARCHIVED_TRADES,
): T[] {
  const map = new Map<string, T>();

  const upsert = (row: T) => {
    if (!row || typeof row !== 'object') return;
    const key = buildTradeDedupeKey(row);
    const prev = map.get(key);
    if (!prev) {
      map.set(key, { ...row });
    } else {
      map.set(key, {
        ...prev,
        ...row,
        brokerageCharges:
          Number(row.brokerageCharges || 0) > 0
            ? row.brokerageCharges
            : prev.brokerageCharges,
        netRealizedPnL:
          row.netRealizedPnL !== undefined && row.netRealizedPnL !== null
            ? row.netRealizedPnL
            : prev.netRealizedPnL,
      });
    }
  };

  for (const row of existing || []) upsert(row);
  for (const row of incoming || []) upsert(row);

  return Array.from(map.values())
    .sort((a, b) => tradeTimestampMs(b) - tradeTimestampMs(a))
    .slice(0, Math.max(1, maxCount));
}

export function recordClosedTradeToHistory<T extends Record<string, any>>(
  historyList: T[],
  closedTrade: T,
  explicitArchivePath?: string,
): void {
  if (!closedTrade || typeof closedTrade !== 'object') return;
  const merged = mergeUniqueTradeHistory(historyList, [closedTrade], MAX_ARCHIVED_TRADES);
  historyList.splice(0, historyList.length, ...merged);
  saveTradeHistoryArchive(historyList, explicitArchivePath);
}

export function loadTradeHistoryArchive(explicitPath?: string): any[] {
  if (!explicitPath && isRunningUnderTest()) return [];
  const filePath = explicitPath || buildArchivePath();
  try {
    if (!fsSync.existsSync(filePath)) return [];
    const raw = fsSync.readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed;
    if (Array.isArray(parsed?.trades)) return parsed.trades;
    return [];
  } catch {
    return [];
  }
}

export function saveTradeHistoryArchive(trades: any[], explicitPath?: string): void {
  if (!explicitPath && isRunningUnderTest()) return;
  const filePath = explicitPath || buildArchivePath();
  try {
    const existing = loadTradeHistoryArchive(filePath);
    const merged = mergeUniqueTradeHistory(existing, trades || [], MAX_ARCHIVED_TRADES);
    fsSync.writeFileSync(
      filePath,
      JSON.stringify({ updatedAt: new Date().toISOString(), count: merged.length, trades: merged }, null, 2),
      'utf-8',
    );
  } catch {
    // Ignore read-only fs errors
  }
}

