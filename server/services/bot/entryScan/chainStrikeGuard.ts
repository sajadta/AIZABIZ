// Smart anti-churn guard for chain scanning: delegates to unified strikeAntiChurn
// so chain selection and final entry sizing share identical re-entry protections.
import { isStrikeChurnBlocked } from './strikeAntiChurn';

export interface ChainStrikeGuardParams {
  instrumentKey?: string;
  optionSymbol?: string;
  liveOptLtp?: number;
  activeSessionTrades: any[];
  nowMs?: number;
}

/** True when the strike is still inside its entry cap, cooldown window, or prior peak trap. */
export function isChainStrikeCoolingDown(params: ChainStrikeGuardParams): boolean {
  const {
    instrumentKey = '',
    optionSymbol = '',
    liveOptLtp = 0,
    activeSessionTrades,
    nowMs,
  } = params;

  return isStrikeChurnBlocked({
    optionSymbol,
    optInstrumentKey: instrumentKey,
    activeSessionTrades,
    liveOptLtp,
    nowMs,
  });
}

