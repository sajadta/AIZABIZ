// PASS 2 of the entry scan: rank every verified candidate by institutional alpha
// and execute the single most profitable setup in paper or live mode.
import { botConfig, botLogs } from '../../../state';
import { isBlockedByCapitalGuard } from './entryCapitalGuard';
import { executePaperEntry } from './executePaperEntry';
import { executeLiveEntry } from './executeLiveEntry';
import { validateSizedCandidateSanity } from './preTradeSanity';
import { isPositionForIndex } from '../../../lib/instruments';
import type { SizedOptionCandidate, TrackedBotPosition } from './tradeTypes';
import { formatIstTimeString } from '../../../lib/history/timeUtils';

export interface ExecuteCandidatesContext {
  token: string;
  marketAlphaCandidates: SizedOptionCandidate[];
  activePositions: TrackedBotPosition[];
  maxAllowedConcurrent: number;
  effectiveCapital?: number;
  isDailyTradeLimitReached: boolean;
  isInPostExitCooldown: boolean;
  isTradingDay: boolean;
  isTradingHours: boolean;
  liveAvailableMargin: number;
}

export async function executeTopCandidates({
  token,
  marketAlphaCandidates,
  activePositions,
  maxAllowedConcurrent,
  effectiveCapital = 0,
  isDailyTradeLimitReached,
  isInPostExitCooldown,
  isTradingDay,
  isTradingHours,
  liveAvailableMargin,
}: ExecuteCandidatesContext): Promise<void> {
  if (
    marketAlphaCandidates.length > 0 &&
    activePositions.length < maxAllowedConcurrent &&
    !botConfig.dailyLossLocked &&
    !isDailyTradeLimitReached &&
    (!isInPostExitCooldown || marketAlphaCandidates.some((c) => (c.signal?.confidenceScore ?? 0) >= 75)) &&
    isTradingDay &&
    isTradingHours
  ) {
    if (botConfig.tradeMode === 'OPTIONS_ONLY') {
      for (let i = marketAlphaCandidates.length - 1; i >= 0; i--) {
        if (marketAlphaCandidates[i].isEquityTrade) {
          marketAlphaCandidates.splice(i, 1);
        }
      }
    }

    if (marketAlphaCandidates.length === 0) return;

    marketAlphaCandidates.sort((a, b) => b.alphaOpportunityScore - a.alphaOpportunityScore);

    const topPick = marketAlphaCandidates[0];
    const summaryIndices = marketAlphaCandidates
      .map(
        (c) =>
          `${c.idx.symbol}: Score ${c.alphaOpportunityScore} (+₹${c.expectedNetProfit.toFixed(0)})`,
      )
      .join(' | ');

    botLogs.unshift({
      id: Date.now().toString(),
      time: formatIstTimeString(),
      message: `[MULTI-INDEX CONCURRENT SCANNER] Slots Open: ${Math.max(0, maxAllowedConcurrent - activePositions.length)}/${maxAllowedConcurrent} | ${summaryIndices}. Top Pick: ${topPick.idx.symbol} (${topPick.optionSymbol})`,
      type: 'SIGNAL',
    });
    if (botLogs.length > 200) botLogs.length = 200;

    let remainingLiveMargin = Number(liveAvailableMargin || 0);
    let remainingPaperCash = Number(effectiveCapital || 0);

    for (const cand of marketAlphaCandidates) {
      if (activePositions.length >= maxAllowedConcurrent) break;

      const sanity = validateSizedCandidateSanity(cand);
      if (!sanity.valid) {
        botLogs.unshift({
          id: Date.now().toString(),
          time: formatIstTimeString(),
          message: `[PRE-TRADE SANITY BLOCK] Blocked ${cand.optionSymbol}: ${sanity.reason}`,
          type: 'WARN',
        });
        if (botLogs.length > 200) botLogs.length = 200;
        continue;
      }

      const isUnderlyingAlreadyOpen = activePositions.some((p) =>
        isPositionForIndex(p, cand.idx),
      );
      if (isUnderlyingAlreadyOpen) continue;

      if (botConfig.mode === 'UPSTOX_LIVE') {
        if (isBlockedByCapitalGuard(cand, remainingLiveMargin)) continue;
        if (token) {
          const entryPlaced = await executeLiveEntry({
            token,
            cand,
            liveAvailableMargin: remainingLiveMargin,
            activePositions,
          });
          if (entryPlaced) {
            remainingLiveMargin = Math.max(
              0,
              remainingLiveMargin - Number(cand.totalRequiredCashWithBrokerage || 0),
            );
          }
        }
      } else {
        if (isBlockedByCapitalGuard(cand, remainingPaperCash)) continue;
        const cashNeeded = Number(cand.totalRequiredCashWithBrokerage || cand.entryRequiredCash || 0);
        if (remainingPaperCash > 0 && cashNeeded > remainingPaperCash) continue;
        executePaperEntry(cand, activePositions);
        if (remainingPaperCash > 0) {
          remainingPaperCash = Math.max(0, remainingPaperCash - cashNeeded);
        }
      }
    }
  }
}
