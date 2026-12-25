// Scores an option strike on capital fit, delta sweet spot, ROI potential and
// liquidity, and reports when the strike must be skipped for lack of capital.

export interface CapitalTierConfig {
  tier: string;
  minLtp: number;
  minDelta: number;
  maxBrokerageDragPct: number;
  getMinReqNetProfit: (estimatedBrokerage: number, configuredMinProfit: number) => number;
}

export interface StrikeScoringInput {
  mode: string;
  tierCfg: CapitalTierConfig;
  effectiveCapital: number;
  entryRequiredCashForStrike: number;
  totalRequiredWithBrokerage: number;
  fitsCapital: boolean;
  ltp: number;
  absDelta: number;
  strikeBrokerageDragPct: number;
  roiPotentialPct: number;
  estimatedBrokerage: number;
  expectedNetProfit: number;
  configuredMinProfit: number;
  bidAskSpreadPct: number;
  iv: number;
  volume: number;
  oi: number;
  gamma?: number;
  theta?: number;
  oiChange?: number;
  bidAskRatio?: number;
  closePrice: number;
  distRatio: number;
  isSmallCapitalAccount: boolean;
  strike: any;
  cheapestSkippedStrikeForCap: any;
}

export interface StrikeScoringResult {
  score: number;
  skip: boolean;
  cheapestSkippedStrikeForCap: any;
}

export const scoreStrikeCandidate = (input: StrikeScoringInput): StrikeScoringResult => {
  const {
    mode,
    tierCfg,
    effectiveCapital,
    entryRequiredCashForStrike,
    totalRequiredWithBrokerage,
    fitsCapital,
    ltp,
    absDelta,
    strikeBrokerageDragPct,
    roiPotentialPct,
    estimatedBrokerage,
    expectedNetProfit,
    configuredMinProfit,
    bidAskSpreadPct,
    iv,
    volume,
    oi,
    gamma = 0,
    theta = 0,
    oiChange = 0,
    bidAskRatio = 1,
    closePrice,
    distRatio,
    isSmallCapitalAccount,
    strike,
  } = input;

  let score = 0;
  let skip = false;
  let cheapestSkippedStrikeForCap = input.cheapestSkippedStrikeForCap;

  if (fitsCapital) {
    score += 350;
    if (absDelta >= 0.46 && absDelta <= 0.65) {
      score += 220;
    } else if (absDelta >= 0.42) {
      score += 130;
    } else if (tierCfg.tier !== 'STANDARD' && absDelta >= tierCfg.minDelta) {
      score += Math.round(absDelta * 400);
    } else {
      score -= 250;
    }
    if (
      tierCfg.tier === 'STANDARD' &&
      totalRequiredWithBrokerage >= 2500 &&
      totalRequiredWithBrokerage <= 8500
    ) {
      score += 150;
    } else if (tierCfg.tier !== 'STANDARD') {
      score += 120;
    }
  } else if (mode === 'UPSTOX_LIVE' && effectiveCapital <= 0) {
    if (
      totalRequiredWithBrokerage >= 1800 &&
      totalRequiredWithBrokerage <= 8500 &&
      absDelta >= 0.42
    ) {
      score += 120;
    }
  } else {
    if (
      effectiveCapital > 0 &&
      entryRequiredCashForStrike > effectiveCapital &&
      ltp >= tierCfg.minLtp &&
      absDelta >= tierCfg.minDelta &&
      strikeBrokerageDragPct <= tierCfg.maxBrokerageDragPct &&
      (!cheapestSkippedStrikeForCap ||
        totalRequiredWithBrokerage < cheapestSkippedStrikeForCap.totalRequiredWithBrokerage)
    ) {
      cheapestSkippedStrikeForCap = {
        strikePrice: strike.strikePrice,
        optType: strike.optType,
        ltp,
        lotSize: strike.lotSize,
        delta: strike.delta,
        gamma: strike.gamma,
        theta: strike.theta,
        oneLotCost: strike.oneLotCost,
        estimatedBrokerage,
        totalRequiredWithBrokerage,
        expectedNetProfit,
        roiPotentialPct,
      };
    }
    const skipNeeded =
      mode === 'UPSTOX_LIVE' ? entryRequiredCashForStrike : totalRequiredWithBrokerage;
    if (effectiveCapital > 0 && skipNeeded > effectiveCapital) {
      skip = true;
    }
    score -= 500;
  }

  if (skip) return { score, skip, cheapestSkippedStrikeForCap };

  if (roiPotentialPct >= 25) {
    score += 170;
  } else if (roiPotentialPct >= 18) {
    score += 110;
  } else if (roiPotentialPct >= 12) {
    score += 60;
  } else if (roiPotentialPct < 7) {
    score -= 100;
  }

  const tierMinProfitForScore = tierCfg.getMinReqNetProfit(estimatedBrokerage, configuredMinProfit);
  if (expectedNetProfit >= 1200) {
    score += 110;
  } else if (expectedNetProfit >= 700) {
    score += 75;
  } else if (expectedNetProfit >= tierMinProfitForScore) {
    score += 45;
  } else {
    score -= 150;
  }

  // Block deep-OTM contracts where flat brokerage eats the premium.
  if (
    ltp < tierCfg.minLtp ||
    absDelta < tierCfg.minDelta ||
    strikeBrokerageDragPct > tierCfg.maxBrokerageDragPct
  ) {
    return { score, skip: true, cheapestSkippedStrikeForCap };
  }

  // Brokerage-drag awareness: reward liquid ATM contracts (<2% round-trip drag)
  // and penalize high-friction cheap strikes where flat ₹60+ fees erode edge.
  if (strikeBrokerageDragPct <= 0.012) {
    score += 55;
  } else if (strikeBrokerageDragPct <= 0.02) {
    score += 25;
  } else if (strikeBrokerageDragPct > 0.03) {
    score -= 80;
  }

  // Healthy mid-premium sweet spot (₹55–₹220 with <=2.5% drag); stop rewarding high-drag cheap options
  const isHealthyHighPremium =
    strikeBrokerageDragPct <= 0.015 && absDelta >= 0.45 && absDelta <= 0.65;
  if (ltp >= 55 && ltp <= 220 && totalRequiredWithBrokerage <= 6500 && strikeBrokerageDragPct <= 0.025) {
    score += 95;
  } else if (ltp >= 28 && ltp < 55 && strikeBrokerageDragPct > 0.025) {
    score -= 90;
  } else if (ltp > 340) {
    score -= isHealthyHighPremium ? 35 : 160;
  } else if (ltp > 260) {
    score -= isHealthyHighPremium ? 15 : 80;
  }

  // Stop-loss breathing-room awareness on small accounts (<= ₹25k, capped at ₹390 risk/trade):
  // Expensive lots (>₹7,100, e.g. SENSEX ₹355–₹550) squeeze ₹390 down to 3.5%–5.4% — causing
  // normal 1-minute noise to stop trades out in ~24 seconds. Prefer ₹3.6k–₹5.7k sweet spot.
  if (effectiveCapital > 0 && effectiveCapital <= 25000 && totalRequiredWithBrokerage > 0) {
    const slRoomPct = 390 / totalRequiredWithBrokerage;
    if (slRoomPct < 0.055) {
      score -= 120;
    } else if (slRoomPct >= 0.068 && strikeBrokerageDragPct <= 0.022) {
      score += 70;
    }
  }

  // Capital-concentration penalty: preserve multi-slot diversification above ₹15k,
  // while permitting a single healthy (<2% drag) ATM lot on ₹6.5k–₹15k accounts.
  if (
    effectiveCapital > 0 &&
    effectiveCapital <= 25000 &&
    totalRequiredWithBrokerage > effectiveCapital * 0.8
  ) {
    if (effectiveCapital > 15000) {
      score -= 250;
    } else if (strikeBrokerageDragPct > 0.02) {
      score -= 200;
    } else {
      score -= 60;
    }
  }

  if (absDelta >= 0.46 && absDelta <= 0.65) {
    score += 150;
  } else if (absDelta >= 0.42) {
    score += 60;
  }

  // Gamma acceleration & daily Theta decay %
  if (Math.abs(gamma) >= 0.0012 && absDelta >= 0.44) score += 35;
  const dailyThetaPct = ltp > 0 ? (Math.abs(theta) / ltp) * 100 : 0;
  if (dailyThetaPct > 0 && dailyThetaPct <= 8) score += 25;
  else if (dailyThetaPct > 20) score -= 45;

  // Live Bid/Ask book pressure & OI Change momentum
  if (bidAskRatio >= 1.12) score += 30;
  else if (bidAskRatio > 0 && bidAskRatio < 0.72) score -= 45;
  if (oiChange < -2500) score += 25;

  if (bidAskSpreadPct <= 0.8) score += 40;
  else if (bidAskSpreadPct <= 1.5) score += 20;
  if (iv > 8 && iv <= 32) score += 20;
  else if (iv > 42) score -= 30;

  if (volume > 15000 || oi > 60000) score += 25;
  if (closePrice > 0 && ltp > closePrice) score += 30;

  // Keep the pick close to spot so genuine ATM / 1-step ITM strikes win.
  score -= distRatio * (isSmallCapitalAccount ? 150 : 1600);

  return { score, skip: false, cheapestSkippedStrikeForCap };
};
