// Cached live state for AIZA-QUANT PULSE self-learning profile, per-index
// pulse scores, and AIZA-BEST STRIKE RADAR snapshot.
import {
  buildSelfLearningProfile,
  INDICATOR_CLARITY_AUDIT,
  type AizaQuantPulseResult,
  type IndicatorAuditItem,
  type SelfLearningProfile,
} from './aizaQuantPulse';
import {
  evaluateBestStrikeRadar,
  type BestStrikeRadarSnapshot,
} from './bestStrikeRadar';

export interface AizaQuantFullSnapshot {
  selfLearning: SelfLearningProfile;
  radar: BestStrikeRadarSnapshot;
  latestPulses: AizaQuantPulseResult[];
  indicatorAudit: IndicatorAuditItem[];
  updatedAt: string;
}

let cachedProfileKey = '';
let cachedProfile: SelfLearningProfile | null = null;
let latestPulses: AizaQuantPulseResult[] = [];
let latestRadar: BestStrikeRadarSnapshot | null = null;

export function getOrRefreshSelfLearningProfile(
  trades: any[],
  mode: string,
): SelfLearningProfile {
  const count = Array.isArray(trades) ? trades.length : 0;
  const last = count > 0 ? trades[0] : null;
  const key = `${mode}:${count}:${last?.closeTime || last?.id || ''}`;
  if (cachedProfile && cachedProfileKey === key) {
    return cachedProfile;
  }
  cachedProfile = buildSelfLearningProfile(trades, mode);
  cachedProfileKey = key;
  return cachedProfile;
}

export function setLatestAizaPulses(pulses: AizaQuantPulseResult[]): void {
  latestPulses = pulses.slice(0, 12);
}

export function getLatestAizaPulses(): AizaQuantPulseResult[] {
  return latestPulses;
}

export function setLatestBestStrikeRadar(snapshot: BestStrikeRadarSnapshot): void {
  latestRadar = snapshot;
}

export function getLatestAizaQuantSnapshot(params: {
  trades: any[];
  mode: string;
  availableCapital: number;
}): AizaQuantFullSnapshot {
  const selfLearning = getOrRefreshSelfLearningProfile(params.trades, params.mode);
  const radar =
    latestRadar && Math.abs(latestRadar.availableCapital - params.availableCapital) < 500
      ? latestRadar
      : evaluateBestStrikeRadar({
          availableCapital: params.availableCapital,
          candidates: [],
          profile: selfLearning,
        });
  return {
    selfLearning,
    radar,
    latestPulses,
    indicatorAudit: INDICATOR_CLARITY_AUDIT,
    updatedAt: new Date().toISOString(),
  };
}
