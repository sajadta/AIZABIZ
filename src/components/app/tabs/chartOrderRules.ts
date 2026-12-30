import type { ChartTradeContext, OptionChainData, TradingSignal } from '../../../types';
import { getStandardIndexLotSize } from '../../../utils/quotes';
import type { OrderModalData } from '../types';

export function isOptionContractSymbol(symbol: string): boolean {
  const s = String(symbol || '').trim().toUpperCase();
  if (!s) return false;
  return (
    /(?:\b|\d)(CE|PE|CALL|PUT)\b/.test(s) ||
    /\d+\s*(CE|PE)$/.test(s)
  );
}

export function isCorruptedDoubleOptionSymbol(symbol: string): boolean {
  const matches = String(symbol || '')
    .toUpperCase()
    .match(/(?:\b|\d)(CE|PE)(?:\b|$)/g);
  return Boolean(matches && matches.length > 1);
}

export function normalizeChartIndexBucket(symbolOrKey?: string): string {
  const s = String(symbolOrKey || '').toUpperCase();
  if (!s) return '';
  if (s.includes('BANKEX')) return 'BANKEX';
  if (s.includes('SENSEX')) return 'SENSEX';
  if (s.includes('MIDCP') || s.includes('MID SELECT')) return 'MIDCPNIFTY';
  if (s.includes('FINNIFTY') || s.includes('FIN SERVICE')) return 'FINNIFTY';
  if (s.includes('BANKNIFTY') || s.includes('NIFTY BANK') || (s.includes('BANK') && s.includes('NIFTY'))) {
    return 'BANKNIFTY';
  }
  if (s.includes('NIFTY')) return 'NIFTY';
  return s.split(/\s+/)[0] || '';
}

export function matchesUnderlyingForSignal(
  chartSymbol: string,
  signal?: TradingSignal | null,
): boolean {
  if (!signal) return false;
  const sigSym = String(signal.symbol || signal.name || '').trim();
  const chartSym = String(chartSymbol || '').trim();
  if (!sigSym || !chartSym) return false;

  const chartBucket = normalizeChartIndexBucket(chartSym);
  const sigBucket = normalizeChartIndexBucket(sigSym || signal.underlyingInstrumentKey);
  if (chartBucket && sigBucket) {
    return chartBucket === sigBucket;
  }
  return chartSym.toUpperCase() === sigSym.toUpperCase();
}

export interface BuildChartOrderParams {
  type: 'BUY' | 'SELL';
  sym: string;
  prc: number;
  selectedSymbol: string;
  selectedInstrumentKey?: string;
  chartTradeContext?: ChartTradeContext | null;
  activeSignal?: TradingSignal | null;
  optionChainData: OptionChainData | null;
}

export function buildChartOrderModalData({
  type,
  sym,
  prc,
  selectedSymbol,
  selectedInstrumentKey,
  chartTradeContext,
  activeSignal,
  optionChainData,
}: BuildChartOrderParams): { data: OrderModalData; error?: string } {
  const targetSym = String(sym || selectedSymbol || '').trim();
  const safePrice = Number(prc || 0);

  // 1. If the user is already viewing an Option contract chart (e.g. "NIFTY 50 25400 CE" or "SENSEX 82500 PE"),
  // trade THAT exact contract directly — NEVER treat it as a Spot Index or append another strike!
  if (isOptionContractSymbol(targetSym)) {
    const cleanSymbol = targetSym.replace(/^NIFTY\s+50\s+/i, 'NIFTY ');
    const stdLot = getStandardIndexLotSize(cleanSymbol);
    const strikeMatch = cleanSymbol.match(/(\d+(?:\.\d+)?)\s*(CE|PE|CALL|PUT)\b/i);
    const parsedStrike = strikeMatch ? Number(strikeMatch[1]) : 0;
    const isCall = strikeMatch ? /^(CE|CALL)$/i.test(strikeMatch[2]) : true;

    let resolvedKey =
      chartTradeContext?.symbol &&
      chartTradeContext.symbol.replace(/^NIFTY\s+50\s+/i, 'NIFTY ') === cleanSymbol
        ? chartTradeContext.instrumentKey
        : undefined;
    if (
      !resolvedKey &&
      selectedInstrumentKey &&
      (selectedInstrumentKey.startsWith('NSE_FO|') || selectedInstrumentKey.startsWith('BSE_FO|'))
    ) {
      resolvedKey = selectedInstrumentKey;
    }

    let resolvedLot = stdLot;
    let chainOptLtp = 0;
    if (parsedStrike > 0 && optionChainData?.strikes?.length) {
      const chainBucket = normalizeChartIndexBucket(optionChainData.underlyingSymbol);
      const symBucket = normalizeChartIndexBucket(cleanSymbol);
      if (!chainBucket || !symBucket || chainBucket === symBucket) {
        const matchedRow = optionChainData.strikes.find((r) => r.strikePrice === parsedStrike);
        if (matchedRow) {
          resolvedKey =
            resolvedKey || (isCall ? matchedRow.callInstrumentKey : matchedRow.putInstrumentKey);
          resolvedLot = matchedRow.lotSize || optionChainData.lotSize || resolvedLot;
          chainOptLtp = Number((isCall ? matchedRow.callLTP : matchedRow.putLTP) || 0);
        }
      }
    }

    const effectivePrice = safePrice > 0 ? safePrice : chainOptLtp;
    if (!Number.isFinite(effectivePrice) || effectivePrice <= 0) {
      return {
        data: {
          symbol: cleanSymbol,
          price: 0,
          type,
          instrumentKey: resolvedKey,
          quantity: resolvedLot,
          lotSize: resolvedLot,
        },
        error: `Live price unavailable for ${cleanSymbol}. Please retry once quote loads.`,
      };
    }

    return {
      data: {
        symbol: cleanSymbol,
        price: Number(effectivePrice.toFixed(2)),
        type,
        instrumentKey: resolvedKey,
        quantity: resolvedLot,
        lotSize: resolvedLot,
      },
    };
  }

  // 2. Spot Index chart -> map to ATM option contract for that matching underlying index only.
  const upperSym = targetSym.toUpperCase();
  const isSpotIndex =
    upperSym.includes('INDEX') ||
    upperSym.includes('NIFTY') ||
    upperSym.includes('SENSEX') ||
    upperSym.includes('BANKEX');

  if (
    isSpotIndex &&
    activeSignal?.recommendedOptionStrike?.optionSymbol &&
    matchesUnderlyingForSignal(targetSym, activeSignal)
  ) {
    const opt = activeSignal.recommendedOptionStrike;
    const recSym = opt.optionSymbol || targetSym;
    const stdLot = getStandardIndexLotSize(recSym || targetSym);
    const recLtp = Number(opt.ltp || 0);
    if (recLtp > 0) {
      return {
        data: {
          symbol: recSym,
          price: Number(recLtp.toFixed(2)),
          type: 'BUY',
          instrumentKey: opt.instrumentKey || activeSignal.instrumentKey,
          quantity: opt.lotSize || stdLot,
          lotSize: opt.lotSize || stdLot,
        },
      };
    }
  }

  const chainMatchesIndex = Boolean(
    optionChainData?.strikes?.length &&
      (!optionChainData.underlyingSymbol ||
        normalizeChartIndexBucket(optionChainData.underlyingSymbol) ===
          normalizeChartIndexBucket(targetSym)),
  );

  if (isSpotIndex && chainMatchesIndex && optionChainData?.strikes?.length) {
    const spotAnchor =
      Number(optionChainData.underlyingLTP || 0) > 0
        ? Number(optionChainData.underlyingLTP)
        : safePrice;
    const sorted = [...optionChainData.strikes].sort(
      (a, b) => Math.abs(a.strikePrice - spotAnchor) - Math.abs(b.strikePrice - spotAnchor),
    );
    const atm = sorted[0];
    const isCall = type === 'BUY';
    const baseUnderlying = (optionChainData.underlyingSymbol || targetSym)
      .replace(/\bNIFTY\s+50\b/i, 'NIFTY')
      .trim();
    const optSymbol = `${baseUnderlying} ${atm.strikePrice} ${isCall ? 'CE' : 'PE'}`;
    const optLtp = Number((isCall ? atm.callLTP : atm.putLTP) || 0);
    const optKey = isCall ? atm.callInstrumentKey : atm.putInstrumentKey;
    const lotSz = atm.lotSize || optionChainData.lotSize || getStandardIndexLotSize(baseUnderlying);

    if (optLtp > 0) {
      return {
        data: {
          symbol: optSymbol,
          price: Number(optLtp.toFixed(2)),
          type: 'BUY',
          instrumentKey: optKey,
          quantity: lotSz,
          lotSize: lotSz,
        },
      };
    }
    return {
      data: {
        symbol: optSymbol,
        price: 0,
        type: 'BUY',
        instrumentKey: optKey,
        quantity: lotSz,
        lotSize: lotSz,
      },
      error: `Live LTP unavailable for ${optSymbol}. Open the Option Chain tab to pick an active strike.`,
    };
  }

  if (isSpotIndex) {
    return {
      data: {
        symbol: targetSym,
        price: safePrice,
        type,
        instrumentKey: selectedInstrumentKey,
      },
      error: `Live Option Chain unavailable for ${targetSym}. Select a CE/PE strike from the Option Chain tab.`,
    };
  }

  // 3. Plain equity stock
  return {
    data: {
      symbol: targetSym,
      price: safePrice,
      type,
      instrumentKey: selectedInstrumentKey,
    },
  };
}
