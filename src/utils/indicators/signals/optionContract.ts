import type { RealOptionMetrics } from '../optionTypes';

export interface OptionContractInput {
  symbol: string;
  signalType: string;
  isStrongTechUptrend: boolean;
  isStrongTechDowntrend: boolean;
  totalBullishConfidence: number;
  totalBearishConfidence: number;
  corpScore: number;
  optionMetrics?: RealOptionMetrics;
  currentLtp: number;
  strikeStep: number;
  indexPrefix: string;
  isCorporateMtfBullBlocked?: boolean;
  isCorporateMtfBearBlocked?: boolean;
}

export interface OptionContract {
  isBullish: boolean;
  optType: 'CE' | 'PE';
  chosenStrike: number;
  optSymbol: string;
}

/** Chooses the option side, strike and tradable symbol for a generated signal. */
export function resolveOptionContract({
  symbol,
  signalType,
  isStrongTechUptrend,
  isStrongTechDowntrend,
  totalBullishConfidence,
  totalBearishConfidence,
  corpScore,
  optionMetrics,
  currentLtp,
  strikeStep,
  indexPrefix,
  isCorporateMtfBullBlocked = false,
  isCorporateMtfBearBlocked = false,
}: OptionContractInput): OptionContract {
  const symUpper = symbol.toUpperCase();
  let isBullish =
    signalType === 'BUY' ||
    (signalType === 'HOLD' &&
      (isStrongTechUptrend ||
        (!isStrongTechDowntrend &&
          totalBullishConfidence > totalBearishConfidence &&
          corpScore >= -15)));

  if (signalType === 'HOLD') {
    if (isCorporateMtfBearBlocked && !isCorporateMtfBullBlocked) {
      isBullish = true;
    } else if (isCorporateMtfBullBlocked && !isCorporateMtfBearBlocked) {
      isBullish = false;
    }
  }

  const expectedOptType: 'CE' | 'PE' = isBullish ? 'CE' : 'PE';
  const optType: 'CE' | 'PE' =
    optionMetrics &&
    Number(optionMetrics.ltp) > 0 &&
    optionMetrics.optionType === expectedOptType
      ? optionMetrics.optionType
      : expectedOptType;
  const defaultStrike = Math.round(currentLtp / strikeStep) * strikeStep;
  const matchesDirectionSymbol =
    !optionMetrics?.optionSymbol ||
    optionMetrics.optionSymbol.toUpperCase().endsWith(optType);
  const chosenStrike = matchesDirectionSymbol && optionMetrics?.strikePrice ? optionMetrics.strikePrice : defaultStrike;

  let optSymbol = matchesDirectionSymbol ? optionMetrics?.optionSymbol || '' : '';
  if (
    !optSymbol &&
    (symUpper.includes('NIFTY') ||
      symUpper.includes('SENSEX') ||
      symUpper.includes('BANKEX') ||
      symUpper.includes('MIDCP'))
  ) {
    optSymbol = `${indexPrefix} ${chosenStrike} ${optType}`;
  }

  return { isBullish, optType, chosenStrike, optSymbol };
}
