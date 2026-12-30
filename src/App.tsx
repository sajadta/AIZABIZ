import React, { useState, useEffect, useRef } from 'react';
import type { BotConfig, BotLog, Language, TradingSignal } from './types';
import { getStandardIndexLotSize } from './utils/quotes';
import { useBackendBotSync } from './hooks/useBackendBotSync';
import { useTradingActions } from './hooks/useTradingActions';
import { useOrderPlacement } from './hooks/useOrderPlacement';
import { useTradingDataFetchers } from './hooks/useTradingDataFetchers';
import { useGeminiAnalysis } from './hooks/useGeminiAnalysis';
import { useSignalExecution } from './hooks/useSignalExecution';
import { useAppBootstrap } from './hooks/useAppBootstrap';
import { useLivePositionMarks } from './hooks/useLivePositionMarks';
import { translations } from './translations';
import { useAccountMetrics } from './hooks/useAccountMetrics';
import { usePriceAlerts } from './hooks/usePriceAlerts';
import { usePositionAlerts } from './hooks/usePositionAlerts';
import { useMarketSessionClock } from './hooks/useMarketSessionClock';
import { useAppUiState } from './hooks/useAppUiState';
import { useAppShellActions } from './hooks/useAppShellActions';
import { useTradingState } from './hooks/useTradingState';
import { useAppChartFocus } from './hooks/useAppChartFocus';
import { useAppDataSync } from './hooks/useAppDataSync';
import { useAppMarketFeeds } from './hooks/useAppMarketFeeds';
import { AppShell } from './components/app/AppShell';
import { AppChrome } from './components/app/AppChrome';
import { AppWorkspace } from './components/app/AppWorkspace';
import { AppOverlays } from './components/app/AppOverlays';
import { MasterPinLockModal } from './components/MasterPinLockModal';
import { triggerAlertEvent } from './utils/soundAlerts';
import {
  apiFetch,
  clearTerminalSessionToken,
  onTerminalAuthLocked,
  restoreTerminalSessionToken,
} from './utils/terminalAuth';

import { DEFAULT_BOT_CONFIG } from './data/defaultBotConfig';

interface UnlockedTradingTerminalProps {
  language: Language;
  setLanguage: React.Dispatch<React.SetStateAction<Language>>;
  isTerminalLocked: boolean;
  setIsTerminalLocked: React.Dispatch<React.SetStateAction<boolean>>;
}

const UnlockedTradingTerminal: React.FC<UnlockedTradingTerminalProps> = ({
  language,
  setLanguage,
  isTerminalLocked,
  setIsTerminalLocked,
}) => {
  const {
    activeTab,
    setActiveTab,
    mode,
    setMode,
    soundEnabled,
    setSoundEnabled,
    isWsConnected,
    setIsWsConnected,
    lightingBanner,
    setLightingBanner,
    selectedSymbol,
    setSelectedSymbol,
    selectedInstrumentKey,
    setSelectedInstrumentKey,
    chartTradeContext,
    setChartTradeContext,
    ipCopiedNotice,
    setIpCopiedNotice,
    dismissedIpWarning,
    setDismissedIpWarning,
    chartInterval,
    setChartInterval,
    aiLoading,
    setAiLoading,
    priceAlerts,
    setPriceAlerts,
    isOrderModalOpen,
    setIsOrderModalOpen,
    orderModalData,
    setOrderModalData,
    isApiModalOpen,
    setIsApiModalOpen,
    isAlertsModalOpen,
    setIsAlertsModalOpen,
    isAndroidModalOpen,
    setIsAndroidModalOpen,
    isOnboardingOpen,
    setIsOnboardingOpen,
    isResetConfirmOpen,
    setIsResetConfirmOpen,
    isEquityExitConfirmOpen,
    setIsEquityExitConfirmOpen,
  } = useAppUiState();

  const marketSession = useMarketSessionClock({ soundEnabled, setLightingBanner });

  const {
    quotes,
    setQuotes,
    candles,
    setCandles,
    activeSignal,
    setActiveSignal,
    positions,
    setPositions,
    orders,
    setOrders,
    holdings,
    setHoldings,
    tradeHistory,
    setTradeHistory,
    optionChainData,
    setOptionChainData,
    optionChainLoading,
    setOptionChainLoading,
    geminiAnalysis,
    setGeminiAnalysis,
    apiConfig,
    setApiConfig,
  } = useTradingState();

  // Bot state
  const [botConfig, setBotConfig] = useState<BotConfig>(DEFAULT_BOT_CONFIG);

  const { handleModeChange, handleToggleBot } = useAppShellActions({
    setMode,
    setBotConfig,
  });
  const [botLogs, setBotLogs] = useState<BotLog[]>([]);
  const [signals, setSignals] = useState<TradingSignal[]>([]);

  const livePositionsInFlightRef = useRef<Promise<void> | null>(null);
  const lastLivePositionsAtRef = useRef<number>(0);

  // Load configuration from API on mount & auto-restore saved Upstox daily token
  useAppBootstrap({ isTerminalLocked, setMode, setBotConfig, setApiConfig, setTradeHistory });

  const handleLockTerminal = () => {
    apiFetch('/api/auth/lock', { method: 'POST' }).catch(() => {
      /* ignore */
    });
    clearTerminalSessionToken();
    setApiConfig((prev) => ({ ...prev, accessToken: '' }));
    setIsTerminalLocked(true);
  };

  // Live quotes, candles and chart-tick synchronization (see useAppMarketFeeds)
  const { currentQuote } = useAppMarketFeeds({
    accessToken: apiConfig.accessToken,
    selectedSymbol,
    selectedInstrumentKey,
    chartInterval,
    chartTradeContext,
    quotes,
    candles,
    positions,
    setQuotes,
    setIsWsConnected,
    setCandles,
    setChartTradeContext,
  });

  // Fetch or Compute Gemini AI Market Analysis (see useGeminiAnalysis)
  const { handleFetchGeminiAnalysis } = useGeminiAnalysis({
    currentQuote,
    candles,
    optionChainData,
    mode,
    botConfig,
    apiConfig,
    chartInterval,
    soundEnabled,
    setAiLoading,
    setActiveSignal,
    setSignals,
    setGeminiAnalysis,
  });

  const { fetchOptionChain, fetchHoldings, fetchHistory, fetchLivePositions } =
    useTradingDataFetchers({
      accessToken: apiConfig.accessToken,
      isConnected: apiConfig.isConnected,
      mode,
      selectedSymbol,
      livePositionsInFlightRef,
      lastLivePositionsAtRef,
      setOptionChainLoading,
      setOptionChainData,
      setHoldings,
      setPositions,
      setOrders,
      setTradeHistory,
    });

  useAppDataSync({
    activeTab,
    selectedSymbol,
    isConnected: apiConfig.isConnected,
    accessToken: apiConfig.accessToken,
    geminiAnalysis,
    aiLoading,
    fetchOptionChain,
    fetchHoldings,
    fetchLivePositions,
    handleFetchGeminiAnalysis,
  });

  // Square-off, paper reset and brokerage-sync actions (see useTradingActions)
  const {
    handleSquareOffPosition,
    handleSquareOffAll,
    handleSquareOffEquityOnly,
    confirmSquareOffEquityOnly,
    handleSyncHistoryBrokerage,
    handleResetPaperAccount,
    confirmResetPaperAccount,
  } = useTradingActions({
    positions,
    mode,
    accessToken: apiConfig.accessToken,
    language,
    soundEnabled,
    setPositions,
    setOrders,
    setTradeHistory,
    setBotLogs,
    setLightingBanner,
    setIsResetConfirmOpen,
    setIsEquityExitConfirmOpen,
    fetchHistory,
  });

  // Order placement (see useOrderPlacement)
  const { handlePlaceOrder } = useOrderPlacement({
    mode,
    accessToken: apiConfig.accessToken || '',
    quotes,
    holdings,
    positions,
    soundEnabled,
    setOrders,
    setPositions,
    setBotLogs,
    setIsOrderModalOpen,
    squareOffPosition: handleSquareOffPosition,
    fetchHoldings,
    fetchLivePositions,
  });

  // Dedicated Option Premium & Instrument Chart Handler (see useAppChartFocus)
  const handleViewChart = useAppChartFocus({
    quotes,
    setSelectedSymbol,
    setSelectedInstrumentKey,
    setChartTradeContext,
    setActiveTab,
  });

  // Accurate PnL Calculation: Separate Today's Trading P&L vs Total Cumulative P&L
  const {
    totalNetMtm,
    modeTradeHistory,
    modeOrders,
    todayProfit,
    totalCumulativeProfit,
    paperAccountBalance,
  } = useAccountMetrics({
    positions,
    tradeHistory,
    orders,
    mode,
    initialCapital: botConfig.paperInitialCapital ?? 100000,
    paperBalanceResetAt: botConfig.paperBalanceResetAt ?? 0,
  });

  // Execute signal directly with live Upstox lot size and account capital affordability check
  const { handleExecuteSignal } = useSignalExecution({
    mode,
    accessToken: apiConfig.accessToken,
    availableMargin: apiConfig.availableMargin,
    maxCapitalPerTrade: botConfig.maxCapitalPerTrade,
    paperAccountBalance,
    setBotLogs,
    handlePlaceOrder,
  });

  // Price alert handlers
  const { handleAddAlert, handleRemoveAlert } = usePriceAlerts({
    quotes,
    priceAlerts,
    soundEnabled,
    setPriceAlerts,
  });

  // 1. Live update of open positions & price alerts on quotes tick
  useLivePositionMarks({ quotes, optionChainData, setPositions });

  // 2. Real-Time Backend Algo Bot Sync Loop (see useBackendBotSync)
  useBackendBotSync({
    isTerminalLocked,
    accessToken: apiConfig.accessToken,
    selectedSymbol,
    lastLivePositionsAtRef,
    fetchLivePositions,
    setBotLogs,
    setSignals,
    setActiveSignal,
  });

  // 5. Multi-Tier Audio & Visual Lighting Alert Monitor for Positions & Holdings
  usePositionAlerts({ positions, holdings, soundEnabled, setLightingBanner });

  // Auto-dismiss lighting alert banner after 8 seconds
  useEffect(() => {
    if (!lightingBanner) return;
    const tId = setTimeout(() => setLightingBanner(null), 8000);
    return () => clearTimeout(tId);
  }, [lightingBanner, setLightingBanner]);

  const t = translations[language];
  return (
    <AppShell>
      <AppChrome
        header={{
          isWsConnected,
          mode,
          language,
          setLanguage,
          soundEnabled,
          setSoundEnabled,
          apiConfig,
          activePositionsCount: positions.length,
          onSquareOffAll: handleSquareOffAll,
          totalPnL: totalNetMtm,
          dailyProfit: todayProfit,
          cumulativeProfit: totalCumulativeProfit,
          virtualCapital: paperAccountBalance,
          onResetPaperAccount: handleResetPaperAccount,
          botEnabled: botConfig.enabled,
        }}
        onModeChange={handleModeChange}
        onOpenApiSettings={() => setIsApiModalOpen(true)}
        onOpenAndroidModal={() => setIsAndroidModalOpen(true)}
        onOpenAlerts={() => setIsAlertsModalOpen(true)}
        onToggleBot={handleToggleBot}
        onLockTerminal={handleLockTerminal}
        onOpenApiModal={() => setIsApiModalOpen(true)}
        topSections={{
          apiConfig,
          language,
          lightingBanner,
          setLightingBanner,
          triggerAlertEvent,
          marketSession,
        }}
        tickerBar={{
          quotes,
          selectedSymbol,
          onSelectSymbol: (sym: string, key?: string) => {
            setSelectedSymbol(sym);
            if (key) setSelectedInstrumentKey(key);
          },
        }}
        inspection={{ botLogs, language }}
        ipNotice={{
          botLogs,
          dismissedIpWarning,
          ipCopiedNotice,
          language,
          setDismissedIpWarning,
          setIpCopiedNotice,
          serverSecondaryIp: apiConfig.actualDetectedIp || apiConfig.serverSecondaryIp,
        }}
      />

      {/* 3. MAIN WORKSPACE */}
      <AppWorkspace
        quotes={quotes}
        selectedSymbol={selectedSymbol}
        selectedInstrumentKey={selectedInstrumentKey}
        setSelectedSymbol={setSelectedSymbol}
        setSelectedInstrumentKey={setSelectedInstrumentKey}
        language={language}
        setOrderModalData={setOrderModalData}
        setIsOrderModalOpen={setIsOrderModalOpen}
        priceAlerts={priceAlerts}
        handleAddAlert={handleAddAlert}
        handleRemoveAlert={handleRemoveAlert}
        desktopNav={{
          t,
          activeTab,
          setActiveTab,
          botConfig,
          currentQuote,
          holdings,
          positions,
          selectedSymbol,
          language,
        }}
        tabContent={{
          activeTab,
          setActiveTab,
          currentQuote,
          chartTradeContext,
          setChartTradeContext,
          candles,
          chartInterval,
          setChartInterval,
          activeSignal,
          optionChainData,
          getStandardIndexLotSize,
          handleFetchGeminiAnalysis,
          aiLoading,
          botConfig,
          setBotConfig,
          setMode,
          botLogs,
          signals,
          handleExecuteSignal,
          handleViewChart,
          handleSquareOffPosition,
          handleSquareOffAll,
          onSquareOffEquityOnly: handleSquareOffEquityOnly,
          positions,
          holdings,
          totalNetMtm,
          fetchHoldings,
          apiConfig,
          setIsApiModalOpen,
          handleSyncHistoryBrokerage,
          optionChainLoading,
          fetchOptionChain,
          modeOrders,
          modeTradeHistory,
          geminiAnalysis,
        }}
      />

      <AppOverlays
        mobileNav={{ activeTab, setActiveTab, botConfig, positions, language }}
        modals={{
          isOrderModalOpen,
          setIsOrderModalOpen,
          orderModalData,
          apiConfig,
          botConfig,
          setBotConfig,
          mode,
          handlePlaceOrder,
          language,
          isApiModalOpen,
          setIsApiModalOpen,
          fetchHoldings,
          fetchLivePositions,
          setApiConfig,
          isAlertsModalOpen,
          priceAlerts,
          setIsAlertsModalOpen,
          handleAddAlert,
          handleRemoveAlert,
          isAndroidModalOpen,
          setIsAndroidModalOpen,
          isOnboardingOpen,
          setIsOnboardingOpen,
          isTerminalLocked,
          setIsTerminalLocked,
          paperAccountBalance,
        }}
        confirmDialogs={{
          language,
          isResetConfirmOpen,
          setIsResetConfirmOpen,
          confirmResetPaperAccount,
          isEquityExitConfirmOpen,
          setIsEquityExitConfirmOpen,
          confirmSquareOffEquityOnly,
        }}
      />
    </AppShell>
  );
};

type TerminalAuthState = 'CHECKING' | 'LOCKED' | 'UNLOCKED';

export const App: React.FC = () => {
  const [language, setLanguage] = useState<Language>('ml');
  const [authState, setAuthState] = useState<TerminalAuthState>(() => {
    const saved = restoreTerminalSessionToken();
    return saved ? 'CHECKING' : 'LOCKED';
  });

  useEffect(() => {
    const unsubscribe = onTerminalAuthLocked(() => {
      setAuthState('LOCKED');
    });
    return unsubscribe;
  }, []);

  useEffect(() => {
    if (authState !== 'CHECKING') return;
    let active = true;

    const verifySavedSession = async () => {
      const token = restoreTerminalSessionToken();
      if (!token) {
        if (active) setAuthState('LOCKED');
        return;
      }

      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          const res = await apiFetch('/api/auth/status');
          if (!res.ok) {
            throw new Error(`HTTP ${res.status}`);
          }
          const data = await res.json();
          if (!active) return;
          if (data && data.locked === false) {
            setAuthState('UNLOCKED');
          } else {
            clearTerminalSessionToken();
            setAuthState('LOCKED');
          }
          return;
        } catch {
          if (attempt === 0) {
            await new Promise((resolve) => setTimeout(resolve, 600));
          }
        }
      }

      if (active) {
        clearTerminalSessionToken();
        setAuthState('LOCKED');
      }
    };

    void verifySavedSession();
    return () => {
      active = false;
    };
  }, [authState]);

  if (authState === 'CHECKING') {
    return (
      <AppShell>
        <div className="min-h-screen flex items-center justify-center p-6">
          <div className="bg-[#0a0e1a] border border-slate-800 rounded-2xl px-6 py-5 text-center space-y-2 shadow-2xl">
            <div className="w-8 h-8 mx-auto rounded-full border-2 border-emerald-400 border-t-transparent animate-spin" />
            <p className="text-sm font-bold text-slate-200">
              {language === 'ml'
                ? 'സുരക്ഷാ പരിശോധന നടക്കുന്നു...'
                : 'Verifying device session...'}
            </p>
          </div>
        </div>
      </AppShell>
    );
  }

  if (authState === 'LOCKED') {
    return (
      <AppShell>
        <MasterPinLockModal
          isLocked
          onUnlock={() => setAuthState('UNLOCKED')}
          language={language}
          onToggleLanguage={() => setLanguage((prev) => (prev === 'ml' ? 'en' : 'ml'))}
        />
      </AppShell>
    );
  }

  return (
    <UnlockedTradingTerminal
      language={language}
      setLanguage={setLanguage}
      isTerminalLocked={false}
      setIsTerminalLocked={(nextLocked) => {
        const resolved =
          typeof nextLocked === 'function' ? nextLocked(false) : Boolean(nextLocked);
        setAuthState(resolved ? 'LOCKED' : 'UNLOCKED');
      }}
    />
  );
};

export default App;
