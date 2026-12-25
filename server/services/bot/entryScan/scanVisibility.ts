// Pure throttled logging and market scan visibility helpers for Bot Logs.

export interface CapitalShortfallLogInput {
  mode: string;
  symbol: string;
  strikePrice: number;
  optType: string;
  ltp: number;
  requiredCash: number;
  availableCash: number;
}

export function shouldEmitThrottledLog(
  lastByKey: Record<string, number>,
  key: string,
  nowMs: number,
  intervalMs = 180_000,
): boolean {
  const prev = Number(lastByKey[key] || 0);
  if (prev > 0 && nowMs - prev < intervalMs) {
    return false;
  }
  lastByKey[key] = nowMs;
  return true;
}

export function buildCapitalShortfallLogMessage(input: CapitalShortfallLogInput): string {
  const capTag =
    input.mode === 'UPSTOX_LIVE' ? 'CAPITAL & BROKERAGE SHIELD' : 'PAPER CAPITAL GUARD';
  const reqAmt = Math.round(Number(input.requiredCash || 0));
  return `[${capTag}] ⚠️ ${input.symbol} മികച്ച സ്ട്രൈക്കിന് (${input.strikePrice} ${input.optType} @ ₹${input.ltp}) 1 Lot + ബ്രോക്കറേജ് ഉൾപ്പെടെ ₹${reqAmt.toLocaleString('en-IN')} വേണം — നിലവിലെ ബാലൻസ് ₹${Number(input.availableCash || 0).toFixed(2)} മാത്രമാണ്.`;
}

export interface ScanSummaryInput {
  mode: string;
  effectiveCapital: number;
  rows: any[];
  dailyLossLocked: boolean;
  isInPostExitCooldown: boolean;
}

export function buildMarketScanStatusLog(input: ScanSummaryInput): string | null {
  if (!Array.isArray(input.rows) || input.rows.length === 0) return null;
  const modeLabel = input.mode === 'UPSTOX_LIVE' ? 'UPSTOX_LIVE' : 'PAPER_TRADING';
  const balLabel = `₹${Number(input.effectiveCapital || 0).toFixed(2)}`;

  if (input.dailyLossLocked) {
    return `[RISK SHIELD] ${modeLabel} (${balLabel}) — ഇന്നത്തെ Max Loss/Risk Shield ആക്റ്റീവ് ആണ്. പുതിയ എൻട്രികൾ താൽക്കാലികമായി നിർത്തി.`;
  }

  const rowSummaries = input.rows.slice(0, 6).map((r) => {
    const req = Math.round(Number(r?.totalRequiredCashWithBrokerage || 0));
    if (r?.statusTextEn?.startsWith('Insufficient Funds') && req > 0) {
      return `${r.symbol}: Cap Shortfall (₹${req.toLocaleString('en-IN')})`;
    }
    const htf = r.trend30m ? `${r.trend15m || 'NEUTRAL'}/30m:${r.trend30m}` : r.trend15m || 'NEUTRAL';
    return `${r.symbol}: ${r.signalType || 'HOLD'} (${htf})`;
  });

  const cooldownNote = input.isInPostExitCooldown ? ' | Post-Exit Cooldown Active' : '';
  return `[MARKET SCANNER] ${modeLabel} (${balLabel})${cooldownNote} — ${rowSummaries.join(' | ')}`;
}
