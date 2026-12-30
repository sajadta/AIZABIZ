import fsSync from 'fs';
import os from 'os';
import path from 'path';
import { eq } from 'drizzle-orm';
import { db, isPostgresConfigured } from '../../src/db/index.ts';
import { appState, tradeHistory } from '../../src/db/schema.ts';
import { isJwtTokenActuallyExpired, loadTokenBackupFromDisk } from '../lib/tokens';
import { enforceOptionsOnlyConfig } from '../lib/optionTradeRules';
import { securityLockState } from '../lib/securityLock';
import { sanitizeLoadedState } from './persistenceSanitize';
import { isRunningUnderTest } from '../lib/testEnv';
import {
  loadTradeHistoryArchive,
  mergeUniqueTradeHistory,
  saveTradeHistoryArchive,
} from './tradeHistoryArchive';
import {
  botConfig,
  botLogs,
  upstoxConfig,
  paperOrders,
  paperPositions,
  paperTradeHistory,
  customHoldingBuyPrices,
  activeAutoOtpSession,
  setActiveAutoOtpSession,
} from '../state';

const LOCAL_DB_PATH = path.join(os.tmpdir(), 'upstox_algo_local_db.json');
const LEGACY_TMP_STATE_PATH = path.join(os.tmpdir(), 'upstox_algo_state.json');
const WORKSPACE_DB_PATH = path.join(process.cwd(), '.upstox_algo_state.json');

export let postgresAvailable = isPostgresConfigured;
export let paperInitialCapital = 100000;

export const setPostgresAvailable = (v: boolean) => {
  postgresAvailable = v;
};
export const isPostgresAvailable = () => postgresAvailable;
export const getPaperInitialCapital = () => paperInitialCapital;
export const setPaperInitialCapital = (v: number) => {
  paperInitialCapital = v;
};

let lastSavedDbJson = '';

let lastSyncedTradeIdsKey = '';

export function parseSafeTimestamp(val: unknown): Date | null {
  if (val === null || val === undefined || val === '') return null;
  if (typeof val === 'number') {
    const d = new Date(val);
    return Number.isFinite(d.getTime()) && d.getTime() > 946684800000 ? d : null;
  }
  if (val instanceof Date) {
    return Number.isFinite(val.getTime()) && val.getTime() > 946684800000 ? val : null;
  }
  const str = String(val).trim();
  if (!str) return null;
  if (/^\d{10,15}$/.test(str)) {
    const n = Number(str);
    const ms = str.length === 10 ? n * 1000 : n;
    const d = new Date(ms);
    return Number.isFinite(d.getTime()) && d.getTime() > 946684800000 ? d : null;
  }
  const d = new Date(str);
  return Number.isFinite(d.getTime()) && d.getTime() > 946684800000 ? d : null;
}

function resolveTradeOpenTime(t: any): Date {
  const fromOpenedAtMs = parseSafeTimestamp(t?.openedAtMs);
  if (fromOpenedAtMs) return fromOpenedAtMs;
  const idMatch = /^POS(\d{12,15})/.exec(String(t?.id || ''));
  if (idMatch) {
    const fromId = parseSafeTimestamp(idMatch[1]);
    if (fromId) return fromId;
  }
  const fromOpenTime = parseSafeTimestamp(t?.openTime);
  const closeTime = parseSafeTimestamp(t?.closeTime);
  if (fromOpenTime && (!closeTime || fromOpenTime.getTime() <= closeTime.getTime())) {
    return fromOpenTime;
  }
  return parseSafeTimestamp(t?.openedAt) || closeTime || new Date();
}

async function syncClosedTradesToPostgres(trades: any[]) {
  if (!postgresAvailable || !Array.isArray(trades) || trades.length === 0) return;
  const idsKey = trades
    .slice(0, 200)
    .map((t) => `${String(t?.id || t?.symbol || '')}:${Number(t?.netRealizedPnL ?? 0).toFixed(2)}`)
    .join('|');
  if (idsKey === lastSyncedTradeIdsKey) return;

  for (const t of trades) {
    const tradeId = String(t?.id || '').trim();
    const symbol = String(t?.symbol || '').trim();
    if (!tradeId || !symbol) continue;
    const buyPrice = Number(t?.buyPrice || 0);
    const quantity = Math.max(1, Math.round(Number(t?.quantity || 1)));
    if (!Number.isFinite(buyPrice) || buyPrice <= 0) continue;

    const closeTime = parseSafeTimestamp(t?.closeTime);
    const openTime = resolveTradeOpenTime(t);

    await db
      .insert(tradeHistory)
      .values({
        tradeId,
        symbol,
        type: String(t?.type || 'BUY'),
        buyPrice,
        sellPrice: t?.sellPrice !== undefined && t?.sellPrice !== null ? Number(t.sellPrice) : null,
        quantity,
        realizedPnL:
          t?.realizedPnL !== undefined && t?.realizedPnL !== null ? Number(t.realizedPnL) : null,
        brokerageCharges:
          t?.brokerageCharges !== undefined && t?.brokerageCharges !== null
            ? Number(t.brokerageCharges)
            : null,
        netRealizedPnL:
          t?.netRealizedPnL !== undefined && t?.netRealizedPnL !== null
            ? Number(t.netRealizedPnL)
            : null,
        exitReason: t?.exitReason ? String(t.exitReason) : null,
        highestLTP:
          t?.highestLTP !== undefined && t?.highestLTP !== null ? Number(t.highestLTP) : null,
        highestPnl:
          t?.highestPnl !== undefined && t?.highestPnl !== null ? Number(t.highestPnl) : null,
        highestNetPnl:
          t?.highestNetPnl !== undefined && t?.highestNetPnl !== null
            ? Number(t.highestNetPnl)
            : null,
        mode: t?.mode === 'UPSTOX_LIVE' ? 'UPSTOX_LIVE' : 'PAPER_TRADING',
        openedAtMs: t?.openedAtMs ? String(t.openedAtMs) : null,
        openTime,
        closeTime,
      })
      .onConflictDoUpdate({
        target: tradeHistory.tradeId,
        set: {
          sellPrice:
            t?.sellPrice !== undefined && t?.sellPrice !== null ? Number(t.sellPrice) : null,
          realizedPnL:
            t?.realizedPnL !== undefined && t?.realizedPnL !== null ? Number(t.realizedPnL) : null,
          brokerageCharges:
            t?.brokerageCharges !== undefined && t?.brokerageCharges !== null
              ? Number(t.brokerageCharges)
              : null,
          netRealizedPnL:
            t?.netRealizedPnL !== undefined && t?.netRealizedPnL !== null
              ? Number(t.netRealizedPnL)
              : null,
          exitReason: t?.exitReason ? String(t.exitReason) : null,
          highestLTP:
            t?.highestLTP !== undefined && t?.highestLTP !== null ? Number(t.highestLTP) : null,
          highestPnl:
            t?.highestPnl !== undefined && t?.highestPnl !== null ? Number(t.highestPnl) : null,
          highestNetPnl:
            t?.highestNetPnl !== undefined && t?.highestNetPnl !== null
              ? Number(t.highestNetPnl)
              : null,
          openedAtMs: t?.openedAtMs ? String(t.openedAtMs) : null,
          openTime,
          closeTime,
        },
      });
  }
  lastSyncedTradeIdsKey = idsKey;
}

export async function savePostgresDb() {
  if (isRunningUnderTest()) return;
  enforceOptionsOnlyConfig(botConfig);
  const mergedHistory = mergeUniqueTradeHistory(paperTradeHistory, loadTradeHistoryArchive());
  if (mergedHistory.length > paperTradeHistory.length) {
    paperTradeHistory.splice(0, paperTradeHistory.length, ...mergedHistory);
  }
  saveTradeHistoryArchive(paperTradeHistory);

  const dbData = {
    botConfig,
    botLogs: botLogs.slice(0, 100),
    upstoxConfig,
    securityLockState,
    activeAutoOtpSession,
    paperOrders,
    paperPositions,
    paperTradeHistory,
    customHoldingBuyPrices,
    paperInitialCapital,
  };

  const serialized = JSON.stringify(dbData, null, 2);
  if (serialized === lastSavedDbJson) return;
  lastSavedDbJson = serialized;

  try {
    fsSync.writeFileSync(WORKSPACE_DB_PATH, serialized, 'utf-8');
  } catch {
    /* ignore */
  }
  try {
    fsSync.writeFileSync(LOCAL_DB_PATH, serialized, 'utf-8');
  } catch (err) {
    // Ignore read-only fs in certain cloud containers
  }

  if (!postgresAvailable) return;

  try {
    await db
      .insert(appState)
      .values({
        id: 'main_state',
        data: dbData,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: appState.id,
        set: { data: dbData, updatedAt: new Date() },
      });
    await syncClosedTradesToPostgres(paperTradeHistory);
  } catch (error) {
    lastSavedDbJson = '';
    console.error('Database save failed:', error instanceof Error ? error.message : 'Unknown error');
  }
}

let activeLoadPromise: Promise<void> | null = null;

export async function loadPostgresDb(): Promise<void> {
  if (isRunningUnderTest()) return;
  if (activeLoadPromise) return activeLoadPromise;
  activeLoadPromise = runLoadPostgresDb().finally(() => {
    activeLoadPromise = null;
  });
  return activeLoadPromise;
}

async function runLoadPostgresDb(): Promise<void> {
  // Load from persistent workspace state first, migrating from legacy /tmp backups if needed
  try {
    const dbFileToLoad = fsSync.existsSync(WORKSPACE_DB_PATH)
      ? WORKSPACE_DB_PATH
      : fsSync.existsSync(LEGACY_TMP_STATE_PATH)
        ? LEGACY_TMP_STATE_PATH
        : fsSync.existsSync(LOCAL_DB_PATH)
          ? LOCAL_DB_PATH
          : '';
    if (dbFileToLoad) {
      const raw = fsSync.readFileSync(dbFileToLoad, 'utf-8');
      const data = JSON.parse(raw);
      if (data.botConfig) {
        Object.assign(botConfig, data.botConfig);
      }
      if (Array.isArray(data.botLogs) && data.botLogs.length > 0) {
        botLogs.splice(0, botLogs.length, ...data.botLogs.slice(0, 100));
      }
      if (data.upstoxConfig) Object.assign(upstoxConfig, data.upstoxConfig);
      if (data.securityLockState) {
        if (data.securityLockState.passHash && data.securityLockState.passSalt) {
          securityLockState.passHash = String(data.securityLockState.passHash);
          securityLockState.passSalt = String(data.securityLockState.passSalt);
        }
        if (data.securityLockState.sessionSigningSecret) {
          securityLockState.sessionSigningSecret = String(data.securityLockState.sessionSigningSecret);
        }
        if (Number.isFinite(Number(data.securityLockState.tokenVersion))) {
          securityLockState.tokenVersion = Math.max(1, Number(data.securityLockState.tokenVersion));
        }
      }
      if (data.activeAutoOtpSession) setActiveAutoOtpSession(data.activeAutoOtpSession);
      if (data.paperOrders && data.paperOrders.length > 0)
        paperOrders.splice(0, paperOrders.length, ...data.paperOrders);
      else paperOrders.length = 0;
      if (data.paperPositions)
        paperPositions.splice(0, paperPositions.length, ...data.paperPositions);
      const archiveTrades = loadTradeHistoryArchive();
      const loadedTrades = Array.isArray(data.paperTradeHistory) ? data.paperTradeHistory : [];
      const mergedTrades = mergeUniqueTradeHistory(archiveTrades, loadedTrades);
      if (mergedTrades.length > 0) {
        paperTradeHistory.splice(0, paperTradeHistory.length, ...mergedTrades);
      }
      if (data.customHoldingBuyPrices && typeof data.customHoldingBuyPrices === 'object') {
        Object.assign(customHoldingBuyPrices, data.customHoldingBuyPrices);
      }
      if (Number.isFinite(Number(data.paperInitialCapital)) && Number(data.paperInitialCapital) > 0) {
        paperInitialCapital = Number(data.paperInitialCapital);
      }
      sanitizeLoadedState();
    } else {
      const archiveTrades = loadTradeHistoryArchive();
      if (archiveTrades.length > 0) {
        paperTradeHistory.splice(0, paperTradeHistory.length, ...archiveTrades);
      }
      paperOrders.length = 0;
      sanitizeLoadedState();
    }
  } catch (err) {
    const archiveTrades = loadTradeHistoryArchive();
    if (archiveTrades.length > 0) {
      const mergedTrades = mergeUniqueTradeHistory(paperTradeHistory, archiveTrades);
      paperTradeHistory.splice(0, paperTradeHistory.length, ...mergedTrades);
    }
    if (!paperOrders || paperOrders.length === 0) paperOrders.length = 0;
    sanitizeLoadedState();
  }

  if (!postgresAvailable) return;

  try {
    const rows = await db.select().from(appState).where(eq(appState.id, 'main_state'));
    if (rows && rows.length > 0) {
      const data = rows[0].data as any;
      if (data.botConfig) {
        Object.assign(botConfig, data.botConfig);
      }
      if (Array.isArray(data.botLogs) && data.botLogs.length > 0) {
        botLogs.splice(0, botLogs.length, ...data.botLogs.slice(0, 100));
      }
      if (data.upstoxConfig) Object.assign(upstoxConfig, data.upstoxConfig);
      if (data.securityLockState) {
        if (data.securityLockState.passHash && data.securityLockState.passSalt) {
          securityLockState.passHash = String(data.securityLockState.passHash);
          securityLockState.passSalt = String(data.securityLockState.passSalt);
        }
        if (data.securityLockState.sessionSigningSecret) {
          securityLockState.sessionSigningSecret = String(data.securityLockState.sessionSigningSecret);
        }
        if (Number.isFinite(Number(data.securityLockState.tokenVersion))) {
          securityLockState.tokenVersion = Math.max(1, Number(data.securityLockState.tokenVersion));
        }
      }
      if (data.activeAutoOtpSession) setActiveAutoOtpSession(data.activeAutoOtpSession);
      if (data.paperOrders) paperOrders.splice(0, paperOrders.length, ...data.paperOrders);
      if (data.paperPositions)
        paperPositions.splice(0, paperPositions.length, ...data.paperPositions);
      if (Array.isArray(data.paperTradeHistory) && data.paperTradeHistory.length > 0) {
        const mergedPg = mergeUniqueTradeHistory(paperTradeHistory, data.paperTradeHistory);
        paperTradeHistory.splice(0, paperTradeHistory.length, ...mergedPg);
      }
      if (data.customHoldingBuyPrices && typeof data.customHoldingBuyPrices === 'object') {
        Object.assign(customHoldingBuyPrices, data.customHoldingBuyPrices);
      }
      if (Number.isFinite(Number(data.paperInitialCapital)) && Number(data.paperInitialCapital) > 0) {
        paperInitialCapital = Number(data.paperInitialCapital);
      }
      sanitizeLoadedState();
      console.log('Loaded persistent data from PostgreSQL Cloud SQL!');
    }

    const sqlTrades = await db.select().from(tradeHistory);
    if (Array.isArray(sqlTrades) && sqlTrades.length > 0) {
      const normalizedSqlTrades = sqlTrades.map((row: any) => ({
        id: row.tradeId,
        symbol: row.symbol,
        type: row.type,
        buyPrice: Number(row.buyPrice || 0),
        sellPrice: row.sellPrice !== null ? Number(row.sellPrice) : undefined,
        quantity: Number(row.quantity || 1),
        realizedPnL: row.realizedPnL !== null ? Number(row.realizedPnL) : undefined,
        brokerageCharges:
          row.brokerageCharges !== null ? Number(row.brokerageCharges) : undefined,
        netRealizedPnL: row.netRealizedPnL !== null ? Number(row.netRealizedPnL) : undefined,
        exitReason: row.exitReason || undefined,
        highestLTP: row.highestLTP !== null ? Number(row.highestLTP) : undefined,
        highestPnl: row.highestPnl !== null ? Number(row.highestPnl) : undefined,
        highestNetPnl: row.highestNetPnl !== null ? Number(row.highestNetPnl) : undefined,
        mode: row.mode === 'UPSTOX_LIVE' ? 'UPSTOX_LIVE' : 'PAPER_TRADING',
        openedAtMs: row.openedAtMs || undefined,
        openTime: row.openTime ? new Date(row.openTime).toISOString() : undefined,
        closeTime: row.closeTime ? new Date(row.closeTime).toISOString() : undefined,
      }));
      const mergedSql = mergeUniqueTradeHistory(paperTradeHistory, normalizedSqlTrades);
      paperTradeHistory.splice(0, paperTradeHistory.length, ...mergedSql);
      saveTradeHistoryArchive(paperTradeHistory);
    } else if (paperTradeHistory.length > 0) {
      await syncClosedTradesToPostgres(paperTradeHistory);
    }
  } catch (error) {
    console.error('Database load failed:', error instanceof Error ? error.message : 'Unknown error');
  }
}
