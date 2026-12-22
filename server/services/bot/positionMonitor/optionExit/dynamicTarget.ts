// Expands the profit target when price keeps climbing through resistance.

export interface DynamicTargetParams {
  pos: {
    instrumentKey?: string;
    buyPrice: number;
    target?: number;
  };
  latestUnderlyingSig?: {
    instrumentKey?: string;
    price?: number;
    institutionalQuantAnalysis?: {
      estimatedMaxOptionPrice?: number;
    };
  } | null;
  forecastedMaxPrice: number;
  ltp: number;
  isUnderlyingParametersReversing: boolean;
  shouldExpandTarget?: boolean;
  targetExpansionMult?: number;
}

export function resolveDynamicTargetPrice({
  pos,
  latestUnderlyingSig,
  forecastedMaxPrice,
  ltp,
  isUnderlyingParametersReversing,
  shouldExpandTarget = false,
  targetExpansionMult = 1.06,
}: DynamicTargetParams): number {
  const hasBothKeys = Boolean(latestUnderlyingSig?.instrumentKey && pos.instrumentKey);
  const sameContractSignal = Boolean(
    latestUnderlyingSig &&
      (hasBothKeys
        ? latestUnderlyingSig.instrumentKey === pos.instrumentKey
        : Number(latestUnderlyingSig.price || 0) > 0 &&
          Math.abs(Number(latestUnderlyingSig.price) - pos.buyPrice) <= pos.buyPrice * 0.45),
  );
  const liveUnderlyingForecastPrice = sameContractSignal
    ? Number(latestUnderlyingSig?.institutionalQuantAnalysis?.estimatedMaxOptionPrice || 0)
    : 0;
  let dynamicTargetPrice = Math.max(
    forecastedMaxPrice,
    liveUnderlyingForecastPrice,
    Number(pos.target || 0),
  );
  if (
    !isUnderlyingParametersReversing &&
    ((shouldExpandTarget && ltp >= dynamicTargetPrice * 0.85) || ltp >= dynamicTargetPrice * 0.98)
  ) {
    // Resistance-Shattering Target Expansion: step target neatly ahead of live price when Greeks/OI confirm rally strength.
    const mult = Math.max(1.06, Math.min(1.18, Number(targetExpansionMult || 1.06)));
    dynamicTargetPrice = Number(Math.max(dynamicTargetPrice, ltp * mult).toFixed(2));
  }
  pos.target = dynamicTargetPrice;

  return dynamicTargetPrice;
}
