// Autonomous trading bot engine.
// Decouples a dedicated 200ms fast position-monitor loop (continuous IV/OI/Volume/Greeks/candle
// & adaptive SL evaluation) from the heavier multi-index entry scan so scanning never stalls exits.
import {
  getEngineHeartbeatTicks,
  setEngineHeartbeatTicks,
  setLastEngineTickAt,
  getIsBotTickRunning,
  setIsBotTickRunning,
  getLastBotTickStartedAt,
  setLastBotTickStartedAt,
  botConfig,
  paperPositions,
  globalLiveQuotes,
  upstoxConfig,
  getCachedUpstoxLivePositions,
} from "../state";
import { prepareTickContext } from "./bot/liveFeed";
import { monitorActivePositions } from "./bot/positionMonitor";
import { runEntryScan } from "./bot/entryScan";

let activeTickId = 0;
let isFastMonitorRunning = false;
let lastFastMonitorStartedAt = 0;

function computeIsEodSquareOff(nowIst: Date): boolean {
  return (
    nowIst.getHours() === 15 &&
    nowIst.getMinutes() >= 25 &&
    nowIst.getMinutes() < 30
  );
}

export function startBotEngine() {
  setInterval(async () => {
    setEngineHeartbeatTicks(getEngineHeartbeatTicks() + 1);
    setLastEngineTickAt(
      new Date().toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata" }),
    );

    if (!botConfig.enabled) return;

    // 1. Dedicated 200ms Fast Position Monitor (NEVER blocked by multi-index entry scan!)
    if (isFastMonitorRunning && Date.now() - lastFastMonitorStartedAt > 10000) {
      isFastMonitorRunning = false;
    }
    const fastActivePositions =
      botConfig.mode === "PAPER_TRADING"
        ? [...paperPositions]
        : [...(getCachedUpstoxLivePositions().list || [])];
    if (!isFastMonitorRunning && fastActivePositions.length > 0) {
      isFastMonitorRunning = true;
      lastFastMonitorStartedAt = Date.now();
      const nowIstFast = new Date(
        new Date().toLocaleString("en-US", { timeZone: "Asia/Kolkata" }),
      );
      monitorActivePositions({
        token: upstoxConfig.accessToken,
        activePositions: fastActivePositions,
        liveQuotesMap: globalLiveQuotes,
        isEodSquareOff: computeIsEodSquareOff(nowIstFast),
      })
        .catch((err) => {
          console.error("Fast position monitor error:", err);
        })
        .finally(() => {
          isFastMonitorRunning = false;
        });
    }

    // 2. Entry Scan & Quote Sync Loop (runs independently without stalling the 200ms exit engine)
    // Watchdog auto-release only after 25s (a 6-index scan takes ~3-7s)
    if (getIsBotTickRunning() && Date.now() - getLastBotTickStartedAt() > 25000) {
      setIsBotTickRunning(false);
    }
    if (getIsBotTickRunning()) return;

    const myTickId = ++activeTickId;
    setIsBotTickRunning(true);
    setLastBotTickStartedAt(Date.now());

    try {
      const ctx = await prepareTickContext();
      if (!ctx) {
        return;
      }

      // If no fast monitor was already running and a new live position was just discovered by prepareTickContext,
      // evaluate it immediately on this cycle without waiting for the next 200ms tick.
      if (!isFastMonitorRunning && ctx.activePositions.length > 0) {
        isFastMonitorRunning = true;
        lastFastMonitorStartedAt = Date.now();
        try {
          await monitorActivePositions({
            token: ctx.token,
            activePositions: ctx.activePositions,
            liveQuotesMap: ctx.liveQuotesMap,
            isEodSquareOff: ctx.isEodSquareOff,
          });
        } finally {
          isFastMonitorRunning = false;
        }
      }

      // Scan markets & evaluate entries (runEntryScan internally blocks new orders when dailyLossLocked is true)
      await runEntryScan({
        token: ctx.token,
        activePositions: ctx.activePositions,
        liveQuotesMap: ctx.liveQuotesMap,
        nowIst: ctx.nowIst,
      });
    } catch (err) {
      console.error("Bot loop error:", err);
    } finally {
      if (activeTickId === myTickId) {
        setIsBotTickRunning(false);
      }
    }
  }, 200);
}

