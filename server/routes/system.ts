// System-level routes: PWA manifest/service worker, mobile launcher download,
// app icon, trade history, paper-trading reset, IP-warning clear and the
// brokerage-history sync endpoint.
import express from "express";
import type { Request, Response } from "express";
import fsSync from "fs";
import path from "path";
import os from "os";
import { botConfig, botLogs, paperPositions, paperTradeHistory, upstoxConfig, resetPaperTradingState } from "../state";
import { savePostgresDb, isPostgresAvailable } from "../services/persistence";
import { fetchLiveUpstoxCharges } from "../lib/charges";
import { db } from "../../src/db/index.ts";
import { tradeHistory } from "../../src/db/schema.ts";
import { desc } from "drizzle-orm";
import {
  MAX_ARCHIVED_TRADES,
  mergeUniqueTradeHistory,
  saveTradeHistoryArchive,
  loadTradeHistoryArchive,
} from "../services/tradeHistoryArchive";
import {
  escapeHtml,
  maskMobile,
  maskProxyUrl,
  maskSecret,
  requireTerminalAuth,
} from "../lib/securityLock";

export function registerSystemRoutes(app: express.Application) {
app.get("/api/debug-state", requireTerminalAuth, (req, res) => {
  res.json({
    upstoxConfig: {
      hasApiKey: Boolean(upstoxConfig.apiKey),
      hasApiSecret: Boolean(upstoxConfig.apiSecret),
      hasAccessToken: Boolean(upstoxConfig.accessToken),
      hasPin: Boolean(upstoxConfig.pin),
      hasTotpSecret: Boolean(upstoxConfig.totpSecret),
      maskedMobile: maskMobile(upstoxConfig.mobile),
      maskedProxyUrl: maskProxyUrl(upstoxConfig.outboundProxyUrl),
      userName: upstoxConfig.userName,
      userClientCode: upstoxConfig.userClientCode,
      redirectUri: upstoxConfig.redirectUri,
      tokenGeneratedAt: upstoxConfig.tokenGeneratedAt,
      tokenExpiresAt: upstoxConfig.tokenExpiresAt,
    },
    botConfig: {
      ...botConfig,
      telegramBotToken: maskSecret(botConfig.telegramBotToken),
    },
    paperPositions,
    botLogs: botLogs.slice(0, 5),
  });
});

// Dedicated PWA Manifest & Service Worker Endpoints for Android Native Installability
app.get(['/manifest.webmanifest', '/manifest.json'], (req: Request, res: Response) => {
  res.setHeader('Content-Type', 'application/manifest+json');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  const p = path.join(process.cwd(), 'public', 'manifest.webmanifest');
  if (fsSync.existsSync(p)) {
    return res.sendFile(p);
  }
  res.json({
    name: "AIZABIZ PRO Trading Terminal",
    short_name: "AIZABIZ",
    start_url: "/",
    display: "standalone",
    background_color: "#090d16",
    theme_color: "#0f172a",
    orientation: "portrait-primary",
    icons: [
      { src: "/launchericon-192x192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/launchericon-512x512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/launchericon-512x512.png", sizes: "512x512", type: "image/png", purpose: "maskable" }
    ]
  });
});

app.get('/sw.js', (req: Request, res: Response) => {
  res.setHeader('Content-Type', 'application/javascript');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  const p = path.join(process.cwd(), 'public', 'sw.js');
  if (fsSync.existsSync(p)) {
    return res.sendFile(p);
  }
  res.send('self.addEventListener("install",()=>self.skipWaiting());self.addEventListener("activate",(e)=>e.waitUntil(caches.keys().then((ks)=>Promise.all(ks.map((k)=>caches.delete(k)))).then(()=>self.clients.claim())));');
});

// 1-Click Mobile App Launcher Download (Works on all Android phones without store restrictions)
app.get('/api/download/launcher', (req: Request, res: Response) => {
  res.setHeader('Content-Disposition', 'attachment; filename="AIZABIZ-Trading-Terminal.html"');
  res.setHeader('Content-Type', 'text/html');
  const rawHost = String(req.get('x-forwarded-host') || req.get('host') || '');
  const sanitizedHost = /^[a-zA-Z0-9.:-]+$/.test(rawHost) ? rawHost : '';
  const isLocal = !sanitizedHost || sanitizedHost.includes('localhost') || sanitizedHost.includes('127.0.0.1');
  const cleanHost = isLocal
    ? escapeHtml((() => {
        try {
          return process.env.APP_URL ? new URL(process.env.APP_URL).host : 'localhost:3000';
        } catch {
          return 'localhost:3000';
        }
      })())
    : escapeHtml(sanitizedHost);
  const scheme = isLocal ? 'http' : 'https';
  const target = `${scheme}://${cleanHost}/?source=mobile_launcher`;
  const launcherHtml = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover">
  <meta name="mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
  <title>AIZABIZ PRO Trading Terminal</title>
  <style>
    body { margin: 0; background: #070a12; color: #fff; display: flex; flex-direction: column; align-items: center; justify-content: center; height: 100vh; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; text-align: center; }
    .loader { width: 44px; height: 44px; border: 4px solid #10b981; border-top-color: transparent; border-radius: 50%; animation: spin 1s linear infinite; margin-bottom: 20px; }
    @keyframes spin { to { transform: rotate(360deg); } }
  </style>
</head>
<body>
  <div class="loader"></div>
  <h2>AIZABIZ PRO</h2>
  <p>Loading Live Trading Terminal...</p>
  <script>
    window.location.replace("${target}");
  </script>
</body>
</html>`;
  res.send(launcherHtml);
});

// Direct download for high-res 512x512 app icon
app.get('/api/download/icon', (req: Request, res: Response) => {
  const p = path.join(process.cwd(), 'public', 'launchericon-512x512.png');
  res.download(p, 'aizabiz-icon-512.png');
});

app.get('/api/history', requireTerminalAuth, async (req, res) => {
  const requestedMode = String(req.query.mode || '').trim();
  const applyModeFilter = (rows: any[]) => {
    const normalized = (rows || []).map((t: any) => ({
      ...t,
      mode: t?.mode === 'UPSTOX_LIVE' ? 'UPSTOX_LIVE' : 'PAPER_TRADING',
    }));
    if (requestedMode === 'PAPER_TRADING' || requestedMode === 'UPSTOX_LIVE') {
      return normalized.filter((t: any) => t.mode === requestedMode);
    }
    return normalized;
  };

  const archiveTrades = loadTradeHistoryArchive();
  if (!isPostgresAvailable()) {
    return res.json(applyModeFilter(mergeUniqueTradeHistory(paperTradeHistory, archiveTrades, MAX_ARCHIVED_TRADES)));
  }
  try {
    const rows = await db
      .select()
      .from(tradeHistory)
      .orderBy(desc(tradeHistory.closeTime))
      .limit(MAX_ARCHIVED_TRADES);
    const normalizedSqlRows = rows.map((row: any) => ({
      ...row,
      id: row.tradeId || String(row.id),
      openTime: row.openTime ? new Date(row.openTime).toISOString() : undefined,
      closeTime: row.closeTime ? new Date(row.closeTime).toISOString() : undefined,
    }));
    const combinedDbAndArchive = mergeUniqueTradeHistory(
      normalizedSqlRows,
      archiveTrades,
      MAX_ARCHIVED_TRADES,
    );
    res.json(
      applyModeFilter(
        mergeUniqueTradeHistory(paperTradeHistory, combinedDbAndArchive, MAX_ARCHIVED_TRADES),
      ),
    );
  } catch (error) {
    console.error('History query failed:', error instanceof Error ? error.message : 'Unknown error');
    res.json(applyModeFilter(mergeUniqueTradeHistory(paperTradeHistory, archiveTrades, MAX_ARCHIVED_TRADES)));
  }
});

const handlePaperReset = async (req: Request, res: Response) => {
  resetPaperTradingState();
  const requestedCap = Number(req.body?.initialCapital || 100000);
  const finalCap = requestedCap > 0 ? requestedCap : 100000;
  try {
    const { setPaperInitialCapital } = await import("../services/persistence");
    setPaperInitialCapital(finalCap);
  } catch {
    // Ignored
  }
  saveTradeHistoryArchive(paperTradeHistory);
  savePostgresDb().catch(() => { /* ignore */ });
  return res.json({
    success: true,
    message: `Paper trading balance reset to ₹${finalCap.toLocaleString("en-IN")} while permanently preserving ${paperTradeHistory.length} historical trades.`,
    balance: finalCap,
    positions: [],
    orders: [],
    history: paperTradeHistory
  });
};

app.post('/api/paper/reset', requireTerminalAuth, handlePaperReset);
app.post('/api/paper-trading/reset', requireTerminalAuth, handlePaperReset);

app.post('/api/bot/clear-ip-warning', requireTerminalAuth, (req: Request, res: Response) => {
  botLogs.splice(0, botLogs.length, ...botLogs.filter((l) => !l.message?.includes('static IP restrictions')));
  savePostgresDb().catch(() => { /* ignore */ });
  return res.json({ success: true, count: botLogs.length });
});

app.post("/api/bot/sync-history-brokerage", requireTerminalAuth, async (req: Request, res: Response) => {
  try {
    const token = upstoxConfig.accessToken;
    if (!token) return res.status(401).json({ error: "No Upstox token" });

    let updatedCount = 0;
    for (const t of paperTradeHistory) {
      if (!t.brokerageCharges || Number(t.brokerageCharges) < 60) {
        const live = await fetchLiveUpstoxCharges(
          t.instrumentKey || t.symbol,
          t.quantity || 1,
          t.buyPrice,
          t.sellPrice || t.currentLTP || t.buyPrice,
          t.product || "D"
        );
        if (live && live.source === "UPSTOX_LIVE_API") {
          t.brokerageCharges = live.totalRoundTrip;
          t.netRealizedPnL = Number(((t.realizedPnL || 0) - live.totalRoundTrip).toFixed(2));
          t.brokerageSource = "UPSTOX_LIVE_API";
          updatedCount++;
        }
      }
    }
    savePostgresDb().catch(() => { /* ignore */ });
    return res.json({ success: true, updatedCount });
  } catch (e: any) {
    return res.status(500).json({ error: e.message });
  }
});
}
