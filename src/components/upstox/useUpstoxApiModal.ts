import { useState, useRef } from 'react';
import type { UpstoxApiConfig, Language } from '../../types';
import { translations } from '../../translations';
import { useUpstoxProxyState } from './useUpstoxProxyState';
import { useUpstoxTokenActions } from './useUpstoxTokenActions';
import { useUpstoxOtpConnect } from './useUpstoxOtpConnect';
import {
  DEFAULT_API_KEY,
  DEFAULT_API_SECRET,
  getFallbackRedirectUri,
} from './upstoxOtpApi';
import type { OtpSessionBackup } from './upstoxOtpApi';
import { useUpstoxConnectionActions } from './useUpstoxConnectionActions';
import { useUpstoxAutoConnect } from './useUpstoxAutoConnect';
import { useUpstoxModalConfigSync } from './useUpstoxModalConfigSync';
import { errorMessage } from '../../utils/errors';
import { apiFetch } from '../../utils/terminalAuth';

export type { UpstoxStatusMsg } from './upstoxModalTypes';

export interface UseUpstoxApiModalParams {
  isOpen: boolean;
  onClose: () => void;
  config: UpstoxApiConfig;
  onSaveConfig: (cfg: Partial<UpstoxApiConfig>) => Promise<void>;
  language: Language;
  onRefreshPortfolio?: () => void;
}

export function useUpstoxApiModal({
  isOpen,
  onClose,
  config,
  onSaveConfig,
  language,
  onRefreshPortfolio,
}: UseUpstoxApiModalParams) {
  const t = translations[language];
  const onSaveConfigRef = useRef(onSaveConfig);
  onSaveConfigRef.current = onSaveConfig;
  const onRefreshPortfolioRef = useRef(onRefreshPortfolio);
  onRefreshPortfolioRef.current = onRefreshPortfolio;

  // Clean 2-Tab Layout: Tab 1 (Daily Token) | Tab 2 (Only OTP Input & Auto Connect)
  const [activeTab, setActiveTab] = useState<'DAILY_TOKEN' | 'API_KEYS'>(() =>
    config.accessToken && config.accessToken.length > 30 ? 'DAILY_TOKEN' : 'API_KEYS',
  );

  const [apiKey, setApiKey] = useState(config.apiKey || DEFAULT_API_KEY);
  const [apiSecret, setApiSecret] = useState(
    config.apiSecret && config.apiSecret !== '••••••••'
      ? config.apiSecret
      : config.hasApiSecret
        ? '••••••••'
        : DEFAULT_API_SECRET,
  );
  const [accessToken, setAccessToken] = useState(config.accessToken || '');
  const [redirectUri, setRedirectUri] = useState(
    config.redirectUri && config.redirectUri.trim() !== ''
      ? config.redirectUri.trim()
      : getFallbackRedirectUri(),
  );

  // Mobile number input (only entered to update; existing number stays on server)
  const [savedMobile, setSavedMobile] = useState('');

  // Single OTP / Code input in Tab 2
  const [otpInput, setOtpInput] = useState('');
  const [otpRequested, setOtpRequested] = useState(false);
  const [otpSessionBackup, setOtpSessionBackup] = useState<OtpSessionBackup | null>(null);
  const [showKeySettings, setShowKeySettings] = useState(false);

  // TOTP Secret for Automated Morning Login (entered once and stored only on server)
  const [totpSecretInput, setTotpSecretInput] = useState('');
  const [testingAutoLogin, setTestingAutoLogin] = useState(false);

  const [loading, setLoading] = useState(false);
  const [liveHoldingsCount, setLiveHoldingsCount] = useState<number | null>(
    typeof config.holdingsCount === 'number' ? config.holdingsCount : null,
  );

  const [statusMsg, setStatusMsg] = useState<{
    type: 'success' | 'error' | 'info';
    text: string;
  } | null>(null);

  const {
    proxyUrlInput,
    setProxyUrlInput,
    isFixedProxyActive,
    setIsFixedProxyActive,
    isTestingProxy,
    showProxyConfig,
    setShowProxyConfig,
    containerIp,
    setContainerIp,
    proxyError,
    setProxyError,
    handleSaveProxy,
  } = useUpstoxProxyState(config, setStatusMsg);

  const { v3Loading, handleClearToken, handleRequestTokenV3, handleSaveRedirectUri } =
    useUpstoxTokenActions({
      language,
      apiKey,
      apiSecret,
      redirectUri,
      defaultApiKey: DEFAULT_API_KEY,
      defaultApiSecret: DEFAULT_API_SECRET,
      getFallbackRedirectUri,
      setAccessToken,
      setStatusMsg,
      onSaveConfig,
    });

  useUpstoxModalConfigSync({
    isOpen,
    config,
    defaultApiKey: DEFAULT_API_KEY,
    defaultApiSecret: DEFAULT_API_SECRET,
    getFallbackRedirectUri,
    setApiKey,
    setApiSecret,
    setAccessToken,
    setActiveTab,
    setRedirectUri,
    setStatusMsg,
    setIsFixedProxyActive,
    setProxyUrlInput,
    setContainerIp,
    setProxyError,
    setSavedMobile,
    setLiveHoldingsCount,
    onSaveConfig,
  });

  useUpstoxAutoConnect({
    isOpen,
    config,
    language,
    onSaveConfig,
    onRefreshPortfolio,
    setAccessToken,
    setLiveHoldingsCount,
    setStatusMsg,
  });

  const { checkingStatus, validating, handleCheckLiveConnection, handleDailyTokenSubmit } =
    useUpstoxConnectionActions({
      language,
      accessToken,
      setAccessToken,
      config,
      setStatusMsg,
      setIsFixedProxyActive,
      setProxyError,
      setContainerIp,
      setLiveHoldingsCount,
      onSaveConfig,
      onRefreshPortfolio,
    });
  const { handleForceSendSmsOtp, handleOtpOrAutoConnect } = useUpstoxOtpConnect({
    isOpen,
    isConnected: config.isConnected,
    hasMobile: config.hasMobile,
    hasTotpSecret: config.hasTotpSecret,
    hasPin: config.hasPin,
    maskedMobile: config.maskedMobile,
    language,
    apiKey,
    apiSecret,
    redirectUri,
    savedMobile,
    otpInput,
    otpRequested,
    otpSessionBackup,
    setAccessToken,
    setOtpInput,
    setOtpRequested,
    setOtpSessionBackup,
    setSavedMobile,
    setLoading,
    setStatusMsg,
    onSaveConfig,
    onRefreshPortfolio,
  });

  const handleSaveTotpSecret = async () => {
    const clean = totpSecretInput.trim().replace(/\s+/g, '').toUpperCase();
    if (!clean || clean.length < 8) {
      setStatusMsg({
        type: 'error',
        text:
          language === 'ml'
            ? 'ദയവായി സാധുവായ Upstox TOTP Secret Key നൽകുക (Upstox Reset TOTP പേജിലെ Copy Key).'
            : 'Please enter a valid Upstox TOTP Secret Key (Copy Key from Upstox Reset TOTP page).',
      });
      return;
    }
    setLoading(true);
    setStatusMsg(null);
    try {
      const res = await apiFetch('/api/market/save-totp-secret', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ totpSecret: clean }),
      });
      const data = await res.json();
      if (res.ok && data.success && data.accessToken) {
        try {
          localStorage.removeItem('upstox_totp_secret');
          localStorage.removeItem('upstox_daily_token');
        } catch {
          /* ignored */
        }
        setTotpSecretInput('');
        setAccessToken(data.accessToken);
        await onSaveConfigRef.current({
          accessToken: data.accessToken,
          isConnected: true,
          hasTotpSecret: true,
          userName: data.userName || config.userName,
          userClientCode: data.userClientCode || config.userClientCode,
        });
        setStatusMsg({
          type: 'success',
          text:
            data.message ||
            (language === 'ml'
              ? '🚀 TOTP Secret Key വിജയകരമായി സേവ് ചെയ്തു! ലൈവ് ടോക്കൺ ലഭ്യമായി, ഇനി എല്ലാ ദിവസവും രാവിലെ 9:00 മണിക്ക് തനിയെ ലോഗിൻ ആകും!'
              : '🚀 TOTP Secret Key saved! Daily auto-login at 9:00 AM IST activated.'),
        });
        if (onRefreshPortfolioRef.current) {
          onRefreshPortfolioRef.current();
        }
      } else {
        setStatusMsg({
          type: 'error',
          text:
            data.error ||
            (language === 'ml'
              ? 'TOTP Secret Key പരിശോധന പരാജയപ്പെട്ടു'
              : 'TOTP Secret verification failed'),
        });
      }
    } catch (err: unknown) {
      setStatusMsg({
        type: 'error',
        text: errorMessage(err) || 'Network error while saving TOTP Secret',
      });
    } finally {
      setLoading(false);
    }
  };

  const handleTestAutoLogin = async () => {
    setTestingAutoLogin(true);
    setStatusMsg(null);
    try {
      const res = await apiFetch('/api/market/fully-auto-login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const data = await res.json();
      if (res.ok && data.success && data.accessToken) {
        setAccessToken(data.accessToken);
        await onSaveConfigRef.current({
          accessToken: data.accessToken,
          isConnected: true,
          userName: data.userName || config.userName,
          userClientCode: data.userClientCode || config.userClientCode,
        });
        setStatusMsg({
          type: 'success',
          text:
            data.message ||
            (language === 'ml'
              ? '🚀 100% ഓട്ടോമാറ്റിക് ലോഗിൻ വിജയകരമായി! ലൈവ് ടോക്കൺ റെഡിയാണ്.'
              : '🚀 Automated Upstox Login Successful! Live Token Ready.'),
        });
        if (onRefreshPortfolioRef.current) {
          onRefreshPortfolioRef.current();
        }
      } else {
        setStatusMsg({
          type: 'error',
          text:
            data.error ||
            (language === 'ml' ? 'ഓട്ടോമാറ്റിക് ലോഗിൻ പരാജയപ്പെട്ടു' : 'Auto login failed'),
        });
      }
    } catch (err: unknown) {
      setStatusMsg({
        type: 'error',
        text: errorMessage(err) || 'Auto login error',
      });
    } finally {
      setTestingAutoLogin(false);
    }
  };

  return {
    t,
    activeTab,
    setActiveTab,
    apiKey,
    setApiKey,
    apiSecret,
    setApiSecret,
    accessToken,
    setAccessToken,
    redirectUri,
    setRedirectUri,
    savedMobile,
    setSavedMobile,
    otpInput,
    setOtpInput,
    otpRequested,
    showKeySettings,
    setShowKeySettings,
    loading,
    validating,
    checkingStatus,
    v3Loading,
    proxyUrlInput,
    setProxyUrlInput,
    isFixedProxyActive,
    isTestingProxy,
    showProxyConfig,
    setShowProxyConfig,
    containerIp,
    proxyError,
    liveHoldingsCount,
    statusMsg,
    setStatusMsg,
    handleSaveProxy,
    handleCheckLiveConnection,
    handleDailyTokenSubmit,
    handleForceSendSmsOtp,
    handleOtpOrAutoConnect,
    handleClearToken,
    handleRequestTokenV3,
    handleSaveRedirectUri,
    getFallbackRedirectUri,
    DEFAULT_API_KEY,
    isOpen,
    onClose,
    config,
    language,
    totpSecretInput,
    setTotpSecretInput,
    handleSaveTotpSecret,
    testingAutoLogin,
    handleTestAutoLogin,
  };
}
