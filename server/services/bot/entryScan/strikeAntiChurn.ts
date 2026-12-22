// Per-strike re-entry guard: blocks re-buying a strike that already paid out or lost,
// enforces post-profit peak-exhaustion protection, and pauses same-direction index churn.
import { botConfig, paperTradeHistory, recentClosedStrikes } from '../../../state';
import { getTradeNetPnL } from './sessionCircuit';
import {
  strikeDailyEntryCount,
  SAME_UNDERLYING_DIRECTION_COOLDOWN_MS,
  INDEX_LOSS_LOCKOUT_MS,
  INDEX_CONSECUTIVE_LOSS_LOCKOUT_MS,
  STRIKE_LOCKOUT_MS,
  STRIKE_LOSS_LOCKOUT_MS,
  MAX_STRIKE_ENTRIES_DEFAULT,
  MAX_STRIKE_ENTRIES_TRENDING,
} from '../antiChurn';

export interface StrikeChurnCheckParams {
  optionSymbol: string;
  optInstrumentKey: string;
  activeSessionTrades: any[];
  liveOptLtp?: number;
  nowMs?: number;
}

const normalizeSym = (s?: string) => String(s || '').replace(/\s+/g, '').toUpperCase();

function extractIndexAndSide(sym?: string): { prefix: string; side: 'CE' | 'PE' | '' } {
  const upper = String(sym || '').trim().toUpperCase();
  const sideMatch = upper.match(/(?:\b|\d)(CE|PE)(?:\b|$)/);
  const side = (sideMatch?.[1] as 'CE' | 'PE') || '';
  const prefix = upper.split(/[\s\d]/)[0] || '';
  return { prefix, side };
}

function getTodayIstCutoffMs(nowMs: number): number {
  const d = new Date(new Date(nowMs).toLocaleString('en-US', { timeZone: 'Asia/Kolkata' }));
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** True when the strike must be skipped due to churn cap, lockout, or post-profit peak trap. */
export function isStrikeChurnBlocked({
  optionSymbol,
  optInstrumentKey,
  activeSessionTrades,
  liveOptLtp = 0,
  nowMs = Date.now(),
}: StrikeChurnCheckParams): boolean {
  const normOptSym = normalizeSym(optionSymbol);
  const cutoffMs = getTodayIstCutoffMs(nowMs);
  const localHistory = Array.isArray(paperTradeHistory)
    ? paperTradeHistory.filter((h: any) => {
        if (!h) return false;
        const ts = new Date(h.closeTime || h.timestamp || 0).getTime();
        const modeOk = !h.mode || h.mode === botConfig.mode;
        return modeOk && ts >= cutoffMs;
      })
    : [];

  // Merge activeSessionTrades + today's local paperTradeHistory without double-counting
  const combinedTrades: any[] = [...(Array.isArray(activeSessionTrades) ? activeSessionTrades : [])];
  for (const lt of localHistory) {
    const ltTs = new Date(lt.closeTime || lt.timestamp || 0).getTime();
    const ltSym = normalizeSym(lt.symbol);
    const alreadyPresent = combinedTrades.some((st: any) => {
      if (st?.id && lt?.id && st.id === lt.id) return true;
      const stTs = new Date(st?.closeTime || st?.timestamp || 0).getTime();
      return normalizeSym(st?.symbol) === ltSym && Math.abs(stTs - ltTs) <= 5000;
    });
    if (!alreadyPresent) combinedTrades.push(lt);
  }

  const sameStrikeTrades = combinedTrades
    .filter((h: any) => {
      if (!h) return false;
      const keyMatch = optInstrumentKey && h.instrumentKey && h.instrumentKey === optInstrumentKey;
      const symMatch = normOptSym && normalizeSym(h.symbol) === normOptSym;
      return Boolean(keyMatch || symMatch);
    })
    .sort((a: any, b: any) => {
      const tA = new Date(a.closeTime || a.timestamp || 0).getTime();
      const tB = new Date(b.closeTime || b.timestamp || 0).getTime();
      return tB - tA; // Newest first
    });

  const newestClosed = sameStrikeTrades[0] || null;
  const newestClosedTs = newestClosed
    ? new Date(newestClosed.closeTime || newestClosed.timestamp || 0).getTime()
    : 0;
  const sameStrikeRecent = optInstrumentKey ? recentClosedStrikes[optInstrumentKey] : null;
  const recentExitTs = Number(sameStrikeRecent?.exitTime || 0);
  const latestSameStrikeTs = Math.max(recentExitTs, newestClosedTs);

  // Determine newest outcome accurately (whether from recentClosedStrikes or trade history)
  const useRecentMeta = Boolean(sameStrikeRecent && recentExitTs >= newestClosedTs);
  const sameStrikeLostLast = useRecentMeta
    ? typeof sameStrikeRecent.netRealizedPnL === 'number'
      ? sameStrikeRecent.netRealizedPnL < 0
      : Number(sameStrikeRecent.sellPrice || 0) < Number(sameStrikeRecent.buyPrice || 0)
    : newestClosed
      ? getTradeNetPnL(newestClosed) < 0
      : false;

  const sameStrikeWonBefore =
    Boolean(
      sameStrikeRecent &&
        (typeof sameStrikeRecent.netRealizedPnL === 'number'
          ? sameStrikeRecent.netRealizedPnL > 0
          : Number(sameStrikeRecent.sellPrice || 0) > Number(sameStrikeRecent.buyPrice || 0)),
    ) || sameStrikeTrades.some((t: any) => getTradeNetPnL(t) > 0);

  const totalEntriesForStrike = Math.max(
    optInstrumentKey ? strikeDailyEntryCount[optInstrumentKey] || 0 : 0,
    sameStrikeTrades.length,
  );
  const maxEntriesAllowed = sameStrikeLostLast
    ? MAX_STRIKE_ENTRIES_DEFAULT
    : MAX_STRIKE_ENTRIES_TRENDING;

  if (totalEntriesForStrike >= maxEntriesAllowed) {
    return true;
  }

  if (latestSameStrikeTs > 0) {
    const timeSinceExit = nowMs - latestSameStrikeTs;
    const requiredStrikeCooldown = sameStrikeLostLast ? STRIKE_LOSS_LOCKOUT_MS : STRIKE_LOCKOUT_MS;
    if (timeSinceExit < requiredStrikeCooldown) {
      return true;
    }
  }

  // Post-Profit Peak-Exhaustion Guard:
  // Once we already booked a profit on this strike today, NEVER buy it back at or below its
  // prior exited peak (+2% clearance required), avoiding lower-high bull traps.
  if (sameStrikeWonBefore && liveOptLtp > 0) {
    const priorPeakLtp = Math.max(
      Number(sameStrikeRecent?.highestLTP || 0),
      ...sameStrikeTrades.map((t: any) => Number(t.highestLTP || t.sellPrice || 0)),
    );
    if (priorPeakLtp > 0 && liveOptLtp <= priorPeakLtp * 1.02) {
      return true;
    }
  }

  // 1. Underlying Index Post-Loss Lockout (Anti-Whipsaw Shield):
  // When an index trade terminates with a net loss (e.g. underlying parameter reversal or stop loss),
  // that index is unstable and whipsawing in a chop range. Wait INDEX_LOSS_LOCKOUT_MS (12 minutes)
  // before entering ANY position (CE or PE) on that same index, and 45 minutes if 2 consecutive losses occurred.
  const targetMeta = extractIndexAndSide(optionSymbol);
  if (targetMeta.prefix) {
    const indexTrades = combinedTrades
      .filter((h: any) => extractIndexAndSide(h?.symbol).prefix === targetMeta.prefix)
      .sort((a: any, b: any) => {
        const tA = new Date(a.closeTime || a.timestamp || 0).getTime();
        const tB = new Date(b.closeTime || b.timestamp || 0).getTime();
        return tB - tA;
      });

    const newestIndexTrade = indexTrades[0] || null;
    if (newestIndexTrade) {
      const newestIndexTs = new Date(
        newestIndexTrade.closeTime || newestIndexTrade.timestamp || 0,
      ).getTime();
      const newestIndexNet = getTradeNetPnL(newestIndexTrade);
      if (newestIndexNet < 0) {
        let consecutiveLosses = 0;
        for (const t of indexTrades) {
          if (getTradeNetPnL(t) < 0) consecutiveLosses++;
          else break;
        }
        const requiredIndexLockout =
          consecutiveLosses >= 2 ? INDEX_CONSECUTIVE_LOSS_LOCKOUT_MS : INDEX_LOSS_LOCKOUT_MS;
        if (nowMs - newestIndexTs < requiredIndexLockout) {
          return true;
        }
      }
    }

    // 2. Same-Underlying + Same-Direction (CE/PE) Wave Exhaustion Cooldown (5 minutes):
    // After exiting a winning index CE/PE trade, wait 5 minutes before jumping into another contract
    // on the same index & same direction so we don't buy the dying tail of the same move.
    if (targetMeta.side) {
      const sameSideNewest = indexTrades
        .filter((h: any) => extractIndexAndSide(h?.symbol).side === targetMeta.side)
        .map((h: any) => new Date(h.closeTime || h.timestamp || 0).getTime())
        .sort((a: number, b: number) => b - a)[0];

      if (sameSideNewest > 0 && nowMs - sameSideNewest < SAME_UNDERLYING_DIRECTION_COOLDOWN_MS) {
        return true;
      }
    }
  }

  return false;
}

