// Real-time quote streaming: Server-Sent Events endpoint plus the raw
// WebSocket server used for /api/ws quote broadcasts.
import express from "express";
import { WebSocketServer } from "ws";
import { upstoxConfig, invalidTokens, subscribedKeys, getLastQuotesCache } from "./state";
import { refreshCentralUpstoxQuotes, fetchRealNseQuotesFallback } from "./services/marketData";

export const wss = new WebSocketServer({ noServer: true });

[
  "NSE_INDEX|Nifty 50",
  "NSE_INDEX|Nifty Bank",
  "BSE_INDEX|SENSEX",
  "BSE_INDEX|BANKEX",
  "NSE_INDEX|Nifty Fin Service",
  "NSE_INDEX|NIFTY MID SELECT",
].forEach((k) => subscribedKeys.add(k));

export function registerRealtimeRoutes(app: express.Application) {
app.get("/api/ws", (req, res) => {
  res.json({
    status: "ok",
    type: "WEBSOCKET_ENDPOINT",
    message: "WebSocket live quote stream endpoint. Connect using ws:// or wss://, or use the SSE stream at /api/stream/quotes.",
    activeClients: wss.clients.size,
  });
});

app.get("/api/stream/quotes", (req, res) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders();

  if (typeof req.query.symbols === "string" && req.query.symbols.trim()) {
    const requested = req.query.symbols
      .split(",")
      .map((s) => s.trim())
      .filter((s) => /^[A-Z_]+\|[\w\s.&-]+$/i.test(s))
      .slice(0, 20);
    for (const sym of requested) {
      if (subscribedKeys.size < 40) subscribedKeys.add(sym);
    }
  }

  // Send an initial connected message
  res.write('data: {"type": "CONNECTED"}\n\n');
  const cachedOnConnect = getLastQuotesCache();
  if (cachedOnConnect.quotes && cachedOnConnect.quotes.length > 0) {
    res.write(`data: ${JSON.stringify({ type: "QUOTES", data: cachedOnConnect.quotes })}\n\n`);
  }

  let lastFallbackPushAt = 0;
  let inFlightPush = false;
  const fetchAndPushQuotes = async () => {
    if (inFlightPush) return;
    inFlightPush = true;
    try {
      res.write(":\n\n");
      const token = upstoxConfig.accessToken;
      if (!token) {
        if (Date.now() - lastFallbackPushAt < 4000) return;
        lastFallbackPushAt = Date.now();
        try {
          const fallbackQuotes = await fetchRealNseQuotesFallback();
          if (fallbackQuotes.length > 0) {
            res.write(`data: ${JSON.stringify({ type: "QUOTES", data: fallbackQuotes })}\n\n`);
          }
        } catch {
          // Quietly ignored
        }
        return;
      }
      try {
        const result =
          Date.now() - getLastQuotesCache().timestamp < 2000 && getLastQuotesCache().quotes.length > 0
            ? getLastQuotesCache()
            : await refreshCentralUpstoxQuotes(token);
        if (result.quotes && result.quotes.length > 0) {
          res.write(
            `data: ${JSON.stringify({ type: "QUOTES", data: result.quotes })}\n\n`,
          );
        }
      } catch {
        // Quietly ignored
      }
    } finally {
      inFlightPush = false;
    }
  };

  void fetchAndPushQuotes();
  const quoteInterval = setInterval(fetchAndPushQuotes, 1200);
  req.on("close", () => {
    clearInterval(quoteInterval);
  });
});

let isBroadcastingWs = false;
async function broadcastUpstoxQuotesToWs() {
  const token = upstoxConfig.accessToken;
  if (!token || invalidTokens.has(token) || isBroadcastingWs) return;
  isBroadcastingWs = true;

  try {
    const result =
      Date.now() - getLastQuotesCache().timestamp < 3500 && getLastQuotesCache().quotes.length > 0
        ? getLastQuotesCache()
        : await refreshCentralUpstoxQuotes(token);
    if (result.quotes && result.quotes.length > 0 && wss.clients.size > 0) {
      const msgStr = JSON.stringify({ type: "QUOTES", data: result.quotes });
      wss.clients.forEach((client) => {
        if (client.readyState === 1) {
          client.send(msgStr);
        }
      });
    }
  } catch {
    // Quietly ignored
  } finally {
    isBroadcastingWs = false;
  }
}

wss.on("connection", (ws) => {
  (ws as any).isAlive = true;
  ws.on("pong", () => {
    (ws as any).isAlive = true;
  });

  ws.on("message", (message) => {
    try {
      const msg = JSON.parse(message.toString());
      if (msg.type === "PING") {
        ws.send(JSON.stringify({ type: "PONG" }));
      }
      if (msg.type === "SUBSCRIBE") {
        const keys = msg.keys || [];
        keys.forEach((k: string) => {
          if (k) subscribedKeys.add(k);
        });
        broadcastUpstoxQuotesToWs();
      }
    } catch (e) {
      // Ignored
    }
  });
});

// Real-Time WS Broadcast & Heartbeat (800ms)
let wsPingCounter = 0;
setInterval(() => {
  wsPingCounter += 1;
  if (wsPingCounter % 10 === 0) {
    wss.clients.forEach((ws) => {
      if (!(ws as any).isAlive) return ws.terminate();
      (ws as any).isAlive = false;
      ws.ping();
    });
  }
  if (wss.clients.size > 0) {
    broadcastUpstoxQuotesToWs();
  }
}, 800);
}
