// Per-index candidate scanning: candle loading, signal generation, strike
// selection and candidate accumulation for the multi-index alpha comparison.
import { botConfig, botLogs, botSignals, globalLiveQuotes } from '../../../state';
import {
  analyzeTradingSignals,
  enrichCandlesWithIndicators,
  calculateTradeCharges,
  calculateAffordableLotsWithBrokerage,
} from '../../../../src/utils/indicators';
import { resilientFetchJson } from '../../../lib/http';
import {
  getIndexStrikeStep,
  isPositionForIndex,
  lotSizeCache,
} from '../../../lib/instruments';
import { loadIntradayCandles } from './intradayCandles';
import { isStrikeChurnBlocked } from './strikeAntiChurn';
import { getFiveYearRegime } from './fiveYearRegime';
import { computeInstitutionalFlow } from './institutionalFlow';
import { computeAlphaScore } from './alphaScore';
import { applyLiveTick, mapUpstoxCandles } from './candles';
import { selectOptionStrike } from './selectOptionStrike';
import { applyCrossIndexVeto } from './crossIndexVeto';
import { buildIndexScanRow } from './indexScanRow';
import { sizeOptionEntry } from './entrySizing';
import type { ScanIndex } from './scanIndices';
import type { SizedOptionCandidate } from './tradeTypes';
import { getTodayIstDateString, formatIstTimeString } from '../../../lib/history/timeUtils';
import {
  buildCapitalShortfallLogMessage,
  shouldEmitThrottledLog,
} from './scanVisibility';
import { passesHigherTimeframeFilter } from '../../../../src/utils/indicators/signals/mtfTrend';
import type { MacroIntelSnapshot } from '../../market/macroIntelUtils';
import {
  computeAizaQuantPulse,
  evaluateAizaEntryGate,
  normalizeIndexBucket,
  type AizaQuantPulseResult,
  type SelfLearningProfile,
} from '../../quant/aizaQuantPulse';

const lastCapitalShortfallLogBySymbol: Record<string, number> = {};
const lastAizaEntryGuardLogBySymbol: Record<string, number> = {};

export interface ScanIndexCandidatesParams {
  token: string;
  scanIndices: ScanIndex[];
  activePositions: any[];
  activeSessionTrades: any[];
  liveQuotesMap: any;
  effectiveCapital: number;
  remainingConcurrentSlots?: number;
  allowShortfallLog?: boolean;
  isDailyTradeLimitReached: boolean;
  isInPostExitCooldown: boolean;
  isTradingDay: boolean;
  isTradingHours: boolean;
  macroIntel?: MacroIntelSnapshot | null;
  selfLearningProfile?: SelfLearningProfile | null;
  aizaPulses?: AizaQuantPulseResult[];
  marketAlphaCandidates: SizedOptionCandidate[];
  currentTickMultiIndexComparison: any[];
}

export async function scanIndexCandidates(params: ScanIndexCandidatesParams): Promise<void> {
  const {
    token,
    scanIndices,
    activePositions,
    activeSessionTrades,
    liveQuotesMap,
    effectiveCapital,
    remainingConcurrentSlots = 1,
    allowShortfallLog = true,
    isDailyTradeLimitReached,
    isInPostExitCooldown,
    isTradingDay,
    isTradingHours,
    macroIntel = null,
    selfLearningProfile = null,
    aizaPulses,
    marketAlphaCandidates,
    currentTickMultiIndexComparison,
  } = params;

  for (const idx of scanIndices) {
    const today = new Date();
    const toDate = getTodayIstDateString(today.getTime());

    try {
      let verifiedRealOptionStrike = false;
      let topOptionCandidateForIndex: any = null;
      let bestCandidate: any = null;
      let cheapestSkippedStrikeForCap: any = null;
      const cData = await loadIntradayCandles(idx, token);

      if (cData?.status === 'success' && Array.isArray(cData.data?.candles)) {
        const rawCandles = mapUpstoxCandles(cData.data.candles);

        if (rawCandles.length === 0) continue;

        // Get live quote for this specific index FIRST and merge into rawCandles BEFORE enrichCandlesWithIndicators
        // so that EMA9, EMA21, SuperTrend, RSI, and MACD are calculated on the real-time tick price!
        let liveLtp =
          globalLiveQuotes[idx.key]?.last_price || rawCandles[rawCandles.length - 1].close;
        if (token && !globalLiveQuotes[idx.key]?.last_price) {
          try {
            const qData: any = await resilientFetchJson(
              `https://api.upstox.com/v2/market-quote/ltp?instrument_key=${encodeURIComponent(idx.key)}`,
              {
                headers: {
                  Authorization: `Bearer ${token}`,
                  Accept: 'application/json',
                  'Api-Version': '2.0',
                },
              },
              0,
              3500,
            );
            const item: any = qData?.data?.[idx.key] || Object.values(qData?.data || {})[0];
            if (item?.last_price) {
              liveLtp = item.last_price;
              globalLiveQuotes[idx.key] = { ...(globalLiveQuotes[idx.key] || {}), ...item };
            }
          } catch {
            // Ignored
          }
        }
        applyLiveTick(rawCandles, liveLtp);

        const {
          corporateHeavyweightScore,
          corporateHeavyweightSummary,
          globalMacroAlignment,
          bankQuote: bankQ,
        } = computeInstitutionalFlow(idx.symbol, liveQuotesMap, globalLiveQuotes);

        const enriched = enrichCandlesWithIndicators(rawCandles);

        const fiveYearMetrics = await getFiveYearRegime(idx, { token, today, toDate, liveLtp });

        const liveIndiaVix = Number(
          liveQuotesMap['NSE_INDEX|India VIX']?.last_price ||
            globalLiveQuotes['NSE_INDEX|India VIX']?.last_price ||
            13.8,
        );

        const idxStrikeStep = getIndexStrikeStep(idx.symbol);
        const cachedLotSz =
          lotSizeCache[idx.key]?.lotSize || lotSizeCache[idx.symbol.toUpperCase()]?.lotSize;
        let signal = analyzeTradingSignals(
          idx.symbol,
          idx.symbol,
          idx.key,
          enriched,
          liveLtp,
          botConfig.selectedStrategy as any,
          undefined,
          {
            strikePrice: Math.round(liveLtp / idxStrikeStep) * idxStrikeStep,
            optionType: corporateHeavyweightScore < 0 ? 'PE' : 'CE',
            ltp: 0,
            expiry: 'Current Weekly',
            lotSize:
              cachedLotSz ||
              (idx.symbol.includes('BANK')
                ? 30
                : idx.symbol.includes('SENSEX')
                  ? 20
                  : idx.symbol.includes('FIN')
                    ? 60
                    : idx.symbol.includes('MID')
                      ? 120
                      : 65),
            corporateHeavyweightScore,
            corporateHeavyweightSummary,
            globalMacroAlignment,
            fiveYearRegimeTrend: fiveYearMetrics?.fiveYearRegimeTrend,
            fiveYearRegimeSummary: fiveYearMetrics?.fiveYearRegimeSummary,
            fiveYearRegimeSummaryMl: fiveYearMetrics?.fiveYearRegimeSummaryMl,
            multiYearSupport: fiveYearMetrics?.multiYearSupport,
            multiYearResistance: fiveYearMetrics?.multiYearResistance,
            historicalPatternWinRate: fiveYearMetrics?.historicalPatternWinRate,
            ema200Daily: fiveYearMetrics?.ema200Daily,
            ema50Daily: fiveYearMetrics?.ema50Daily,
            indiaVix: liveIndiaVix,
          },
        );

        applyCrossIndexVeto({
          symbol: idx.symbol,
          signal,
          bankQuote: bankQ,
          corporateHeavyweightScore,
        });

        verifiedRealOptionStrike = false;
        topOptionCandidateForIndex = null;
        bestCandidate = null;

        if (signal && (signal.signalType === 'BUY' || signal.signalType === 'SELL')) {
          const selection = await selectOptionStrike({
            token,
            idx,
            liveLtp,
            effectiveCapital,
            enriched,
            fiveYearMetrics,
            corporateHeavyweightScore,
            corporateHeavyweightSummary,
            globalMacroAlignment,
            liveIndiaVix,
            activeSessionTrades,
            signal,
          });
          signal = selection.signal;
          bestCandidate = selection.bestCandidate;
          topOptionCandidateForIndex = selection.topOptionCandidateForIndex;
          cheapestSkippedStrikeForCap = selection.cheapestSkippedStrikeForCap;
          verifiedRealOptionStrike = selection.verifiedRealOptionStrike;
        } else if (signal) {
          // Also update/show live HOLD analysis in botSignals so the UI always displays real-time index status while waiting for a breakout
          const existingIdx = botSignals.findIndex(
            (s) => s.underlyingInstrumentKey === idx.key || s.symbol === idx.symbol,
          );
          if (existingIdx === -1) {
            botSignals.push(signal);
            if (botSignals.length > 20) botSignals.length = 20;
          } else {
            botSignals[existingIdx] = signal;
          }
        }

        const displayCandidate = topOptionCandidateForIndex || cheapestSkippedStrikeForCap;
        const isCapitalShortfallBlocked = Boolean(
          !verifiedRealOptionStrike &&
          !topOptionCandidateForIndex &&
          cheapestSkippedStrikeForCap &&
          effectiveCapital > 0 &&
          cheapestSkippedStrikeForCap.totalRequiredWithBrokerage > effectiveCapital,
        );
        if (
          allowShortfallLog &&
          isCapitalShortfallBlocked &&
          shouldEmitThrottledLog(
            lastCapitalShortfallLogBySymbol,
            idx.symbol,
            Date.now(),
            300_000,
          )
        ) {
          botLogs.unshift({
            id: `${Date.now()}-${idx.symbol}`,
            time: formatIstTimeString(),
            message: buildCapitalShortfallLogMessage({
              mode: botConfig.mode,
              symbol: idx.symbol,
              strikePrice: cheapestSkippedStrikeForCap.strikePrice,
              optType: cheapestSkippedStrikeForCap.optType,
              ltp: cheapestSkippedStrikeForCap.ltp,
              requiredCash: cheapestSkippedStrikeForCap.totalRequiredWithBrokerage,
              availableCash: effectiveCapital,
            }),
            type: 'WARN',
          });
          if (botLogs.length > 200) botLogs.length = 200;
        }

        const idxScanItem: any = buildIndexScanRow({
          idx,
          liveLtp,
          signal,
          displayCandidate,
          cheapestSkippedStrikeForCap,
          isCapitalShortfallBlocked,
          verifiedRealOptionStrike,
          corporateHeavyweightScore,
          corporateHeavyweightSummary,
          effectiveCapital,
        });
        if (macroIntel) {
          idxScanItem.macroBias = macroIntel.bias;
          idxScanItem.macroScore = macroIntel.score;
          idxScanItem.eventRiskLevel = macroIntel.eventRiskLevel;
        }

        // Compute AIZA-QUANT PULSE 5-pillar orthogonal AI score
        const lastC = enriched[enriched.length - 1];
        const prevC = enriched[Math.max(0, enriched.length - 2)];
        const prev5C = enriched[Math.max(0, enriched.length - 6)];
        const cRange = Math.max(0.01, (lastC?.high || 0) - (lastC?.low || 0));
        const upperWickRatio = lastC
          ? (lastC.high - Math.max(lastC.open, lastC.close)) / cRange
          : 0;
        const lowerWickRatio = lastC
          ? (Math.min(lastC.open, lastC.close) - lastC.low) / cRange
          : 0;
        const sigSymUpper = String(signal?.symbol || '').toUpperCase();
        const sigSide: 'CE' | 'PE' | 'NEUTRAL' = /(?:\b|\d)PE(?:\b|$)/.test(sigSymUpper)
          ? 'PE'
          : /(?:\b|\d)CE(?:\b|$)/.test(sigSymUpper)
            ? 'CE'
            : signal?.signalType === 'SELL'
              ? 'PE'
              : signal?.signalType === 'BUY'
                ? 'CE'
                : 'NEUTRAL';
        const quantMeta = signal?.institutionalQuantAnalysis as any;
        const oiText = String(quantMeta?.oiBuildup || quantMeta?.oiBuildupDesc || '').toUpperCase();
        const oiBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL' = oiText.includes('BULL') || oiText.includes('COVER')
          ? 'BULLISH'
          : oiText.includes('BEAR') || oiText.includes('SHORT')
            ? 'BEARISH'
            : 'NEUTRAL';

        const aizaPulse = computeAizaQuantPulse({
          symbol: idx.symbol,
          optionSide: sigSide,
          optionPremium: Number(bestCandidate?.ltp || signal?.price || 0),
          supertrendSignal: signal?.indicators?.supertrend?.signal,
          ema9: Number(lastC?.ema9 || 0),
          ema21: Number(lastC?.ema21 || 0),
          ema50: Number(lastC?.ema50 || 0),
          price: liveLtp,
          tf5m: signal?.mtfConfirmation?.timeframe5m,
          tf15m: signal?.mtfConfirmation?.timeframe15m,
          tf30m: signal?.mtfConfirmation?.timeframe30m,
          rsi: Number(lastC?.rsi || 50),
          macdHist: Number(lastC?.macdHist || 0),
          prevMacdHist: Number(prevC?.macdHist || 0),
          atr: Number(lastC?.high && prevC ? Math.abs(lastC.high - lastC.low) : liveLtp * 0.002),
          adx: Number(lastC?.adx || 18),
          move1m: prevC ? liveLtp - prevC.close : 0,
          move5m: prev5C ? liveLtp - prev5C.close : 0,
          vwapPosition: signal?.indicators?.vwap?.position,
          rvol: Number(quantMeta?.rvol || 1),
          corporateHeavyweightScore,
          oiBias,
          upperWickRatio,
          lowerWickRatio,
          eventRiskLevel: macroIntel?.eventRiskLevel || 'LOW',
          indiaVix: liveIndiaVix,
          macroScore: Number(macroIntel?.score || 0),
          profile: selfLearningProfile,
        });
        idxScanItem.aizaPulse = aizaPulse;
        if (Array.isArray(aizaPulses)) {
          aizaPulses.push(aizaPulse);
        }
        currentTickMultiIndexComparison.push(idxScanItem);

        const isUnderlyingAlreadyOpen = activePositions.some((p: any) =>
          isPositionForIndex(p, idx),
        );

        const minConfiguredConfidence = Math.max(0, Number(botConfig.minConfidence ?? 0));
        const passesConfidenceGate =
          minConfiguredConfidence <= 0 ||
          Number(signal?.confidenceScore || 0) >= minConfiguredConfidence;

        const isEventRiskHighBlocked = macroIntel?.eventRiskLevel === 'HIGH';
        const isAizaTrapBlocked = aizaPulse.blockedByTrap;
        const istNowMins =
          (new Date().getUTCHours() * 60 + new Date().getUTCMinutes() + 330) % 1440;
        const idxBucketKey = normalizeIndexBucket(idx.symbol);
        const indexEdgeMultiplier = selfLearningProfile?.byIndex?.find(
          (x) => x.key === idxBucketKey,
        )?.edgeMultiplier;
        const liveEntryBidAskRatio =
          bestCandidate?.bidAskRatio !== undefined
            ? Number(bestCandidate.bidAskRatio)
            : undefined;
        const liveEntryAbsDelta =
          bestCandidate?.delta !== undefined
            ? Math.abs(Number(bestCandidate.delta))
            : undefined;
        const aizaEntryGate = evaluateAizaEntryGate({
          pulse: aizaPulse,
          optionSide: sigSide,
          optionPremium: Number(bestCandidate?.ltp || signal?.price || 0),
          effectiveCapital,
          sampleSize: selfLearningProfile?.sampleSize ?? 0,
          istMinutes: istNowMins,
          bidAskRatio: liveEntryBidAskRatio,
          absDelta: liveEntryAbsDelta,
          indexEdgeMultiplier,
          todayClosedTradeCount: activeSessionTrades.length,
        });
        if (
          !aizaEntryGate.allowed &&
          verifiedRealOptionStrike &&
          (signal?.signalType === 'BUY' || signal?.signalType === 'SELL') &&
          isTradingDay &&
          isTradingHours &&
          shouldEmitThrottledLog(lastAizaEntryGuardLogBySymbol, idx.symbol, Date.now(), 180_000)
        ) {
          botLogs.unshift({
            id: `${Date.now()}-${idx.symbol}-aiza-guard`,
            time: formatIstTimeString(),
            message: `[AIZA ENTRY GUARD] Skipped ${signal.symbol}: ${aizaEntryGate.reason}`,
            type: 'WARN',
          });
          if (botLogs.length > 200) botLogs.length = 200;
        }

        if (
          !isUnderlyingAlreadyOpen &&
          !botConfig.dailyLossLocked &&
          !isDailyTradeLimitReached &&
          !isInPostExitCooldown &&
          !isEventRiskHighBlocked &&
          !isAizaTrapBlocked &&
          aizaEntryGate.allowed &&
          isTradingDay &&
          isTradingHours &&
          verifiedRealOptionStrike &&
          signal &&
          signal.instrumentKey &&
          !String(signal.instrumentKey).includes('INDEX') &&
          (signal.signalType === 'BUY' || signal.signalType === 'SELL') &&
          passesHigherTimeframeFilter({
            signalType: signal.signalType,
            timeframe5m: signal.mtfConfirmation?.timeframe5m,
            timeframe15m: signal.mtfConfirmation?.timeframe15m,
            timeframe30m: signal.mtfConfirmation?.timeframe30m,
          }) &&
          passesConfidenceGate
        ) {
          const optionSymbol = signal.symbol;
          const optionPrice = Number(signal.price || 0);
          const optInstrumentKey =
            signal.instrumentKey || signal.underlyingInstrumentKey || 'NSE_FO|' + optionSymbol;
          const candidate = await sizeOptionEntry({
            token,
            idx,
            signal,
            bestCandidate,
            optionSymbol,
            optionPrice,
            optInstrumentKey,
            effectiveCapital,
            remainingConcurrentSlots,
            activeSessionTrades,
          });
          if (!candidate) continue;

          // Rank aligned macro/news setups higher and dampen counter-macro or elevated-event setups
          if (macroIntel) {
            const symUpper = String(optionSymbol || '').toUpperCase();
            const isPe = /(?:\b|\d)PE(?:\b|$)/.test(symUpper);
            const isCe = /(?:\b|\d)CE(?:\b|$)/.test(symUpper);
            let macroMult = 1.0;
            if (macroIntel.bias === 'CE_BIAS') {
              macroMult = isCe ? 1.12 : isPe ? 0.88 : 1.0;
            } else if (macroIntel.bias === 'PE_BIAS') {
              macroMult = isPe ? 1.12 : isCe ? 0.88 : 1.0;
            }
            if (macroIntel.eventRiskLevel === 'ELEVATED') {
              macroMult *= 0.82;
            }
            candidate.alphaOpportunityScore = Number(
              (Number(candidate.alphaOpportunityScore || 0) * macroMult).toFixed(2),
            );
          }

          // Apply AIZA-QUANT PULSE self-learned multiplier & capital-optimal premium-band multiplier
          candidate.alphaOpportunityScore = Number(
            (
              Number(candidate.alphaOpportunityScore || 0) *
              aizaPulse.alphaMultiplier *
              aizaEntryGate.premiumMultiplier
            ).toFixed(2),
          );
          (candidate as any).underlyingSymbol = idx.symbol;
          (candidate as any).aizaPulseScore = aizaPulse.score;
          (candidate as any).aizaBlockedByTrap = aizaPulse.blockedByTrap;

          marketAlphaCandidates.push(candidate);
          idxScanItem.alphaOpportunityScore = candidate.alphaOpportunityScore;
          idxScanItem.expectedNetProfit = candidate.expectedNetProfit;
        }
      }
    } catch (innerErr: any) {
      const errStr = String(
        innerErr?.message || innerErr?.cause?.message || innerErr?.cause?.code || innerErr,
      );
      const isTransient =
        errStr.includes('ECONNRESET') ||
        errStr.includes('fetch failed') ||
        errStr.includes('socket hang up') ||
        errStr.includes('ETIMEDOUT') ||
        errStr.includes('UND_ERR_SOCKET') ||
        errStr.includes('EAI_AGAIN') ||
        innerErr?.name === 'AbortError';
      if (isTransient) {
        console.warn(
          `[Index Polling] Handled transient network reset for ${idx.key}. Using cached market state.`,
        );
      } else {
        console.error('Inner loop err for', idx.key, innerErr);
      }
    }
  }
}
