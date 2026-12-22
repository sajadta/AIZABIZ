import { useEffect } from 'react';
import type { BotConfig, ExecutionMode, Position, UpstoxApiConfig } from '../types';
import { safeStorage } from '../utils/storage';
import { mergeUniqueTradeHistory } from '../utils/tradingDataMappers';
import { apiFetch } from '../utils/terminalAuth';
import { getTodayIstDateString } from '../utils/istTime';

interface UseAppBootstrapParams {
  isTerminalLocked?: boolean;
  setMode: React.Dispatch<React.SetStateAction<ExecutionMode>>;
  setBotConfig: React.Dispatch<React.SetStateAction<BotConfig>>;
  setApiConfig: React.Dispatch<React.SetStateAction<UpstoxApiConfig>>;
  setTradeHistory: React.Dispatch<React.SetStateAction<Position[]>>;
}

// Loads server configuration on mount, completes the Upstox OAuth hand-off and keeps
// the API config in sync every few seconds.
export const useAppBootstrap = ({
  isTerminalLocked = false,
  setMode,
  setBotConfig,
  setApiConfig,
  setTradeHistory,
}: UseAppBootstrapParams) => {
  useEffect(() => {
    // Scrub any legacy browser-stored secrets from previous sessions.
    safeStorage.removeItem('upstox_daily_token');
    safeStorage.removeItem('algo_tg_token');
    safeStorage.removeItem('upstox_totp_secret');
    safeStorage.removeItem('algo_upstox_secret');

    if (isTerminalLocked) return;

    let isMounted = true;
    const initCtrl = new AbortController();
    const fetchInitData = async () => {
      try {
        let freshlyGeneratedToken = '';
        // Check if Upstox OAuth redirected back to root URL with ?code=...
        const urlParams = new URLSearchParams(window.location.search);
        const oauthCode = urlParams.get('code');
        if (oauthCode) {
          try {
            const tokenRes = await apiFetch('/api/market/token', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              signal: initCtrl.signal,
              body: JSON.stringify({
                code: oauthCode,
              }),
            });
            const tokenData = await tokenRes.json();
            if (tokenData.accessToken) {
              freshlyGeneratedToken = String(tokenData.accessToken);
              safeStorage.setItem('upstox_token_date', getTodayIstDateString());
              window.history.replaceState({}, document.title, window.location.pathname);
            }
          } catch {
            // Silently ignored
          }
        }

        if (!isMounted) return;
        const headers: Record<string, string> = {};
        if (freshlyGeneratedToken) {
          headers['Authorization'] = `Bearer ${freshlyGeneratedToken}`;
        }

        const [botRes, configRes, historyRes] = await Promise.allSettled([
          apiFetch('/api/bot/config', { signal: initCtrl.signal }).then((r) =>
            r.ok ? r.json() : null,
          ),
          apiFetch('/api/market/config', { headers, signal: initCtrl.signal }).then((r) =>
            r.ok ? r.json() : null,
          ),
          apiFetch('/api/history', { signal: initCtrl.signal }).then((r) =>
            r.ok ? r.json() : null,
          ),
        ]);

        if (!isMounted) return;

        if (botRes.status === 'fulfilled' && botRes.value) {
          const savedModeIsValid = (v: string | null): v is ExecutionMode => {
            return v === 'PAPER_TRADING' || v === 'UPSTOX_LIVE';
          };
          let preferredMode: ExecutionMode | null = null;
          const saved = safeStorage.getItem('aizabiz_preferred_trading_mode');
          if (saved === 'PAPER_TRADING' || savedModeIsValid(saved)) {
            preferredMode = saved as ExecutionMode;
          }
          const finalMode: ExecutionMode =
            preferredMode ||
            (botRes.value.mode === 'PAPER_TRADING' || botRes.value.mode === 'UPSTOX_LIVE'
              ? botRes.value.mode
              : 'PAPER_TRADING');
          setMode(finalMode);
          setBotConfig((prev) => ({ ...prev, ...botRes.value, mode: finalMode }));
          if (preferredMode && botRes.value.mode !== preferredMode) {
            apiFetch('/api/bot/config', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ ...botRes.value, mode: preferredMode }),
            }).catch(() => {
              /* ignore */
            });
          }
        }
        if (configRes.status === 'fulfilled' && configRes.value) {
          const cfg = configRes.value;
          if (cfg.tokenExpired) {
            cfg.accessToken = '';
          } else if (cfg.accessToken) {
            cfg.isConnected = true;
          } else if (freshlyGeneratedToken) {
            cfg.accessToken = freshlyGeneratedToken;
            cfg.isConnected = true;
          }
          setApiConfig((prev) => ({
            ...prev,
            ...cfg,
            isConnected: Boolean(cfg.accessToken || cfg.isConnected),
          }));
        }
        if (historyRes.status === 'fulfilled' && Array.isArray(historyRes.value)) {
          const parsedInitHistory = historyRes.value.map((t: Position) => ({
            ...t,
            mode: t.mode || 'PAPER_TRADING',
          }));
          if (parsedInitHistory.length > 0) {
            setTradeHistory((prev) => mergeUniqueTradeHistory(prev, parsedInitHistory));
          }
        }
      } catch (err) {
        console.warn('Initial data fetch notice:', err);
      }
    };
    fetchInitData();

    let inFlightConfigSync = false;
    let activeSyncCtrl: AbortController | null = null;
    const configSyncInterval = setInterval(async () => {
      if (!isMounted || inFlightConfigSync) return;
      inFlightConfigSync = true;
      const ctrl = new AbortController();
      activeSyncCtrl = ctrl;
      const timeoutId = setTimeout(() => ctrl.abort(), 5000);
      try {
        const res = await apiFetch('/api/market/config', {
          signal: ctrl.signal,
        });
        if (res.ok && isMounted) {
          const cfg = await res.json();
          if (cfg && typeof cfg.isConnected === 'boolean') {
            setApiConfig((prev) => {
              const nextAccessToken = cfg.accessToken || (cfg.tokenExpired ? '' : prev.accessToken);
              const nextAvailableMargin = Number(cfg.availableMargin ?? prev.availableMargin);
              const nextSettledCash =
                cfg.settledCash !== undefined ? Number(cfg.settledCash) : prev.settledCash;
              const nextDeliverySellCredit =
                cfg.deliverySellCredit !== undefined
                  ? Number(cfg.deliverySellCredit)
                  : prev.deliverySellCredit;
              const nextUsedMargin = Number(cfg.usedMargin ?? prev.usedMargin);
              const nextUtilizedMargin = Number(cfg.utilizedMargin ?? prev.utilizedMargin);
              const nextPayin = Number(cfg.payin ?? prev.payin);
              const nextPayout = Number(cfg.payout ?? prev.payout);
              const nextTotalBalance = Number(cfg.totalBalance ?? prev.totalBalance);
              const nextHoldingsCount =
                typeof cfg.holdingsCount === 'number' ? cfg.holdingsCount : prev.holdingsCount;
              const nextUserName = cfg.userName || prev.userName;
              const nextUserClientCode = cfg.userClientCode || prev.userClientCode;
              const nextTokenGeneratedAt = cfg.tokenGeneratedAt || prev.tokenGeneratedAt;
              const nextTokenExpiresAt = cfg.tokenExpiresAt || prev.tokenExpiresAt;
              const nextRedirectUri = cfg.redirectUri || prev.redirectUri;
              const nextServerOutboundIp = cfg.serverOutboundIp || prev.serverOutboundIp;
              const nextServerSecondaryIp = cfg.serverSecondaryIp || prev.serverSecondaryIp;
              const nextActualDetectedIp = cfg.actualDetectedIp || prev.actualDetectedIp;
              const nextIsFixedProxyActive =
                typeof cfg.isFixedProxyActive === 'boolean'
                  ? cfg.isFixedProxyActive
                  : prev.isFixedProxyActive;
              const nextProxyError = cfg.proxyError ?? prev.proxyError;
              const nextHasApiKey =
                typeof cfg.hasApiKey === 'boolean' ? cfg.hasApiKey : prev.hasApiKey;
              const nextHasApiSecret =
                typeof cfg.hasApiSecret === 'boolean' ? cfg.hasApiSecret : prev.hasApiSecret;
              const nextHasPin = typeof cfg.hasPin === 'boolean' ? cfg.hasPin : prev.hasPin;
              const nextHasTotpSecret =
                typeof cfg.hasTotpSecret === 'boolean' ? cfg.hasTotpSecret : prev.hasTotpSecret;
              const nextHasMobile =
                typeof cfg.hasMobile === 'boolean' ? cfg.hasMobile : prev.hasMobile;
              const nextMaskedMobile = cfg.maskedMobile ?? prev.maskedMobile;
              const nextLastDiagnostic = cfg.lastWebhookDiagnostic ?? prev.lastWebhookDiagnostic;

              if (
                prev.isConnected === cfg.isConnected &&
                prev.accessToken === nextAccessToken &&
                prev.availableMargin === nextAvailableMargin &&
                prev.settledCash === nextSettledCash &&
                prev.deliverySellCredit === nextDeliverySellCredit &&
                prev.usedMargin === nextUsedMargin &&
                prev.utilizedMargin === nextUtilizedMargin &&
                prev.payin === nextPayin &&
                prev.payout === nextPayout &&
                prev.totalBalance === nextTotalBalance &&
                prev.holdingsCount === nextHoldingsCount &&
                prev.userName === nextUserName &&
                prev.userClientCode === nextUserClientCode &&
                prev.tokenGeneratedAt === nextTokenGeneratedAt &&
                prev.tokenExpiresAt === nextTokenExpiresAt &&
                prev.redirectUri === nextRedirectUri &&
                prev.serverOutboundIp === nextServerOutboundIp &&
                prev.serverSecondaryIp === nextServerSecondaryIp &&
                prev.actualDetectedIp === nextActualDetectedIp &&
                prev.isFixedProxyActive === nextIsFixedProxyActive &&
                prev.proxyError === nextProxyError &&
                prev.hasApiKey === nextHasApiKey &&
                prev.hasApiSecret === nextHasApiSecret &&
                prev.hasPin === nextHasPin &&
                prev.hasTotpSecret === nextHasTotpSecret &&
                prev.hasMobile === nextHasMobile &&
                prev.maskedMobile === nextMaskedMobile &&
                prev.lastWebhookDiagnostic === nextLastDiagnostic
              ) {
                return prev;
              }

              return {
                ...prev,
                isConnected: cfg.isConnected,
                accessToken: nextAccessToken,
                availableMargin: nextAvailableMargin,
                settledCash: nextSettledCash,
                deliverySellCredit: nextDeliverySellCredit,
                usedMargin: nextUsedMargin,
                utilizedMargin: nextUtilizedMargin,
                payin: nextPayin,
                payout: nextPayout,
                totalBalance: nextTotalBalance,
                holdingsCount: nextHoldingsCount,
                userName: nextUserName,
                userClientCode: nextUserClientCode,
                tokenGeneratedAt: nextTokenGeneratedAt,
                tokenExpiresAt: nextTokenExpiresAt,
                redirectUri: nextRedirectUri,
                serverOutboundIp: nextServerOutboundIp,
                serverSecondaryIp: nextServerSecondaryIp,
                actualDetectedIp: nextActualDetectedIp,
                isFixedProxyActive: nextIsFixedProxyActive,
                proxyError: nextProxyError,
                hasApiKey: nextHasApiKey,
                hasApiSecret: nextHasApiSecret,
                hasPin: nextHasPin,
                hasTotpSecret: nextHasTotpSecret,
                hasMobile: nextHasMobile,
                maskedMobile: nextMaskedMobile,
                lastWebhookDiagnostic: nextLastDiagnostic,
              };
            });
          }
        }
      } catch {
        // Ignored
      } finally {
        clearTimeout(timeoutId);
        if (activeSyncCtrl === ctrl) activeSyncCtrl = null;
        inFlightConfigSync = false;
      }
    }, 6000);
    return () => {
      isMounted = false;
      initCtrl.abort();
      activeSyncCtrl?.abort();
      clearInterval(configSyncInterval);
    };
  }, [isTerminalLocked, setMode, setBotConfig, setApiConfig, setTradeHistory]);
};
