// Entry capital guard: blocks a candidate when the live margin or the virtual
// paper balance cannot fund one lot including brokerage.
import { botConfig, botLogs, paperPositions, paperTradeHistory } from '../../../state';
import { getPaperInitialCapital } from '../../persistence';
import { computePaperBalance } from './capitalSizing';
import { formatIstTimeString } from '../../../lib/history/timeUtils';

export interface CapitalGuardCandidate {
  optionSymbol: string;
  entryRequiredCash?: number;
  totalRequiredCashWithBrokerage: number;
}

/** True when the candidate must be skipped for lack of funds. */
export function isBlockedByCapitalGuard(
  cand: CapitalGuardCandidate,
  liveAvailableMargin: number,
): boolean {
  if (botConfig.mode === 'UPSTOX_LIVE') {
    const requiredLiveEntryCash = Number(
      cand.entryRequiredCash || cand.totalRequiredCashWithBrokerage,
    );
    if (liveAvailableMargin <= 0 || requiredLiveEntryCash > liveAvailableMargin) {
      const warnMsg = `[LIVE CAPITAL GUARD] ⚠️ ബാലൻസ് കുറവായതിനാൽ (₹${liveAvailableMargin.toLocaleString('en-IN')}) പുതിയ ട്രേഡ് എടുത്തില്ല. ഗുണനിലവാരമുള്ള ട്രേഡിന് ₹${requiredLiveEntryCash.toLocaleString('en-IN')} ആവശ്യമാണ്. അനാവശ്യ OTM ട്രേഡുകൾ ഒഴിവാക്കി പണം സംരക്ഷിച്ചു.`;
      botLogs.unshift({
        id: Date.now().toString(),
        time: formatIstTimeString(),
        message: warnMsg,
        type: 'ERROR',
      });
      if (botLogs.length > 200) botLogs.length = 200;
      return true;
    }
  } else if (botConfig.mode === 'PAPER_TRADING') {
    const currentPaperBalance = computePaperBalance({
      initialCapital: getPaperInitialCapital(),
      paperBalanceResetAt: Number(botConfig.paperBalanceResetAt || 0),
      openPaperPositions: paperPositions,
      paperTradeHistory,
    });

    if (cand.totalRequiredCashWithBrokerage > currentPaperBalance) {
      const warnMsg = `[PAPER CAPITAL GUARD] Cannot buy ${cand.optionSymbol}: 1 Lot requires ₹${cand.totalRequiredCashWithBrokerage.toLocaleString('en-IN')}, but virtual balance is only ₹${currentPaperBalance.toFixed(2)}. Trade blocked to prevent overleveraging.`;
      botLogs.unshift({
        id: Date.now().toString(),
        time: formatIstTimeString(),
        message: warnMsg,
        type: 'ERROR',
      });
      if (botLogs.length > 200) botLogs.length = 200;
      return true;
    }
  }

  return false;
}
