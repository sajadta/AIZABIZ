// Requires price to hold below the static stop for 3.5s so flash wicks do not trigger exits.
export interface SlBreachParams {
  pos: any;
  trackerObj: any;
  isStaticSlBreachedNow: boolean;
  isUnderlyingParametersReversing: boolean;
  posPnL: number;
  maxAllowedRupeeLoss: number;
  openedMs?: number;
}

export function confirmStaticStopLossBreach({
  pos,
  trackerObj,
  isStaticSlBreachedNow,
  isUnderlyingParametersReversing,
  posPnL,
  maxAllowedRupeeLoss,
  openedMs,
}: SlBreachParams): boolean {
  let isStaticSlConfirmed = false;
  if (isStaticSlBreachedNow) {
    const breachStart = Number(pos._slBreachAtMs || trackerObj?._slBreachAtMs || 0);
    const nowMs = Date.now();
    const resolvedOpenedMs = Number(openedMs ?? pos?.openedAtMs ?? 0);
    const tradeAgeMs = resolvedOpenedMs > 0 ? nowMs - resolvedOpenedMs : 999_999;
    const isFreshEntry = tradeAgeMs < 10_000;
    if (breachStart <= 0) {
      pos._slBreachAtMs = nowMs;
      if (trackerObj) trackerObj._slBreachAtMs = nowMs;
    } else {
      const elapsedBreachMs = nowMs - breachStart;
      if (isFreshEntry) {
        if (elapsedBreachMs >= 2000 || posPnL <= -maxAllowedRupeeLoss * 1.35) {
          isStaticSlConfirmed = true;
        }
      } else if (
        elapsedBreachMs >= 3500 ||
        isUnderlyingParametersReversing ||
        posPnL <= -maxAllowedRupeeLoss * 1.15
      ) {
        isStaticSlConfirmed = true;
      }
    }
  } else {
    pos._slBreachAtMs = 0;
    if (trackerObj) trackerObj._slBreachAtMs = 0;
  }

  return isStaticSlConfirmed;
}
