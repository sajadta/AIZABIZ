// Market holiday status and global macro / Google Search intelligence routes.
import express from 'express';
import type { Request, Response } from 'express';
import { requireTerminalAuth } from '../../lib/securityLock';
import { getLiveMarketHolidayStatus } from '../../services/market/marketHoliday';
import {
  generateGroundedMarketBrief,
  getLiveMacroIntel,
} from '../../services/market/macroIntelService';

export function registerMacroIntelRoutes(app: express.Application) {
  app.get('/api/market/holiday-status', async (_req: Request, res: Response) => {
    try {
      const status = await getLiveMarketHolidayStatus();
      return res.json(status);
    } catch {
      return res.status(500).json({ error: 'Unable to fetch market holiday status' });
    }
  });

  app.get('/api/market/macro-intel', requireTerminalAuth, async (req: Request, res: Response) => {
    try {
      const force = req.query.refresh === '1';
      const [snapshot, holiday] = await Promise.all([
        getLiveMacroIntel(force),
        getLiveMarketHolidayStatus(),
      ]);
      return res.json({ ...snapshot, holiday });
    } catch (err: any) {
      return res.status(500).json({
        error: String(err?.message || 'Unable to load macro intelligence'),
      });
    }
  });

  app.post(
    '/api/market/macro-intel/ai-brief',
    requireTerminalAuth,
    async (req: Request, res: Response) => {
      try {
        const force = Boolean(req.body?.force);
        const result = await generateGroundedMarketBrief(force);
        const holiday = await getLiveMarketHolidayStatus();
        if (!result.ok) {
          return res.status(502).json({
            success: false,
            error: result.error || 'Google Search brief unavailable',
            data: { ...result.snapshot, holiday },
          });
        }
        return res.json({
          success: true,
          data: { ...result.snapshot, holiday },
        });
      } catch (err: any) {
        return res.status(500).json({
          success: false,
          error: String(err?.message || 'Failed to generate grounded briefing'),
        });
      }
    },
  );
}
