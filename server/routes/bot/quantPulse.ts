// Route for AIZA-QUANT PULSE self-learning indicator, Best Strike Radar & Indicator Clarity Audit.
import express from 'express';
import type { Request, Response } from 'express';
import { botConfig, paperPositions, paperTradeHistory, getCachedUpstoxLiveMargin } from '../../state';
import { requireTerminalAuth } from '../../lib/securityLock';
import { getPaperInitialCapital } from '../../services/persistence';
import { computeEffectiveCapital } from '../../services/bot/entryScan/capitalSizing';
import { getLatestAizaQuantSnapshot } from '../../services/quant/quantState';

export function registerQuantPulseRoutes(app: express.Application) {
  app.get('/api/bot/aiza-quant', requireTerminalAuth, (_req: Request, res: Response) => {
    try {
      const configuredCap = Number((botConfig as any).maxCapitalPerTrade || 0);
      const availableCapital = computeEffectiveCapital({
        mode: botConfig.mode,
        configuredCap,
        liveAvailableMargin: getCachedUpstoxLiveMargin().margin,
        initialCapital: getPaperInitialCapital(),
        paperBalanceResetAt: Number((botConfig as any).paperBalanceResetAt || 0),
        openPaperPositions: paperPositions,
        paperTradeHistory,
      });
      const snapshot = getLatestAizaQuantSnapshot({
        trades: paperTradeHistory,
        mode: botConfig.mode,
        availableCapital,
      });
      return res.json(snapshot);
    } catch (err: any) {
      return res.status(500).json({
        error: String(err?.message || 'Unable to compute AIZA-QUANT snapshot'),
      });
    }
  });
}
