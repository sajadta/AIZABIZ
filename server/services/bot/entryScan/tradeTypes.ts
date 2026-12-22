// Shared strict domain types across the entry scanner, pre-trade sanity validator,
// execution layer, and position exit monitor.
import type { TradingSignal } from '../../../../src/types';
import type { ScanIndex } from './scanIndices';

export interface QuantOptionCandidateMetrics {
  strikePrice: number;
  optType: 'CE' | 'PE';
  instrumentKey?: string;
  tradingSymbol?: string;
  ltp: number;
  lotSize: number;
  delta?: number;
  gamma?: number;
  theta?: number;
  iv?: number;
  oi?: number;
  oiChange?: number;
  volume?: number;
  bidAskRatio?: number;
  callWallStrike?: number;
  putWallStrike?: number;
  underlyingSpot?: number;
  expiryDate?: string;
  expectedNetProfit?: number;
  totalRequiredWithBrokerage?: number;
  affordableLots?: number;
  roiPotentialPct?: number;
}

export interface SizedOptionCandidate {
  idx: ScanIndex;
  signal: TradingSignal & {
    underlyingInstrumentKey?: string;
  };
  bestCandidate: QuantOptionCandidateMetrics | null;
  optionSymbol: string;
  optionPrice: number;
  optInstrumentKey: string;
  lotSize: number;
  targetQuantity: number;
  affordableLots: number;
  totalTradeCost: number;
  totalTradeBrokerage: number;
  entryRequiredCash: number;
  totalRequiredCashWithBrokerage: number;
  effectiveStopLoss: number;
  effectiveTarget1: number;
  isBullish: boolean;
  isOptionSellingEntry: boolean;
  isEquityTrade?: boolean;
  stockSymbol?: string;
  execTransactionType: 'BUY' | 'SELL';
  execOrderType: 'LIMIT' | 'MARKET';
  limitPriceWithSlippageGuard: number;
  alphaOpportunityScore: number;
  expectedNetProfit: number;
  profitYield: number;
}

export interface TrackedBotPosition {
  id: string;
  openedAtMs?: number;
  openTime?: string;
  symbol: string;
  instrumentKey: string;
  underlyingInstrumentKey?: string;
  productType?: string;
  product?: string;
  quantity: number;
  buyPrice: number;
  currentLTP: number;
  highestLTP?: number;
  highestPnl?: number;
  highestNetPnl?: number;
  lockedStopLossPrice?: number;
  pnl?: number;
  netPnL?: number;
  pnlPercent?: number;
  stopLoss: number;
  target: number;
  target2?: number;
  target3?: number;
  estimatedMaxOptionPrice?: number;
  estimatedMinutesToTarget?: string;
  entryDelta?: number;
  entryGamma?: number;
  entryTheta?: number;
  entryIv?: number;
  entryOi?: number;
  entryOiChange?: number;
  entryVolume?: number;
  entryBidAskRatio?: number;
  entryCallWallStrike?: number;
  entryPutWallStrike?: number;
  expiryDate?: string;
  type: 'BUY' | 'SELL';
  transactionType?: 'BUY' | 'SELL';
  optionStrategyType?: 'OPTION_BUYING' | 'OPTION_SELLING';
  mode: 'PAPER_TRADING' | 'UPSTOX_LIVE';
  openedAt?: string;
  isOption?: boolean;
}
