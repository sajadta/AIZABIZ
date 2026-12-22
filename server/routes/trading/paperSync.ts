// Paper position LTP sync route.
import express from "express";
import type { Request, Response } from "express";
import { paperPositions } from "../../state";
import { requireTerminalAuth } from "../../lib/securityLock";

export function registerPaperSyncRoutes(app: express.Application) {
app.post("/api/trading/paper-sync", requireTerminalAuth, (req: Request, res: Response) => {
  const { quotes } = req.body;
  if (quotes && Array.isArray(quotes)) {
    paperPositions.splice(0, paperPositions.length, ...paperPositions.map((pos) => {
      const q = quotes.find((x: any) => x.instrumentKey === pos.instrumentKey);
      if (q && Number(q.ltp) > 0) {
        const entryPx = Number(pos.buyPrice || 0);
        if (pos.isOption && entryPx > 0 && q.ltp > entryPx * 50) {
          // Skip, this is the underlying index price
        } else {
          const qty = Math.max(1, Number(pos.quantity || 1));
          const isShort = pos.type === "SELL" || pos.transactionType === "SELL";
          pos.currentLTP = Number(q.ltp);
          if (entryPx > 0) {
            const pnl = isShort
              ? (entryPx - pos.currentLTP) * qty
              : (pos.currentLTP - entryPx) * qty;
            pos.pnl = Number(pnl.toFixed(2));
            pos.pnlPercent = Number(((pnl / (entryPx * qty)) * 100).toFixed(2));
          }
        }
      }
      return pos;
    }));
  }
  res.json({ success: true });
});
}
