// Server bootstrap: loads persisted state, wires the Vite dev middleware or the
// production static build, starts the HTTP listener and attaches Socket.IO plus
// the raw WebSocket upgrade handler.
import express from "express";
import path from "path";
import type { Request, Response } from "express";
import { createServer as createViteServer } from "vite";
import { createRequire } from "module";
import { upstoxConfig, botConfig, invalidTokens } from "./state";
import { ensureSessionSigningSecret, securityLockState } from "./lib/securityLock";
import { saveTokenBackupToDisk } from "./lib/tokens";
import { isUpstoxAuthFailureError } from "./utils";
import { loadPostgresDb, savePostgresDb } from "./services/persistence";
import { syncTokenFromRenderWebhookBridge, runScheduledMorningAutoLogin, activateDiscoveredToken } from "./services/tokenSync";
import { warmUpUpstoxTransport, ensureProxyHealthVerified } from "./services/upstoxTransport";
import { fetchRealNseQuotesFallback } from "./services/marketData";
import { startBotEngine } from "./services/botEngine";
import { wss } from "./realtime";

const _require = typeof require !== "undefined" ? require : createRequire(import.meta.url);

let backgroundLoopsStarted = false;

export async function bootstrap(app: express.Application, port: number) {
  await loadPostgresDb().catch(() => { /* ignore */ });
  if (!securityLockState.sessionSigningSecret || securityLockState.sessionSigningSecret.length < 32) {
    ensureSessionSigningSecret();
    await savePostgresDb().catch(() => { /* ignore */ });
  } else {
    ensureSessionSigningSecret();
  }
  const isProd = process.env.NODE_ENV === "production" || Boolean(process.env.RENDER);

  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, watch: null },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    const NO_CACHE_FILES = new Set([
      "index.html",
      "sw.js",
      "registerSW.js",
      "manifest.webmanifest",
      "manifest.json",
    ]);
    app.use(
      express.static(distPath, {
        dotfiles: "allow",
        setHeaders: (res, filePath) => {
          const base = path.basename(filePath);
          if (NO_CACHE_FILES.has(base)) {
            res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
            res.setHeader("Pragma", "no-cache");
            res.setHeader("Expires", "0");
          } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader("Cache-Control", "public, max-age=2592000, immutable");
          } else {
            res.setHeader("Cache-Control", "public, max-age=86400");
          }
        },
      }),
    );
    app.get("*", (req: Request, res: Response) => {
      const reqPath = (req.path || "").toLowerCase();
      if (
        reqPath.startsWith("/api/") ||
        reqPath.startsWith("/assets/") ||
        /\.(?:js|mjs|css|map|png|jpg|jpeg|svg|ico|webp|json|webmanifest|woff|woff2|ttf)$/.test(reqPath)
      ) {
        return res.status(404).type("text/plain").send("Not Found");
      }
      res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
      res.setHeader("Pragma", "no-cache");
      res.setHeader("Expires", "0");
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  const server = app.listen(port, "0.0.0.0", () => {
    console.log(`Upstox Live Algo Server running on http://0.0.0.0:${port}`);
    if (backgroundLoopsStarted) return;
    backgroundLoopsStarted = true;

    warmUpUpstoxTransport();
    fetchRealNseQuotesFallback().catch(() => {});
    setInterval(() => {
      savePostgresDb().catch(() => { /* ignore */ });
    }, 5000);
    // Continuously poll public webhook relay & Render bridge every 6 seconds when not connected
    setInterval(() => {
      if (!upstoxConfig.accessToken || invalidTokens.has(upstoxConfig.accessToken)) {
        syncTokenFromRenderWebhookBridge().catch(() => { /* ignore */ });
      }
    }, 6000);
    (async () => {
      await ensureProxyHealthVerified(4500).catch(() => {});
      if (upstoxConfig.accessToken) {
        const ok = await activateDiscoveredToken(upstoxConfig.accessToken, "Boot Session Check").catch(() => false);
        if (!ok) {
          // Double-check if token was explicitly revoked by Upstox (401/UDAPI100050)
          try {
            const pRes = await fetch("https://api.upstox.com/v2/user/profile", {
              headers: {
                Authorization: `Bearer ${upstoxConfig.accessToken}`,
                Accept: "application/json",
                "Api-Version": "2.0",
              },
            });
            const pData = await pRes.json().catch(() => null);
            if (pData && isUpstoxAuthFailureError(pRes.status, pData)) {
              invalidTokens.add(upstoxConfig.accessToken);
              upstoxConfig.accessToken = "";
              saveTokenBackupToDisk("", upstoxConfig);
              await savePostgresDb().catch(() => {});
            }
          } catch {
            /* keep existing token on transient network error */
          }
        }
      }
      if (!upstoxConfig.accessToken) {
        await syncTokenFromRenderWebhookBridge().catch(() => {});
      }
      await runScheduledMorningAutoLogin().catch(() => {});
    })();
    setInterval(() => {
      runScheduledMorningAutoLogin().catch(() => {});
    }, 60000);
    startBotEngine();
  });

  server.on("error", (err: NodeJS.ErrnoException) => {
    console.error(`HTTP server listen error on port ${port}:`, err.message || err);
  });

  try {
    const { Server: SocketIOServer } = _require("socket.io");
    const io = new SocketIOServer(server, {
      cors: { origin: "*", methods: ["GET", "POST"] },
    });

    io.on("connection", (socket: any) => {
      console.log("Client connected to WebSockets:", socket.id);
      socket.emit("botConfig", botConfig);
      socket.on("disconnect", () => {
        console.log("Client disconnected:", socket.id);
      });
    });

    (global as any).io = io;
  } catch (e) {
    console.warn("Socket.IO initialization warning:", e);
  }

  server.on("upgrade", (request, socket, head) => {
    if (request.url?.startsWith("/api/ws")) {
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit("connection", ws, request);
      });
    } else if (!request.url?.startsWith("/socket.io")) {
      socket.destroy();
    }
  });
}
