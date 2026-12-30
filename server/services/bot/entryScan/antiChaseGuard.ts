// Pure Anti-Chase entry guard: blocks buying option contracts that are already
// overextended on 1m/15m price spikes, stretched underlying index impulses,
// extreme RSI exhaustion, or pressing into the option's own prior swing high.
import { findPriorOptionResistanceHigh } from '../positionMonitor/optionTrend';

export interface AntiChaseInput {
  liveOptLtp: number;
  chainSnapshotLtp: number;
  /** Upstox 1-minute option candles, newest-first: [timestamp, open, high, low, close, volume] */
  optRawCandles: any[];
  /** Underlying index enriched candles, oldest-first */
  underlyingCandles: any[];
  underlyingLiveLtp: number;
  isBullish: boolean;
  /** Current underlying index RSI(14), if available */
  underlyingRsi?: number;
  /** Current underlying index ATR(14), if available */
  underlyingAtr?: number;
  /** Relative volume of underlying index, if available */
  rvol?: number;
}

export interface AntiChaseResult {
  blocked: boolean;
  reason?: string;
}

export function evaluateAntiChaseGuard(input: AntiChaseInput): AntiChaseResult {
  const {
    liveOptLtp,
    chainSnapshotLtp,
    optRawCandles,
    underlyingCandles,
    underlyingLiveLtp,
    isBullish,
    underlyingRsi,
    underlyingAtr,
    rvol = 1,
  } = input;

  if (!Number.isFinite(liveOptLtp) || liveOptLtp <= 0) {
    return { blocked: true, reason: 'Invalid live option LTP' };
  }

  const isMicro = liveOptLtp < 15;
  const isCompact = liveOptLtp >= 15 && liveOptLtp < 85;

  // 1. Live jump vs option-chain snapshot (protects even when candle history is missing/sparse).
  const maxSnapshotJumpPct = isMicro ? 14.0 : isCompact ? 5.0 : 3.0;
  if (chainSnapshotLtp > 0) {
    const snapshotJumpPct = ((liveOptLtp - chainSnapshotLtp) / chainSnapshotLtp) * 100;
    if (snapshotJumpPct > maxSnapshotJumpPct) {
      return {
        blocked: true,
        reason: `Option spiked +${snapshotJumpPct.toFixed(1)}% above chain snapshot (max +${maxSnapshotJumpPct}%)`,
      };
    }
  }

  // 2. Underlying index anti-chase (stretched recent 1m/3m move or extreme RSI exhaustion).
  if (Array.isArray(underlyingCandles) && underlyingCandles.length >= 3 && underlyingLiveLtp > 0) {
    const lastIdx = underlyingCandles[underlyingCandles.length - 1];
    const prev3Idx =
      underlyingCandles[Math.max(0, underlyingCandles.length - 4)] || underlyingCandles[0];
    const lastOpen = Number(lastIdx?.open || underlyingLiveLtp);
    const base3mClose = Number(prev3Idx?.close || prev3Idx?.open || underlyingLiveLtp);
    const atr =
      Number.isFinite(Number(underlyingAtr)) && Number(underlyingAtr) > 0
        ? Number(underlyingAtr)
        : Math.max(underlyingLiveLtp * 0.0008, 12);

    const move1mInDir = isBullish ? underlyingLiveLtp - lastOpen : lastOpen - underlyingLiveLtp;
    const move3mInDir = isBullish ? underlyingLiveLtp - base3mClose : base3mClose - underlyingLiveLtp;

    if (move1mInDir >= atr * 1.45) {
      return {
        blocked: true,
        reason: `Underlying 1m candle already stretched (${(move1mInDir / atr).toFixed(2)}x ATR)`,
      };
    }
    if (move3mInDir >= atr * 2.15) {
      return {
        blocked: true,
        reason: `Underlying 3m impulse already extended (${(move3mInDir / atr).toFixed(2)}x ATR)`,
      };
    }

    // Underlying 20-bar extreme stretch check: don't chase the very top (CE) or bottom (PE)
    // of a 20-minute swing after a stretched 5-minute move without a pullback.
    if (underlyingCandles.length >= 12) {
      const lookback20 = underlyingCandles.slice(Math.max(0, underlyingCandles.length - 20));
      let uHigh = underlyingLiveLtp;
      let uLow = underlyingLiveLtp;
      for (const b of lookback20) {
        const bh = Number(b?.high || 0);
        const bl = Number(b?.low || 0);
        if (bh > 0) uHigh = Math.max(uHigh, bh);
        if (bl > 0) uLow = Math.min(uLow, bl);
      }
      const prev5Idx =
        underlyingCandles[Math.max(0, underlyingCandles.length - 6)] || underlyingCandles[0];
      const base5mClose = Number(prev5Idx?.close || prev5Idx?.open || underlyingLiveLtp);
      const move5mInDir = isBullish ? underlyingLiveLtp - base5mClose : base5mClose - underlyingLiveLtp;
      const uRange = Math.max(1, uHigh - uLow);
      const posInDir = isBullish
        ? (underlyingLiveLtp - uLow) / uRange
        : (uHigh - underlyingLiveLtp) / uRange;
      if (posInDir >= 0.9 && move5mInDir >= atr * 2.2 && rvol < 1.6) {
        return {
          blocked: true,
          reason: `Underlying sitting at 20m extreme (${Math.round(posInDir * 100)}%) after ${(move5mInDir / atr).toFixed(1)}x ATR 5m push — waiting for pullback`,
        };
      }
    }
  }

  if (Number.isFinite(Number(underlyingRsi)) && Number(underlyingRsi) > 0) {
    const rsi = Number(underlyingRsi);
    if (isBullish && rsi >= 74) {
      return { blocked: true, reason: `Underlying RSI overbought (${rsi.toFixed(1)} >= 74)` };
    }
    if (!isBullish && rsi <= 26) {
      return { blocked: true, reason: `Underlying RSI oversold (${rsi.toFixed(1)} <= 26)` };
    }
  }

  // 3. Option multi-minute extension & double-top resistance checks (when 1m candles exist).
  if (Array.isArray(optRawCandles) && optRawCandles.length >= 2) {
    const c0 = optRawCandles[0];
    const c0Open = Number(c0?.[1] || liveOptLtp);
    const c0Ts = c0?.[0] ? new Date(c0[0]).getTime() : NaN;
    const isLagging = Number.isFinite(c0Ts) && Date.now() - c0Ts >= 65_000;
    const effectiveOpen = isLagging ? Number(c0?.[4] || liveOptLtp) : c0Open;
    const spike1mPct = effectiveOpen > 0 ? ((liveOptLtp - effectiveOpen) / effectiveOpen) * 100 : 0;
    const max1mSpikePct = isMicro ? 10.5 : isCompact ? 3.2 : 2.2;
    if (spike1mPct > max1mSpikePct) {
      return {
        blocked: true,
        reason: `Option 1m spike +${spike1mPct.toFixed(1)}% exceeds anti-chase cap (+${max1mSpikePct}%)`,
      };
    }

    // 15-minute extension check: avoid buying right after a long vertical climb without pullback.
    const window15 = optRawCandles.slice(0, Math.min(15, optRawCandles.length));
    let low15 = liveOptLtp;
    let high15 = liveOptLtp;
    for (const bar of window15) {
      const bHigh = Number(bar?.[2] || 0);
      const bLow = Number(bar?.[3] || 0);
      if (bHigh > 0) high15 = Math.max(high15, bHigh);
      if (bLow > 0) low15 = Math.min(low15, bLow);
    }
    const gainFrom15mLowPct = low15 > 0 ? ((liveOptLtp - low15) / low15) * 100 : 0;
    const pullbackFrom15mHighPct = high15 > 0 ? ((high15 - liveOptLtp) / high15) * 100 : 0;
    const max15mGainPct = isMicro ? 28.0 : isCompact ? 16.0 : 10.5;
    if (gainFrom15mLowPct >= max15mGainPct && pullbackFrom15mHighPct < 3.0) {
      return {
        blocked: true,
        reason: `Option already up +${gainFrom15mLowPct.toFixed(1)}% from 15m low with only ${pullbackFrom15mHighPct.toFixed(1)}% pullback`,
      };
    }
    // Parabolic 15m surge hard cap: even a 4–6% wobble after a +20%..+50% vertical spike
    // (e.g. Dec 24 NIFTY 25450 PE: ₹136.55 -> ₹207.95 -> ₹196.65) is still a chase!
    const parabolic15mGainPct = isMicro ? 45.0 : isCompact ? 28.0 : 20.0;
    if (gainFrom15mLowPct >= parabolic15mGainPct && pullbackFrom15mHighPct < 15.0) {
      return {
        blocked: true,
        reason: `Option in parabolic 15m surge (+${gainFrom15mLowPct.toFixed(1)}% from 15m low, only ${pullbackFrom15mHighPct.toFixed(1)}% pullback — wait for deep base)`,
      };
    }

    // 30-minute range-top guard: never buy inside the top 12% of a >=12% 30-minute option swing
    // without a meaningful pullback or real volume surge (directly fixes buying at the maximum price).
    if (optRawCandles.length >= 16) {
      const window30 = optRawCandles.slice(0, Math.min(30, optRawCandles.length));
      let low30 = liveOptLtp;
      let high30 = liveOptLtp;
      for (const bar of window30) {
        const bHigh = Number(bar?.[2] || 0);
        const bLow = Number(bar?.[3] || 0);
        if (bHigh > 0) high30 = Math.max(high30, bHigh);
        if (bLow > 0) low30 = Math.min(low30, bLow);
      }
      const range30mPct = low30 > 0 ? ((high30 - low30) / low30) * 100 : 0;
      const rangePos30m = (liveOptLtp - low30) / Math.max(0.5, high30 - low30);
      const pullbackFrom30mHighPct = high30 > 0 ? ((high30 - liveOptLtp) / high30) * 100 : 0;
      if (range30mPct >= 12.0 && rangePos30m >= 0.88 && pullbackFrom30mHighPct < 3.5 && rvol < 1.6) {
        return {
          blocked: true,
          reason: `Option at 30m maximum price zone (${Math.round(rangePos30m * 100)}% of +${range30mPct.toFixed(1)}% swing) — waiting for pullback`,
        };
      }
    }

    // Prior swing-high (double-top) resistance ceiling check:
    // Avoid buying right into a proven 5–90m rejection top unless volume confirms a real breakout.
    if (optRawCandles.length >= 12) {
      const priorHigh = findPriorOptionResistanceHigh(optRawCandles, low15);
      if (
        priorHigh > 0 &&
        liveOptLtp >= priorHigh * 0.985 &&
        liveOptLtp <= priorHigh * 1.015 &&
        gainFrom15mLowPct >= 6.0 &&
        rvol < 1.35
      ) {
        return {
          blocked: true,
          reason: `Option pressing into prior swing high ₹${priorHigh.toFixed(2)} without breakout volume (RVOL ${rvol.toFixed(2)})`,
        };
      }
    }
  }

  return { blocked: false };
}
