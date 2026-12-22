// Pure, deterministic history filtering and live-archive merging helpers.

export function filterPaperTradeHistory<T extends Record<string, any>>(rows: T[]): T[] {
  return (rows || [])
    .filter((t) => !t?.mode || t.mode === 'PAPER_TRADING')
    .map((t) => ({ ...t, mode: 'PAPER_TRADING' }));
}

export function filterLiveArchivedHistory<T extends Record<string, any>>(rows: T[]): T[] {
  return (rows || []).filter((t) => t?.mode === 'UPSTOX_LIVE');
}

function toMs(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return raw;
  if (typeof raw === 'string' && raw.trim()) {
    const ms = Date.parse(raw);
    if (Number.isFinite(ms) && ms > 0) return ms;
  }
  return 0;
}

function getIstDay(raw: unknown): string {
  const ms = toMs(raw);
  if (!ms) return '';
  return new Date(ms).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}

function sameTradeSignature(a: any, b: any): boolean {
  const idA = String(a?.id || '').trim();
  const idB = String(b?.id || '').trim();
  if (idA && idB && idA === idB) return true;

  const symA = String(a?.symbol || '')
    .trim()
    .toUpperCase();
  const symB = String(b?.symbol || '')
    .trim()
    .toUpperCase();
  if (!symA || !symB || symA !== symB) return false;

  const qtyA = Number(a?.quantity || 0);
  const qtyB = Number(b?.quantity || 0);
  if (qtyA <= 0 || qtyA !== qtyB) return false;

  const dayA = getIstDay(a?.closeTime || a?.openedAtMs || a?.openedAt);
  const dayB = getIstDay(b?.closeTime || b?.openedAtMs || b?.openedAt);
  if (dayA && dayB && dayA !== dayB) return false;

  const buyA = Number(a?.buyPrice || 0);
  const buyB = Number(b?.buyPrice || 0);
  const sellA = Number(a?.sellPrice || 0);
  const sellB = Number(b?.sellPrice || 0);

  const buyClose = Math.abs(buyA - buyB) <= Math.max(0.5, buyA * 0.01);
  const sellClose = Math.abs(sellA - sellB) <= Math.max(0.5, sellA * 0.01);
  const tA = toMs(a?.closeTime || a?.openedAtMs);
  const tB = toMs(b?.closeTime || b?.openedAtMs);
  const timeClose = tA > 0 && tB > 0 ? Math.abs(tA - tB) <= 3 * 60 * 1000 : dayA === dayB;

  return buyClose && sellClose && timeClose;
}

export function mergeLiveTradesWithArchive(
  brokerPairedTrades: any[],
  archivedSources: any[],
): any[] {
  const liveArchived = filterLiveArchivedHistory(archivedSources);
  const result = [...(brokerPairedTrades || [])];

  for (const arch of liveArchived) {
    const matchIdx = result.findIndex((existing) => sameTradeSignature(existing, arch));
    if (matchIdx === -1) {
      result.push({
        ...arch,
        mode: 'UPSTOX_LIVE',
      });
    } else {
      const existing = result[matchIdx];
      result[matchIdx] = {
        ...arch,
        ...existing,
        openedAtMs: existing.openedAtMs || arch.openedAtMs,
        openedAt: existing.openedAt || arch.openedAt,
        exitReason: existing.exitReason || arch.exitReason,
        brokerageCharges:
          Number(existing.brokerageCharges || 0) > 0
            ? existing.brokerageCharges
            : arch.brokerageCharges,
        mode: 'UPSTOX_LIVE',
      };
    }
  }

  return result.sort(
    (a, b) =>
      toMs(b?.closeTime || b?.openedAtMs || b?.openedAt) -
      toMs(a?.closeTime || a?.openedAtMs || a?.openedAt),
  );
}
