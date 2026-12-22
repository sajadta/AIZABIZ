// Effective per-trade capital: live Upstox margin or paper balance, minus capital
// already deployed, optionally capped by a manual override.

export interface EffectiveCapitalInput {
  mode: string;
  configuredCap: number;
  liveAvailableMargin: number;
  initialCapital: number;
  paperBalanceResetAt?: number;
  openPaperPositions: Array<{ mode?: string; buyPrice: number; quantity: number }>;
  paperTradeHistory: Array<{
    mode?: string;
    closeTime?: string;
    openedAtMs?: number;
    netRealizedPnL?: number;
    realizedPnL?: number;
    brokerageCharges?: number;
  }>;
}

const isPaperRow = (row: { mode?: string }) => !row.mode || row.mode === 'PAPER_TRADING';

const tradeEpochMs = (t: { closeTime?: string; openedAtMs?: number }): number => {
  if (t.closeTime) {
    const parsed = new Date(t.closeTime).getTime();
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return Number(t.openedAtMs || 0);
};

export const computePaperNetRealizedPnL = ({
  paperBalanceResetAt = 0,
  paperTradeHistory,
}: Pick<EffectiveCapitalInput, 'paperBalanceResetAt' | 'paperTradeHistory'>): number => {
  return paperTradeHistory
    .filter(isPaperRow)
    .filter((t) => paperBalanceResetAt <= 0 || tradeEpochMs(t) > paperBalanceResetAt)
    .reduce(
      (sum, t) =>
        sum +
        Number(
          t.netRealizedPnL ?? Number(t.realizedPnL ?? 0) - Number(t.brokerageCharges ?? 0),
        ),
      0,
    );
};

export const computePaperBalance = ({
  initialCapital,
  paperBalanceResetAt = 0,
  openPaperPositions,
  paperTradeHistory,
}: Pick<
  EffectiveCapitalInput,
  'initialCapital' | 'paperBalanceResetAt' | 'openPaperPositions' | 'paperTradeHistory'
>): number => {
  const activeExposure = openPaperPositions
    .filter(isPaperRow)
    .reduce((sum, p) => sum + Number(p.buyPrice || 0) * Number(p.quantity || 0), 0);
  const paperPnL = computePaperNetRealizedPnL({ paperBalanceResetAt, paperTradeHistory });
  return Math.max(0, initialCapital + paperPnL - activeExposure);
};

export const computeEffectiveCapital = (input: EffectiveCapitalInput): number => {
  const { mode, configuredCap, liveAvailableMargin } = input;
  const paperBalance = computePaperBalance(input);
  const base = mode === 'UPSTOX_LIVE' ? liveAvailableMargin : paperBalance;
  return configuredCap > 0 ? Math.min(base, configuredCap) : base;
};
