// AIZA-QUANT PULSE: Proprietary 5-pillar orthogonal AI indicator with
// Bayesian-smoothed self-learning from real closed trades.
// Consolidates overlapping standard indicators into 5 independent pillars
// to eliminate double-counting and conflicting signal whipsaws.

export type PulseDirection = 'STRONG_CE' | 'CE' | 'NEUTRAL' | 'PE' | 'STRONG_PE';
export type PulseTrapRisk = 'LOW' | 'MODERATE' | 'HIGH' | 'EXTREME';
export type PulseRegime = 'TRENDING' | 'SIDEWAYS_CHOP' | 'HIGH_VIX_EVENT' | 'TRANSITION';
export type PremiumBandKey = 'LOW_LT_60' | 'SWEET_60_160' | 'MID_160_300' | 'HIGH_GT_300';
export type SessionWindowKey = 'OPEN_915_1015' | 'MID_1015_1300' | 'LATE_1300_1515';

export interface BucketStats {
  key: string;
  trades: number;
  wins: number;
  losses: number;
  winRatePct: number;
  netPnL: number;
  avgNetPnL: number;
  profitFactor: number;
  edgeMultiplier: number; // Bayesian-shrunk safe multiplier (0.72..1.28)
}

export interface PillarWeights {
  trendStructure: number;
  momentumVelocity: number;
  institutionalFlow: number;
  trapShield: number;
  macroEdge: number;
}

export interface SelfLearningProfile {
  mode: string;
  calibrationVersion: string;
  learningStage: 'CALIBRATING' | 'ACTIVE' | 'MATURE';
  sampleSize: number;
  wins: number;
  losses: number;
  winRatePct: number;
  grossProfit: number;
  grossLoss: number;
  totalNetPnL: number;
  avgNetPnL: number;
  profitFactor: number;
  peakCapturePct: number;
  pillarWeights: PillarWeights;
  byIndex: BucketStats[];
  byDirection: BucketStats[];
  byPremiumBand: BucketStats[];
  bySessionWindow: BucketStats[];
  bestIndex: string;
  weakestIndex: string;
  bestPremiumBand: string;
  bestSessionWindow: string;
  bestDirection: string;
  updatedAt: string;
  insightsMl: string[];
  insightsEn: string[];
}

export interface AizaQuantPulseInput {
  symbol: string;
  optionSide?: 'CE' | 'PE' | 'NEUTRAL';
  optionPremium?: number;
  // Pillar 1: Trend Structure
  supertrendSignal?: string;
  ema9?: number;
  ema21?: number;
  ema50?: number;
  price?: number;
  tf5m?: string;
  tf15m?: string;
  tf30m?: string;
  // Pillar 2: Momentum Velocity
  rsi?: number;
  macdHist?: number;
  prevMacdHist?: number;
  atr?: number;
  adx?: number;
  move1m?: number;
  move5m?: number;
  // Pillar 3: Institutional Flow
  vwapPosition?: string;
  rvol?: number;
  corporateHeavyweightScore?: number;
  oiBias?: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  // Pillar 4: Trap & Conflict Inputs
  upperWickRatio?: number;
  lowerWickRatio?: number;
  eventRiskLevel?: 'LOW' | 'ELEVATED' | 'HIGH';
  indiaVix?: number;
  // Pillar 5: Macro & Learned Edge
  macroScore?: number; // -100..+100
  profile?: SelfLearningProfile | null;
}

export interface AizaQuantPulseResult {
  symbol: string;
  score: number; // -100 to +100
  direction: PulseDirection;
  confidence: number; // 0 to 100
  regime: PulseRegime;
  trapRisk: PulseTrapRisk;
  conflictPenalty: number; // 0 to 40
  alphaMultiplier: number; // 0.65 to 1.30
  blockedByTrap: boolean;
  pillars: {
    trendStructure: number; // -100..+100
    momentumVelocity: number; // -100..+100
    institutionalFlow: number; // -100..+100
    trapShieldPenalty: number; // 0..100
    macroLearnedEdge: number; // -100..+100
  };
  learnedEdgeMultiplier: number;
  summaryEn: string;
  summaryMl: string;
}

export interface IndicatorAuditItem {
  name: string;
  category: 'KEEP_CORE' | 'MERGE_DEDUP' | 'PRUNE_NOISE';
  pillar: string;
  reasonEn: string;
  reasonMl: string;
}

const clamp = (n: number, lo: number, hi: number): number =>
  Math.max(lo, Math.min(hi, n));

export function normalizeIndexBucket(symbol?: string): string {
  const s = String(symbol || '').toUpperCase();
  if (s.includes('MIDCP') || s.includes('MID SELECT')) return 'MIDCPNIFTY';
  if (s.includes('FINNIFTY') || s.includes('FIN SERVICE')) return 'FINNIFTY';
  if (s.includes('BANKEX')) return 'BANKEX';
  if (s.includes('BANKNIFTY') || s.includes('NIFTY BANK')) return 'BANKNIFTY';
  if (s.includes('SENSEX')) return 'SENSEX';
  if (s.includes('NIFTY')) return 'NIFTY 50';
  return 'OTHER';
}

export function classifyPremiumBand(price: number): PremiumBandKey {
  if (!Number.isFinite(price) || price < 60) return 'LOW_LT_60';
  if (price <= 160) return 'SWEET_60_160';
  if (price <= 300) return 'MID_160_300';
  return 'HIGH_GT_300';
}

export function formatPremiumBandLabel(band: string): string {
  switch (band) {
    case 'LOW_LT_60':
      return '₹10–₹59';
    case 'SWEET_60_160':
      return '₹60–₹160';
    case 'MID_160_300':
      return '₹161–₹300';
    case 'HIGH_GT_300':
      return '₹300+';
    default:
      return band;
  }
}

export function classifyIstWindow(timestampIsoOrMs?: string | number): SessionWindowKey {
  const ts =
    typeof timestampIsoOrMs === 'number'
      ? timestampIsoOrMs
      : timestampIsoOrMs
        ? Date.parse(timestampIsoOrMs)
        : NaN;
  if (!Number.isFinite(ts) || ts <= 0) return 'MID_1015_1300';
  const istMins = (new Date(ts).getUTCHours() * 60 + new Date(ts).getUTCMinutes() + 330) % 1440;
  if (istMins < 10 * 60 + 15) return 'OPEN_915_1015';
  if (istMins < 13 * 60) return 'MID_1015_1300';
  return 'LATE_1300_1515';
}

export function formatWindowLabel(key: string): string {
  switch (key) {
    case 'OPEN_915_1015':
      return '09:15–10:15 IST';
    case 'MID_1015_1300':
      return '10:15–13:00 IST';
    case 'LATE_1300_1515':
      return '13:00–15:15 IST';
    default:
      return key;
  }
}

function getTradeNet(t: any): number {
  const val = t?.netRealizedPnL ?? t?.netPnL ?? t?.realizedPnL ?? t?.pnl ?? 0;
  return Number.isFinite(Number(val)) ? Number(val) : 0;
}

function buildBuckets(rows: Array<{ key: string; net: number }>): BucketStats[] {
  const map = new Map<string, { trades: number; wins: number; losses: number; grossWin: number; grossLoss: number; net: number }>();
  for (const r of rows) {
    const cur = map.get(r.key) || { trades: 0, wins: 0, losses: 0, grossWin: 0, grossLoss: 0, net: 0 };
    cur.trades += 1;
    cur.net += r.net;
    if (r.net > 0) {
      cur.wins += 1;
      cur.grossWin += r.net;
    } else if (r.net < 0) {
      cur.losses += 1;
      cur.grossLoss += Math.abs(r.net);
    }
    map.set(r.key, cur);
  }

  // Bayesian shrinkage prior (pseudo-count = 6 trades at 50% neutral edge) to avoid overfitting small samples
  const PRIOR_N = 6;
  const list: BucketStats[] = [];
  for (const [key, b] of map.entries()) {
    const winRatePct = b.trades > 0 ? Number(((b.wins / b.trades) * 100).toFixed(1)) : 0;
    const avgNetPnL = b.trades > 0 ? Number((b.net / b.trades).toFixed(2)) : 0;
    const profitFactor =
      b.grossLoss > 0
        ? Number((b.grossWin / b.grossLoss).toFixed(2))
        : b.grossWin > 0
          ? 2.5
          : 0;
    const shrunkWr = (b.wins + PRIOR_N * 0.5) / (b.trades + PRIOR_N);
    const pfAdj = profitFactor > 1.2 ? 0.08 : profitFactor < 0.7 && b.trades >= 3 ? -0.1 : 0;
    const edgeMultiplier = Number(clamp(1.0 + (shrunkWr - 0.5) * 0.9 + pfAdj, 0.72, 1.28).toFixed(2));
    list.push({
      key,
      trades: b.trades,
      wins: b.wins,
      losses: b.losses,
      winRatePct,
      netPnL: Number(b.net.toFixed(2)),
      avgNetPnL,
      profitFactor,
      edgeMultiplier,
    });
  }

  return list.sort((a, b) => b.netPnL - a.netPnL);
}

export function buildSelfLearningProfile(
  trades: any[],
  mode = 'PAPER_TRADING',
): SelfLearningProfile {
  const realTrades = (Array.isArray(trades) ? trades : []).filter((t) => {
    const reason = String(t?.exitReason || t?.reason || '').toUpperCase();
    if (reason.includes('[TEST EXIT]')) return false;
    const hasSym = Boolean(t?.symbol);
    const isClosed = Boolean(t?.closeTime || t?.sellPrice !== undefined || t?.realizedPnL !== undefined);
    return hasSym && isClosed;
  });

  let wins = 0;
  let losses = 0;
  let grossProfit = 0;
  let grossLoss = 0;
  let totalNetPnL = 0;
  let peakSum = 0;
  let capturedPeakSum = 0;

  const indexRows: Array<{ key: string; net: number }> = [];
  const dirRows: Array<{ key: string; net: number }> = [];
  const premRows: Array<{ key: string; net: number }> = [];
  const winRows: Array<{ key: string; net: number }> = [];

  for (const t of realTrades) {
    const net = getTradeNet(t);
    totalNetPnL += net;
    if (net > 0) {
      wins += 1;
      grossProfit += net;
    } else if (net < 0) {
      losses += 1;
      grossLoss += Math.abs(net);
    }

    const peak = Number(t?.highestNetPnl ?? t?.highestPnl ?? 0);
    if (Number.isFinite(peak) && peak > 100) {
      peakSum += peak;
      capturedPeakSum += Math.max(0, Math.min(peak, net));
    }

    const idxKey = normalizeIndexBucket(t.symbol);
    indexRows.push({ key: idxKey, net });

    const symUp = String(t.symbol || '').toUpperCase();
    const dirKey = /(?:\b|\d)PE(?:\b|$)/.test(symUp) ? 'PE' : 'CE';
    dirRows.push({ key: dirKey, net });

    const buyPrice = Number(t?.buyPrice || 0);
    premRows.push({ key: classifyPremiumBand(buyPrice), net });

    const openRef = t?.openTime || t?.openedAtMs;
    winRows.push({ key: classifyIstWindow(openRef), net });
  }

  const sampleSize = realTrades.length;
  const winRatePct = sampleSize > 0 ? Number(((wins / sampleSize) * 100).toFixed(1)) : 0;
  const avgNetPnL = sampleSize > 0 ? Number((totalNetPnL / sampleSize).toFixed(2)) : 0;
  const profitFactor =
    grossLoss > 0
      ? Number((grossProfit / grossLoss).toFixed(2))
      : grossProfit > 0
        ? 2.5
        : 0;
  const peakCapturePct = peakSum > 0 ? Number(((capturedPeakSum / peakSum) * 100).toFixed(1)) : 0;

  const byIndex = buildBuckets(indexRows);
  const byDirection = buildBuckets(dirRows);
  const byPremiumBand = buildBuckets(premRows);
  const bySessionWindow = buildBuckets(winRows);

  const learningStage: SelfLearningProfile['learningStage'] =
    sampleSize >= 40 ? 'MATURE' : sampleSize >= 15 ? 'ACTIVE' : 'CALIBRATING';

  // Auto-tune pillar weights smoothly based on real win-rate & peak capture
  const trapBias = sampleSize >= 10 && winRatePct < 48 ? 0.05 : 0;
  const trendBias = sampleSize >= 10 && profitFactor >= 1.25 ? 0.04 : 0;
  const flowBias = sampleSize >= 10 && peakCapturePct < 45 ? 0.03 : 0;

  const rawW = {
    trendStructure: 0.28 + trendBias,
    momentumVelocity: 0.22,
    institutionalFlow: 0.24 + flowBias,
    trapShield: 0.14 + trapBias,
    macroEdge: 0.12,
  };
  const sumW =
    rawW.trendStructure +
    rawW.momentumVelocity +
    rawW.institutionalFlow +
    rawW.trapShield +
    rawW.macroEdge;

  const pillarWeights: PillarWeights = {
    trendStructure: Number((rawW.trendStructure / sumW).toFixed(3)),
    momentumVelocity: Number((rawW.momentumVelocity / sumW).toFixed(3)),
    institutionalFlow: Number((rawW.institutionalFlow / sumW).toFixed(3)),
    trapShield: Number((rawW.trapShield / sumW).toFixed(3)),
    macroEdge: Number((rawW.macroEdge / sumW).toFixed(3)),
  };

  const reliableIndices = byIndex.filter((x) => x.trades >= 2);
  const bestIndex = (reliableIndices[0] || byIndex[0])?.key || 'NIFTY 50';
  const weakestIndex =
    (reliableIndices[reliableIndices.length - 1] || byIndex[byIndex.length - 1])?.key || 'NONE';
  const bestPremiumBand =
    (byPremiumBand.filter((x) => x.trades >= 2)[0] || byPremiumBand[0])?.key || 'SWEET_60_160';
  const bestSessionWindow =
    (bySessionWindow.filter((x) => x.trades >= 2)[0] || bySessionWindow[0])?.key || 'OPEN_915_1015';
  const bestDirection = (byDirection[0]?.key || 'CE');

  const insightsEn: string[] = [];
  const insightsMl: string[] = [];

  if (sampleSize === 0) {
    insightsEn.push('Waiting for closed trades to begin self-learning calibration.');
    insightsMl.push('സ്വയം പഠിക്കാനും ഭാരം ക്രമീകരിക്കാനും ആദ്യ ട്രേഡ് ഫലങ്ങൾക്കായി കാത്തിരിക്കുന്നു.');
  } else {
    insightsEn.push(
      `Calibrated across ${sampleSize} real ${mode === 'PAPER_TRADING' ? 'paper' : 'live'} trades (Win Rate ${winRatePct}%, PF ${profitFactor}).`,
    );
    insightsMl.push(
      `${sampleSize} യഥാർത്ഥ ${mode === 'PAPER_TRADING' ? 'പേപ്പർ' : 'ലൈവ്'} ട്രേഡുകളിൽ നിന്ന് പഠിച്ചു (വിജയനിരക്ക് ${winRatePct}%, PF ${profitFactor}).`,
    );

    if (byIndex.length > 0 && byIndex[0].netPnL > 0) {
      insightsEn.push(
        `Strongest index so far: ${bestIndex} (+₹${byIndex[0].netPnL.toFixed(0)} across ${byIndex[0].trades} trades).`,
      );
      insightsMl.push(
        `ഇതുവരെ മികച്ച പ്രകടനം: ${bestIndex} (${byIndex[0].trades} ട്രേഡിൽ +₹${byIndex[0].netPnL.toFixed(0)}).`,
      );
    }
    const worst = reliableIndices[reliableIndices.length - 1];
    if (worst && worst.netPnL < -200) {
      insightsEn.push(
        `Auto-dampening weaker index ${worst.key} (₹${worst.netPnL.toFixed(0)}, multiplier ${worst.edgeMultiplier}x).`,
      );
      insightsMl.push(
        `നഷ്ടം വന്ന ${worst.key} തനിയെ നിയന്ത്രിക്കുന്നു (₹${worst.netPnL.toFixed(0)}, സ്കോർ ${worst.edgeMultiplier}x).`,
      );
    }
    insightsEn.push(
      `Best premium sweet spot learned: ${formatPremiumBandLabel(bestPremiumBand)} • Best window: ${formatWindowLabel(bestSessionWindow)}.`,
    );
    insightsMl.push(
      `മികച്ച പ്രീമിയം റേഞ്ച്: ${formatPremiumBandLabel(bestPremiumBand)} • മികച്ച സമയം: ${formatWindowLabel(bestSessionWindow)}.`,
    );
  }

  return {
    mode,
    calibrationVersion: `AQP-v${sampleSize}.${Math.round(winRatePct)}`,
    learningStage,
    sampleSize,
    wins,
    losses,
    winRatePct,
    grossProfit: Number(grossProfit.toFixed(2)),
    grossLoss: Number(grossLoss.toFixed(2)),
    totalNetPnL: Number(totalNetPnL.toFixed(2)),
    avgNetPnL,
    profitFactor,
    peakCapturePct,
    pillarWeights,
    byIndex,
    byDirection,
    byPremiumBand,
    bySessionWindow,
    bestIndex,
    weakestIndex,
    bestPremiumBand,
    bestSessionWindow,
    bestDirection,
    updatedAt: new Date().toISOString(),
    insightsMl,
    insightsEn,
  };
}

export function lookupLearnedEdgeMultiplier(
  profile: SelfLearningProfile | null | undefined,
  symbol: string,
  side?: 'CE' | 'PE' | 'NEUTRAL',
  premium?: number,
): number {
  if (!profile || profile.sampleSize < 6) return 1.0;
  const idxKey = normalizeIndexBucket(symbol);
  const idxStat = profile.byIndex.find((x) => x.key === idxKey);
  const dirStat = side && side !== 'NEUTRAL' ? profile.byDirection.find((x) => x.key === side) : undefined;
  const premStat =
    typeof premium === 'number' && premium > 0
      ? profile.byPremiumBand.find((x) => x.key === classifyPremiumBand(premium))
      : undefined;

  let mult = 1.0;
  if (idxStat) mult *= idxStat.edgeMultiplier;
  if (dirStat) mult *= 0.5 + 0.5 * dirStat.edgeMultiplier;
  if (premStat) mult *= 0.6 + 0.4 * premStat.edgeMultiplier;
  return Number(clamp(mult, 0.68, 1.3).toFixed(2));
}

export function computeAizaQuantPulse(input: AizaQuantPulseInput): AizaQuantPulseResult {
  const {
    symbol,
    optionSide = 'NEUTRAL',
    optionPremium = 0,
    supertrendSignal,
    ema9 = 0,
    ema21 = 0,
    ema50 = 0,
    price = 0,
    tf5m,
    tf15m,
    tf30m,
    rsi = 50,
    macdHist = 0,
    prevMacdHist = 0,
    atr = 0,
    adx = 18,
    move1m = 0,
    move5m = 0,
    vwapPosition,
    rvol = 1,
    corporateHeavyweightScore = 0,
    oiBias = 'NEUTRAL',
    upperWickRatio = 0,
    lowerWickRatio = 0,
    eventRiskLevel = 'LOW',
    indiaVix = 13.5,
    macroScore = 0,
    profile = null,
  } = input;

  // --- PILLAR 1: Consolidated Trend Structure (-100..+100) ---
  let trendScore = 0;
  if (supertrendSignal === 'BUY') trendScore += 35;
  else if (supertrendSignal === 'SELL') trendScore -= 35;

  if (ema9 > 0 && ema21 > 0) {
    trendScore += ema9 > ema21 ? 20 : ema9 < ema21 ? -20 : 0;
  }
  if (price > 0 && ema50 > 0) {
    trendScore += price > ema50 ? 15 : price < ema50 ? -15 : 0;
  }
  const mtfVotes = [tf5m, tf15m, tf30m].reduce((acc, tf) => {
    if (tf === 'BULLISH') return acc + 10;
    if (tf === 'BEARISH') return acc - 10;
    return acc;
  }, 0);
  trendScore = clamp(trendScore + mtfVotes, -100, 100);

  // --- PILLAR 2: ATR-Normalized Momentum Velocity (-100..+100) ---
  const safeAtr = Math.max(0.5, atr || price * 0.002 || 10);
  const vel1 = clamp((move1m / safeAtr) * 35, -35, 35);
  const vel5 = clamp((move5m / safeAtr) * 20, -35, 35);
  const rsiScore = clamp((rsi - 50) * 1.4, -30, 30);
  const macdAccel = macdHist > prevMacdHist ? 15 : macdHist < prevMacdHist ? -15 : 0;
  const macdSign = macdHist > 0 ? 10 : macdHist < 0 ? -10 : 0;
  const momentumScore = clamp(vel1 + vel5 + rsiScore * 0.6 + macdAccel + macdSign, -100, 100);

  // --- PILLAR 3: Institutional Flow & Participation (-100..+100) ---
  let flowScore = 0;
  if (vwapPosition === 'ABOVE') flowScore += 30;
  else if (vwapPosition === 'BELOW') flowScore -= 30;
  flowScore += clamp(corporateHeavyweightScore * 0.6, -35, 35);
  if (oiBias === 'BULLISH') flowScore += 20;
  else if (oiBias === 'BEARISH') flowScore -= 20;
  // RVOL amplifies conviction only when direction already exists
  const rvolScale = rvol >= 1.5 ? 1.2 : rvol < 0.8 ? 0.72 : 1.0;
  flowScore = clamp(flowScore * rvolScale, -100, 100);

  // --- Regime Detection ---
  let regime: PulseRegime = 'TRANSITION';
  if (eventRiskLevel === 'HIGH' || indiaVix >= 22) {
    regime = 'HIGH_VIX_EVENT';
  } else if (adx >= 23 && Math.abs(trendScore) >= 45) {
    regime = 'TRENDING';
  } else if (adx < 15.5 && rvol < 1.15) {
    regime = 'SIDEWAYS_CHOP';
  }

  // --- PILLAR 5: Macro & Self-Learned Edge (-100..+100) ---
  const learnedEdgeMultiplier = lookupLearnedEdgeMultiplier(
    profile,
    symbol,
    optionSide,
    optionPremium,
  );
  const learnedBonus = (learnedEdgeMultiplier - 1.0) * 100; // -32..+30
  const macroLearnedScore = clamp(macroScore * 0.7 + learnedBonus, -100, 100);

  // --- Dynamic Regime Weighting (Uses Self-Learned Base Weights) ---
  const baseW: PillarWeights = profile?.pillarWeights || {
    trendStructure: 0.28,
    momentumVelocity: 0.22,
    institutionalFlow: 0.24,
    trapShield: 0.14,
    macroEdge: 0.12,
  };
  let wTrend = baseW.trendStructure;
  let wMom = baseW.momentumVelocity;
  let wFlow = baseW.institutionalFlow;
  let wMacro = baseW.macroEdge;

  if (regime === 'TRENDING') {
    wTrend *= 1.2;
    wMom *= 1.15;
  } else if (regime === 'SIDEWAYS_CHOP') {
    wFlow *= 1.25;
    wTrend *= 0.7;
  } else if (regime === 'HIGH_VIX_EVENT') {
    wMacro *= 1.4;
    wMom *= 0.8;
  }
  const wSum = wTrend + wMom + wFlow + wMacro;
  const rawComposite =
    (trendScore * wTrend +
      momentumScore * wMom +
      flowScore * wFlow +
      macroLearnedScore * wMacro) /
    Math.max(0.01, wSum);

  // --- PILLAR 4: Trap & Inter-Pillar Conflict Shield ---
  const directionalPillars = [trendScore, momentumScore, flowScore].filter((v) => Math.abs(v) >= 18);
  const posCount = directionalPillars.filter((v) => v > 0).length;
  const negCount = directionalPillars.filter((v) => v < 0).length;
  let conflictPenalty = 0;
  if (posCount > 0 && negCount > 0) {
    conflictPenalty += 18; // Direct disagreement between core orthogonal pillars
  }
  if ((rawComposite > 20 && macroScore <= -35) || (rawComposite < -20 && macroScore >= 35)) {
    conflictPenalty += 14; // Fighting strong global macro flow
  }

  let trapPenalty = 0;
  if (rawComposite > 15 && upperWickRatio >= 0.62) trapPenalty += 24;
  if (rawComposite < -15 && lowerWickRatio >= 0.62) trapPenalty += 24;
  if (regime === 'SIDEWAYS_CHOP') trapPenalty += 18;
  if (eventRiskLevel === 'HIGH') trapPenalty += 45;
  else if (eventRiskLevel === 'ELEVATED') trapPenalty += 14;

  const totalShieldPenalty = clamp(conflictPenalty + trapPenalty, 0, 100);
  const dampedScore = Math.round(rawComposite * (1 - clamp(totalShieldPenalty, 0, 65) / 100));
  const finalScore = clamp(dampedScore, -100, 100);

  const trapRisk: PulseTrapRisk =
    totalShieldPenalty >= 55
      ? 'EXTREME'
      : totalShieldPenalty >= 35
        ? 'HIGH'
        : totalShieldPenalty >= 18
          ? 'MODERATE'
          : 'LOW';

  const blockedByTrap = trapRisk === 'EXTREME' || eventRiskLevel === 'HIGH';

  let direction: PulseDirection = 'NEUTRAL';
  if (finalScore >= 48) direction = 'STRONG_CE';
  else if (finalScore >= 18) direction = 'CE';
  else if (finalScore <= -48) direction = 'STRONG_PE';
  else if (finalScore <= -18) direction = 'PE';

  const rawConf = 35 + Math.abs(finalScore) * 0.72 - totalShieldPenalty * 0.25;
  const confidence = Math.round(clamp(rawConf, 10, 96));

  // Alignment multiplier applied to option candidate alpha score
  let alignMult = 1.0;
  if (optionSide === 'CE') {
    alignMult = finalScore >= 35 ? 1.15 : finalScore >= 15 ? 1.06 : finalScore <= -20 ? 0.76 : 0.94;
  } else if (optionSide === 'PE') {
    alignMult = finalScore <= -35 ? 1.15 : finalScore <= -15 ? 1.06 : finalScore >= 20 ? 0.76 : 0.94;
  }
  if (trapRisk === 'HIGH') alignMult *= 0.84;
  const alphaMultiplier = Number(
    clamp(alignMult * (0.6 + 0.4 * learnedEdgeMultiplier), 0.65, 1.3).toFixed(2),
  );

  const summaryEn = blockedByTrap
    ? `Trap/Event Shield active (${trapRisk}) — pausing fresh entries.`
    : `${direction.replace('_', ' ')} (${finalScore >= 0 ? '+' : ''}${finalScore}) • ${regime} • Conf ${confidence}% • Edge ${learnedEdgeMultiplier}x`;
  const summaryMl = blockedByTrap
    ? `ട്രാപ്പ്/ഇവന്റ് റിസ്ക് ഷീൽഡ് (${trapRisk}) സജീവം — പുതിയ എൻട്രി നിർത്തിവെക്കുന്നു.`
    : `${direction.replace('_', ' ')} (${finalScore >= 0 ? '+' : ''}${finalScore}) • ${regime} • ഉറപ്പ് ${confidence}% • ലേണിംഗ് ${learnedEdgeMultiplier}x`;

  return {
    symbol,
    score: finalScore,
    direction,
    confidence,
    regime,
    trapRisk,
    conflictPenalty,
    alphaMultiplier,
    blockedByTrap,
    pillars: {
      trendStructure: Math.round(trendScore),
      momentumVelocity: Math.round(momentumScore),
      institutionalFlow: Math.round(flowScore),
      trapShieldPenalty: Math.round(totalShieldPenalty),
      macroLearnedEdge: Math.round(macroLearnedScore),
    },
    learnedEdgeMultiplier,
    summaryEn,
    summaryMl,
  };
}

export interface AizaEntryGateResult {
  allowed: boolean;
  reason: string;
  premiumMultiplier: number;
}

export function evaluateAizaEntryGate(params: {
  pulse: AizaQuantPulseResult;
  optionSide: 'CE' | 'PE' | 'NEUTRAL';
  optionPremium: number;
  effectiveCapital: number;
  sampleSize?: number;
  istMinutes?: number;
  bidAskRatio?: number;
  absDelta?: number;
  indexEdgeMultiplier?: number;
  todayClosedTradeCount?: number;
}): AizaEntryGateResult {
  const {
    pulse,
    optionSide,
    optionPremium,
    effectiveCapital,
    sampleSize = 0,
    istMinutes,
    bidAskRatio,
    absDelta,
    indexEdgeMultiplier,
    todayClosedTradeCount = 0,
  } = params;

  if (pulse.blockedByTrap) {
    return {
      allowed: false,
      reason: `Trap/Event Shield (${pulse.trapRisk})`,
      premiumMultiplier: 0.7,
    };
  }

  // Never enter directly against the 5-pillar orthogonal AI consensus.
  if (optionSide === 'CE' && pulse.score <= -20) {
    return {
      allowed: false,
      reason: `Counter-pulse CE entry blocked (Pulse ${pulse.score})`,
      premiumMultiplier: 0.76,
    };
  }
  if (optionSide === 'PE' && pulse.score >= 20) {
    return {
      allowed: false,
      reason: `Counter-pulse PE entry blocked (Pulse +${pulse.score})`,
      premiumMultiplier: 0.76,
    };
  }

  // Live order-book sanity: block seller-dominated entries (<0.75x) AND spoofed thin-book skew (>8x, e.g. 27x–36x).
  if (typeof bidAskRatio === 'number' && Number.isFinite(bidAskRatio) && bidAskRatio > 0) {
    if (bidAskRatio < 0.75) {
      return {
        allowed: false,
        reason: `Weak buyer depth at entry (Bid/Ask ${bidAskRatio.toFixed(2)}x < 0.75x)`,
        premiumMultiplier: 0.8,
      };
    }
    if (bidAskRatio > 8.0) {
      return {
        allowed: false,
        reason: `Abnormal/thin order-book skew at entry (Bid/Ask ${bidAskRatio.toFixed(1)}x > 8.0x)`,
        premiumMultiplier: 0.8,
      };
    }
  }

  // Keep options in responsive liquid delta sweet spot (avoid deep-ITM -0.70 traps & lottery OTM).
  if (typeof absDelta === 'number' && Number.isFinite(absDelta) && absDelta > 0) {
    if (absDelta > 0.63 || absDelta < 0.36) {
      return {
        allowed: false,
        reason: `Delta ${absDelta.toFixed(2)} outside optimal 0.36–0.63 liquidity zone`,
        premiumMultiplier: 0.85,
      };
    }
  }

  // Prefer the empirically profitable ₹60–₹160 sweet spot on sub-₹1.5L accounts and
  // require A+ conviction before buying expensive >₹300 contracts (prevents SENSEX ₹512–₹612 losses).
  const isSub150k = effectiveCapital > 0 && effectiveCapital < 150000;
  const band = classifyPremiumBand(optionPremium);
  let premiumMultiplier = 1.0;
  if (isSub150k && optionPremium > 0) {
    if (band === 'SWEET_60_160') {
      premiumMultiplier = 1.12;
    } else if (band === 'MID_160_300') {
      premiumMultiplier = 0.88;
    } else if (band === 'HIGH_GT_300') {
      premiumMultiplier = 0.8;
      if (Math.abs(pulse.score) < 40 || pulse.confidence < 62 || pulse.trapRisk !== 'LOW') {
        return {
          allowed: false,
          reason: `High-premium ₹${optionPremium.toFixed(0)} requires A+ pulse (|${pulse.score}|<40, Conf ${pulse.confidence}%, Trap ${pulse.trapRisk})`,
          premiumMultiplier,
        };
      }
    }
  }

  // Midday & late-session chop filter (10:15–15:15 IST accounted for 40 of 53 trades & -₹6,517 net loss).
  // Require stronger directional conviction so quiet chop stops burning brokerage fees.
  if (typeof istMinutes === 'number' && Number.isFinite(istMinutes) && istMinutes >= 10 * 60 + 15) {
    const passesMiddayFilter =
      Math.abs(pulse.score) >= 28 && pulse.confidence >= 56 && pulse.trapRisk !== 'HIGH';
    if (!passesMiddayFilter) {
      return {
        allowed: false,
        reason: `Midday/late chop guard requires stronger pulse (|${pulse.score}|<28, Conf ${pulse.confidence}%, Trap ${pulse.trapRisk})`,
        premiumMultiplier,
      };
    }
  }

  // When self-learning has >= 6 real trades and flags a weak bucket OR weak index (<= 0.88x,
  // e.g. SENSEX 0.84x / MIDCPNIFTY 0.87x), demand strong conviction & low trap risk.
  const isWeakEdge =
    pulse.learnedEdgeMultiplier <= 0.88 ||
    (typeof indexEdgeMultiplier === 'number' && indexEdgeMultiplier <= 0.88);
  if (sampleSize >= 6 && isWeakEdge) {
    const hasHighConviction =
      Math.abs(pulse.score) >= 35 &&
      pulse.confidence >= 60 &&
      pulse.trapRisk === 'LOW';
    if (!hasHighConviction) {
      return {
        allowed: false,
        reason: `Weak learned edge (${Math.min(pulse.learnedEdgeMultiplier, indexEdgeMultiplier ?? pulse.learnedEdgeMultiplier).toFixed(2)}x) lacks A+ conviction (Pulse ${pulse.score}, Conf ${pulse.confidence}%, Trap ${pulse.trapRisk})`,
        premiumMultiplier,
      };
    }
  }

  // Quality-first daily brokerage guard: progressively raise the quality bar after 4+ trades
  // so round-trip brokerage cannot erase positive gross gains without capping strong winning days.
  if (todayClosedTradeCount >= 6) {
    const isAPlusRunner =
      Math.abs(pulse.score) >= 38 &&
      pulse.confidence >= 62 &&
      pulse.trapRisk === 'LOW';
    if (!isAPlusRunner) {
      return {
        allowed: false,
        reason: `Daily brokerage churn guard (${todayClosedTradeCount} trades today) requires A+ pulse (|${pulse.score}|<38, Conf ${pulse.confidence}%, Trap ${pulse.trapRisk})`,
        premiumMultiplier,
      };
    }
  } else if (todayClosedTradeCount >= 4) {
    const isHighQualitySetup =
      Math.abs(pulse.score) >= 34 &&
      pulse.confidence >= 58 &&
      pulse.trapRisk !== 'HIGH';
    if (!isHighQualitySetup) {
      return {
        allowed: false,
        reason: `Daily brokerage guard (${todayClosedTradeCount} trades today) requires strong setup (|${pulse.score}|<34, Conf ${pulse.confidence}%, Trap ${pulse.trapRisk})`,
        premiumMultiplier,
      };
    }
  }

  return {
    allowed: true,
    reason: 'OK',
    premiumMultiplier,
  };
}

export const INDICATOR_CLARITY_AUDIT: IndicatorAuditItem[] = [
  {
    name: 'Trend Structure (Supertrend + EMA21/50)',
    category: 'KEEP_CORE',
    pillar: 'Pillar 1',
    reasonEn: 'Consolidated into ONE trend vote instead of counting 4 overlapping trend lines separately.',
    reasonMl: 'ഒരേപോലുള്ള 4 ട്രെൻഡ് ലൈനെ വെവ്വേറെ എണ്ണാതെ ഒരൊറ്റ ശക്തമായ ട്രെൻഡ് വോട്ടാക്കി മാറ്റി.',
  },
  {
    name: 'Momentum Velocity (ATR-Normalized + RSI + MACD Slope)',
    category: 'KEEP_CORE',
    pillar: 'Pillar 2',
    reasonEn: 'Measures true thrust vs noise instead of chasing late lagging crossovers.',
    reasonMl: 'വൈകി വരുന്ന ക്രോസ്ഓവറിന് പകരം വിലയുടെ യഥാർത്ഥ വേഗതയും ശക്തിയും അളക്കുന്നു.',
  },
  {
    name: 'Institutional Flow (VWAP + RVOL + Heavyweights + OI)',
    category: 'KEEP_CORE',
    pillar: 'Pillar 3',
    reasonEn: 'Confirms big-money participation behind the move.',
    reasonMl: 'നീക്കത്തിന് പിന്നിൽ വലിയ സ്ഥാപനങ്ങളുടെ വോളിയവും പിന്തുണയും ഉണ്ടോ എന്ന് ഉറപ്പാക്കുന്നു.',
  },
  {
    name: 'Trap & Conflict Shield (Wicks + Disagreement + Event Risk)',
    category: 'KEEP_CORE',
    pillar: 'Pillar 4',
    reasonEn: 'Directly catches fake spikes and penalizes conflicting signals before entry.',
    reasonMl: 'കള്ള-സ്പൈക്കുകളും ഇൻഡിക്കേറ്റർ വൈരുദ്ധ്യങ്ങളും എൻട്രിക്ക് മുമ്പേ തടയുന്നു.',
  },
  {
    name: 'Macro & Self-Learning Trade Edge',
    category: 'KEEP_CORE',
    pillar: 'Pillar 5',
    reasonEn: 'Combines live global cues with win-rate edge learned from your own closed trades.',
    reasonMl: 'ആഗോള സൂചനകളും നിങ്ങളുടെ സ്വന്തം ട്രേഡുകളിൽ നിന്ന് പഠിച്ച വിജയ ചരിത്രവും ചേർക്കുന്നു.',
  },
  {
    name: 'Duplicate EMA 9/21 + Supertrend + 5m/15m Votes',
    category: 'MERGE_DEDUP',
    pillar: 'Merged -> Pillar 1',
    reasonEn: 'All derive from price trend; double-counting them inflates false confidence.',
    reasonMl: 'ഇവയെല്ലാം ഒരേ വിലയുടെ ട്രെൻഡിൽ നിന്ന് വരുന്നതാണ്; വെവ്വേറെ എണ്ണുന്നത് തെറ്റായ ഉറപ്പ് ഉണ്ടാക്കും.',
  },
  {
    name: 'Overlapping RSI + MACD Line + Candlestick Green/Red',
    category: 'MERGE_DEDUP',
    pillar: 'Merged -> Pillar 2',
    reasonEn: 'Consolidated to prevent choppy candles from firing multiple redundant buy/sell signals.',
    reasonMl: 'ആവർത്തിച്ചുള്ള സിഗ്നലുകളും കൺഫ്യൂഷനും ഒഴിവാക്കാൻ ഇവയെ ഒരു വേഗതാ സ്കോറിലേക്ക് ലയിപ്പിച്ചു.',
  },
  {
    name: 'Standalone 1-Min Candle Crossovers & Low-ADX Breakouts',
    category: 'PRUNE_NOISE',
    pillar: 'Vetoed by Pillar 4',
    reasonEn: 'Highest source of retail whipsaws and brokerage-heavy losses; pruned during chop.',
    reasonMl: 'ഏറ്റവും കൂടുതൽ നഷ്ടവും ഫേക്ക് സിഗ്നലും ഉണ്ടാക്കുന്ന 1m നോയ്‌സും സൈഡ്‌വേസ് ബ്രേക്ക്ഔട്ടും ഒഴിവാക്കി.',
  },
];
