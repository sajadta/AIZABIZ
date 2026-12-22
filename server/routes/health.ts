import express from "express";
import { getEngineHeartbeatTicks, getLastEngineTickAt } from "../state";

export function registerHealthRoutes(app: express.Application) {
  let lastWakeupPingAt = new Date().toISOString();
  let wakeupPingCount = 0;

  const recordWakeupPing = () => {
    wakeupPingCount += 1;
    lastWakeupPingAt = new Date().toISOString();
  };

  app.get("/api/health", (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json({
      status: "ok",
      time: new Date().toISOString(),
      uptimeSeconds: Math.floor(process.uptime()),
      lastWakeupPingAt,
      wakeupPingCount,
      engineTicks: getEngineHeartbeatTicks(),
      lastEngineTickAt: getLastEngineTickAt() || null,
      broker: "Upstox v2 Engine",
    });
  });

  app.get("/api/ping", (_req, res) => {
    recordWakeupPing();
    res.setHeader("Cache-Control", "no-store");
    res.json({
      status: "awake",
      time: new Date().toISOString(),
      uptime: process.uptime(),
      lastWakeupPingAt,
      wakeupPingCount,
      engineAlive: getEngineHeartbeatTicks() > 0,
    });
  });

  app.get("/api/wakeup", (_req, res) => {
    recordWakeupPing();
    res.setHeader("Cache-Control", "no-store");
    res.json({
      status: "awake_24x7",
      message: "Anti-Sleep Wakeup Engine Active",
      time: new Date().toISOString(),
      uptime: process.uptime(),
      lastWakeupPingAt,
      wakeupPingCount,
      engineAlive: getEngineHeartbeatTicks() > 0,
    });
  });

  return recordWakeupPing;
}