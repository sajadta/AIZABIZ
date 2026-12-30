// AIZA-BEST STRIKE RADAR: Proprietary capital-aware AI filter that identifies
// which index, option side (CE/PE), strike, and premium band offer the best
// net profit potential after brokerage/taxes for the user's current available capital.

import {
  classifyPremiumBand,
  formatPremiumBandLabel,
  lookupLearnedEdgeMultiplier,
  normalizeIndexBucket,
  type SelfLearningProfile,
} from './aizaQuantPulse';

export interface RadarCandidateInput {
  symbol: string; // e.g. 'NIFTY 50'
  optionSymbol: string; // e.g. 'NIFTY 25300 CE'
  instrumentKey?: string;
  signalType: string;
  optionPrice: number;
  lotSize: number;
  quantity: number;
  requiredCash: number;
  expectedNetProfit: number;
  brokerageEst?: number;
  absDelta?: number;
  theta?: number;
  iv?: number;
  volume?: number;
  oi?: number;
  bidAskSpreadPct?: number;
  confidenceScore?: number;
  pulseScore?: number;
  blockedByTrap?: boolean;
}

export interface RadarPick {
  rank: number;
  isBestPick: boolean;
  indexSymbol: string;
  optionSymbol: string;
  side: 'CE' | 'PE' | 'NEUTRAL';
  optionPrice: number;
  premiumBand: string;
  lotSize: number;
  quantity: number;
  requiredCash: number;
  capitalUtilizationPct: number;
  expectedNetProfit: number;
  expectedNetRoiPct: number;
  radarScore: number; // 0..100
  learnedEdgeMultiplier: number;
  deltaEfficiency: number;
  reasonEn: string;
  reasonMl: string;
}

export interface BestStrikeRadarSnapshot {
  availableCapital: number;
  optimalPremiumRange: string;
  minRecommendedPremium: number;
  maxRecommendedPremium: number;
  bestPick: RadarPick | null;
  rankedOpportunities: RadarPick[];
  historicalBestIndex: string;
  historicalBestPremiumBand: string;
  updatedAt: string;
}

const clamp = (n: number, lo: number, hi: number): number =>
  Math.max(lo, Math.min(hi, n));

export function computeOptimalPremiumRange(availableCapital: number): {
  min: number;
  max: number;
  label: string;
} {
  if (!Number.isFinite(availableCapital) || availableCapital <= 0) {
    return { min: 60, max: 160, label: '₹60–₹160' };
  }
  if (availableCapital < 15000) {
    return { min: 25, max: 90, label: '₹25–₹90' };
  }
  if (availableCapital < 40000) {
    return { min: 50, max: 140, label: '₹50–₹140' };
  }
  if (availableCapital < 120000) {
    return { min: 60, max: 160, label: '₹60–₹160' };
  }
  return { min: 90, max: 280, label: '₹90–₹280' };
}

export function evaluateBestStrikeRadar(params: {
  availableCapital: number;
  candidates: RadarCandidateInput[];
  profile?: SelfLearningProfile | null;
}): BestStrikeRadarSnapshot {
  const { availableCapital, candidates, profile = null } = params;
  const optRange = computeOptimalPremiumRange(availableCapital);

  const scored: RadarPick[] = [];

  for (const c of candidates) {
    if (!c || c.optionPrice <= 0 || c.requiredCash <= 0 || c.blockedByTrap) continue;
    const symUp = String(c.optionSymbol || '').toUpperCase();
    const side: 'CE' | 'PE' | 'NEUTRAL' = /(?:\b|\d)PE(?:\b|$)/.test(symUp)
      ? 'PE'
      : /(?:\b|\d)CE(?:\b|$)/.test(symUp)
        ? 'CE'
        : 'NEUTRAL';

    const capitalUtilizationPct =
      availableCapital > 0
        ? Number(((c.requiredCash / availableCapital) * 100).toFixed(1))
        : 0;
    // Hard skip if single trade exceeds available cash
    if (availableCapital > 0 && c.requiredCash > availableCapital) continue;

    const expectedNetRoiPct = Number(
      ((c.expectedNetProfit / Math.max(100, c.requiredCash)) * 100).toFixed(1),
    );
    const absDelta = Number(c.absDelta ?? 0.52);
    const absTheta = Math.abs(Number(c.theta ?? 0));
    const spreadPct = Number(c.bidAskSpreadPct ?? 0.4);
    const premBandKey = classifyPremiumBand(c.optionPrice);
    const premBandLabel = formatPremiumBandLabel(premBandKey);

    // 1. Net ROI after brokerage (0..28 pts)
    const roiScore = clamp((expectedNetRoiPct / 20) * 28, 0, 28);

    // 2. Capital Fit & Concentration Safety (0..22 pts)
    let capScore = 16;
    if (capitalUtilizationPct >= 15 && capitalUtilizationPct <= 55) capScore = 22;
    else if (capitalUtilizationPct > 55 && capitalUtilizationPct <= 75) capScore = 15;
    else if (capitalUtilizationPct > 75) capScore = 6;
    else if (capitalUtilizationPct < 8) capScore = 10;

    // 3. Optimal Premium Band & Delta-Theta Sweet Spot (0..22 pts)
    let premScore = 10;
    if (c.optionPrice >= optRange.min && c.optionPrice <= optRange.max) premScore = 13;
    else if (premBandKey === 'HIGH_GT_300' && availableCapital > 0 && availableCapital < 150000) premScore = 2;
    else if (c.optionPrice < optRange.min * 0.7 || c.optionPrice > optRange.max * 1.5) premScore = 5;

    const deltaBonus =
      absDelta >= 0.46 && absDelta <= 0.65 ? 9 : absDelta >= 0.38 && absDelta <= 0.72 ? 6 : 2;
    const thetaDrag = c.optionPrice > 0 ? absTheta / c.optionPrice : 0;
    const thetaPenalty = thetaDrag > 0.14 ? 5 : thetaDrag > 0.09 ? 2 : 0;
    const deltaEfficiency = Number(clamp((premScore + deltaBonus - thetaPenalty) / 22, 0.1, 1).toFixed(2));
    const effScore = clamp(premScore + deltaBonus - thetaPenalty, 0, 22);

    // 4. Liquidity & Spread Quality (0..13 pts)
    let liqScore = 13;
    if (spreadPct > 1.2) liqScore = 4;
    else if (spreadPct > 0.7) liqScore = 8;
    else if (spreadPct > 0.45) liqScore = 11;

    // 5. Self-Learned Edge & Pulse Conviction (0..15 pts)
    const idxKey = normalizeIndexBucket(c.symbol);
    const learnedEdgeMultiplier = lookupLearnedEdgeMultiplier(profile, idxKey, side, c.optionPrice);
    const edgeScore = clamp(
      7.5 + (learnedEdgeMultiplier - 1.0) * 20 + (Math.abs(c.pulseScore ?? 0) / 100) * 3,
      0,
      15,
    );

    const radarScore = Number(clamp(roiScore + capScore + effScore + liqScore + edgeScore, 0, 100).toFixed(1));

    scored.push({
      rank: 0,
      isBestPick: false,
      indexSymbol: c.symbol,
      optionSymbol: c.optionSymbol,
      side,
      optionPrice: Number(c.optionPrice.toFixed(2)),
      premiumBand: premBandLabel,
      lotSize: c.lotSize,
      quantity: c.quantity,
      requiredCash: Number(c.requiredCash.toFixed(2)),
      capitalUtilizationPct,
      expectedNetProfit: Number(c.expectedNetProfit.toFixed(2)),
      expectedNetRoiPct,
      radarScore,
      learnedEdgeMultiplier,
      deltaEfficiency,
      reasonEn: `Net ROI ${expectedNetRoiPct}% • Cap use ${capitalUtilizationPct}% • Premium ${premBandLabel} (Δ ${absDelta.toFixed(2)}) • Edge ${learnedEdgeMultiplier}x`,
      reasonMl: `ലാഭ നിരക്ക് ${expectedNetRoiPct}% • ക്യാപിറ്റൽ ഉപയോഗം ${capitalUtilizationPct}% • പ്രീമിയം ${premBandLabel} (Δ ${absDelta.toFixed(2)}) • ലേണിംഗ് ${learnedEdgeMultiplier}x`,
    });
  }

  scored.sort((a, b) => b.radarScore - a.radarScore);
  scored.forEach((p, idx) => {
    p.rank = idx + 1;
    p.isBestPick = idx === 0;
  });

  return {
    availableCapital: Number(availableCapital.toFixed(2)),
    optimalPremiumRange: optRange.label,
    minRecommendedPremium: optRange.min,
    maxRecommendedPremium: optRange.max,
    bestPick: scored[0] || null,
    rankedOpportunities: scored.slice(0, 6),
    historicalBestIndex: profile?.bestIndex || 'NIFTY 50',
    historicalBestPremiumBand: formatPremiumBandLabel(profile?.bestPremiumBand || 'SWEET_60_160'),
    updatedAt: new Date().toISOString(),
  };
}
