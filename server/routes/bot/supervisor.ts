// AI algorithm supervisor: directive auditor, self-healing meta-engine and the
// audit report builder consumed by the bot supervisor routes.
import { botConfig, botLogs, botSignals, upstoxConfig, paperPositions, paperTradeHistory, getCachedUpstoxLivePositions, getEngineHeartbeatTicks, getLastEngineTickAt } from "../../state";
import { savePostgresDb } from "../../services/persistence";
import { calculateTradeCharges } from "../../../src/utils/indicators";

// ============================================================================
// AI ALGORITHM SUPERVISOR, DIRECTIVE AUDITOR & SELF-HEALING META-ENGINE
// Continuously verifies:
// 1. All 12 User Directives & Institutional Rules (Compliance Audit)
// 2. Active Open Positions vs Peak Profit Capture Efficiency
// 3. Closed Trade Forensics (Profit vs Loss Root-Cause & Missed Peak Analysis)
// 4. Auto-Tuning / One-Click Parameter Self-Healing + Gemini 3.8 Flash Deep AI Diagnosis
// ============================================================================
export const supervisorState: {
  lastAiSupervisorDeepReport: {
    timestamp: string;
    summaryMl: string;
    summaryEn: string;
    rootCauseMl: string;
    actionableUpgradesMl: string[];
    recommendedConfigPatch?: Record<string, any>;
  } | null;
  autoHealHistory: {
    id: string;
    time: string;
    problemMl: string;
    autoActionMl: string;
    beforeValue: string;
    afterValue: string;
  }[];
} = { lastAiSupervisorDeepReport: null, autoHealHistory: [] };

export function runAutonomousSelfHealingEngine() {
  const nowStr = new Date().toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata" });
  let healedAny = false;

  // Heal ONLY invalid/corrupt bounds instead of silently overriding explicit user settings
  const currentSl = Number(botConfig.stopLossPercent);
  if (!Number.isFinite(currentSl) || currentSl <= 0 || currentSl > 50) {
    const prevSlText = Number.isFinite(currentSl) ? String(currentSl) : String(botConfig.stopLossPercent ?? "unset");
    botConfig.stopLossPercent = 12.0;
    healedAny = true;
    supervisorState.autoHealHistory.unshift({
      id: "HEAL_SL_" + Date.now(),
      time: nowStr,
      problemMl: `Stop Loss (${prevSlText}%) അസാധുവായതിനാൽ പുനഃക്രമീകരിച്ചു.`,
      autoActionMl: "ഓപ്ഷൻ ട്രേഡിംഗിനായി Stop Loss 12.0% ആയി സുരക്ഷിതമാക്കി.",
      beforeValue: prevSlText,
      afterValue: "12.0% (Bounds Restored)",
    });
  }

  const currentConf = Number(botConfig.minConfidence);
  if (!Number.isFinite(currentConf) || currentConf < 0 || currentConf > 95) {
    botConfig.minConfidence = Math.max(0, Math.min(95, Number.isFinite(currentConf) ? currentConf : 0));
    healedAny = true;
    supervisorState.autoHealHistory.unshift({
      id: "HEAL_CONF_" + Date.now(),
      time: nowStr,
      problemMl: `Min Confidence പരിധിക്ക് പുറത്തായിരുന്നതിനാൽ ക്രമീകരിച്ചു.`,
      autoActionMl: `Min Confidence ${botConfig.minConfidence}% ആയി പരിമിതപ്പെടുത്തി.`,
      beforeValue: String(currentConf),
      afterValue: `${botConfig.minConfidence}%`,
    });
  }

  const currentMinProfit = Number(botConfig.minOptionProfitAmount);
  if (!Number.isFinite(currentMinProfit) || currentMinProfit < 350) {
    botConfig.minOptionProfitAmount = 350;
    healedAny = true;
    supervisorState.autoHealHistory.unshift({
      id: "HEAL_MINP_" + Date.now(),
      time: nowStr,
      problemMl: `Min Option Profit (₹${currentMinProfit || 0}) ബ്രോക്കറേജ് ചെലവിനേക്കാൾ കുറവായിരുന്നു.`,
      autoActionMl: "ബ്രോക്കറേജും നികുതിയും കഴിഞ്ഞ് കുറഞ്ഞത് ₹350 അറ്റ ലാഭം ലഭിക്കാൻ ക്രമീകരിച്ചു.",
      beforeValue: `₹${currentMinProfit || 0}`,
      afterValue: "₹350",
    });
  }

  if (supervisorState.autoHealHistory.length > 25) supervisorState.autoHealHistory.length = 25;

  if (healedAny) {
    savePostgresDb().catch(() => { /* ignore */ });
    botLogs.unshift({
      id: Date.now().toString(),
      time: new Date().toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata" }),
      message: `[AI SUPERVISOR GUARD] Repaired out-of-bounds risk parameter: SL=${botConfig.stopLossPercent}%, MinConfidence=${botConfig.minConfidence}%, MinNetProfit=₹${botConfig.minOptionProfitAmount}.`,
      type: "INFO",
    });
    if (botLogs.length > 200) botLogs.length = 200;
  }
}

// Run Autonomous Self-Healing and Bot Loop at 200ms (5x per second) Ultra-Low-Latency Millisecond Cadence


export { buildSupervisorAuditReport } from "./supervisor/auditReport";

export function startSupervisorEngine() {
  setTimeout(() => runAutonomousSelfHealingEngine(), 1000);
  setInterval(() => runAutonomousSelfHealingEngine(), 10000);
}
