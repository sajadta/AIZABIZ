// SMS-OTP & Auto-Login connect flow: automatic TOTP/SMS-OTP initiation plus
// 6-digit OTP/auth-code verification handlers used by the Upstox modal.
import { useCallback, useEffect, useRef } from 'react';
import type { Language, UpstoxApiConfig } from '../../types';
import {
  DEFAULT_API_KEY,
  DEFAULT_API_SECRET,
  DEFAULT_MOBILE,
  cleanMobile,
  clearOtpSessionBackup,
  createOtpPoster,
  getFallbackRedirectUri,
  persistAccessToken,
  persistOtpSessionBackup,
  persistSavedMobile,
  readOtpSessionBackup,
} from './upstoxOtpApi';
import type { OtpSessionBackup } from './upstoxOtpApi';
import { errorMessage } from '../../utils/errors';
import { apiFetch } from '../../utils/terminalAuth';

export interface UpstoxOtpConnectParams {
  isOpen?: boolean;
  isConnected?: boolean;
  hasMobile?: boolean;
  hasTotpSecret?: boolean;
  hasPin?: boolean;
  maskedMobile?: string;
  language: Language;
  apiKey: string;
  apiSecret: string;
  redirectUri: string;
  savedMobile: string;
  otpInput: string;
  otpRequested: boolean;
  otpSessionBackup: OtpSessionBackup | null;
  setAccessToken: (token: string) => void;
  setOtpInput: (value: string) => void;
  setOtpRequested: (value: boolean) => void;
  setOtpSessionBackup: (value: OtpSessionBackup | null) => void;
  setSavedMobile: (value: string) => void;
  setLoading: (value: boolean) => void;
  setStatusMsg: (msg: { type: 'success' | 'error' | 'info'; text: string } | null) => void;
  onSaveConfig: (cfg: Partial<UpstoxApiConfig>) => Promise<void>;
  onRefreshPortfolio?: () => void;
}

export function useUpstoxOtpConnect({
  isOpen,
  isConnected,
  hasMobile,
  hasTotpSecret,
  hasPin,
  maskedMobile,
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
}: UpstoxOtpConnectParams) {
  const postWithAutoRetryAndRelay = createOtpPoster(language);
  const autoTriggeredForOpenRef = useRef(false);

  const resolvedKey = () => (apiKey || DEFAULT_API_KEY).trim();
  const resolvedUri = () => (redirectUri || getFallbackRedirectUri()).trim();
  const resolvedSecret = () => (apiSecret && apiSecret !== '••••••••' ? apiSecret : DEFAULT_API_SECRET);

  const requestSmsOtp = useCallback(
    async (mobile: string) =>
      postWithAutoRetryAndRelay('/api/market/send-sms-otp', {
        mobile,
        apiKey: (apiKey || DEFAULT_API_KEY).trim(),
        apiSecret: apiSecret && apiSecret !== '••••••••' ? apiSecret : DEFAULT_API_SECRET,
        redirectUri: (redirectUri || getFallbackRedirectUri()).trim(),
        pin: '',
      }),
    [postWithAutoRetryAndRelay, apiKey, apiSecret, redirectUri],
  );

  const storeSessionBackup = useCallback(
    (backup: OtpSessionBackup | null | undefined) => {
      if (!backup) return;
      setOtpSessionBackup(backup);
      persistOtpSessionBackup(backup);
    },
    [setOtpSessionBackup],
  );

  const connectWithToken = useCallback(
    async (payload: {
      accessToken: string;
      userName: string;
      userClientCode: string;
      message: string;
    }) => {
      setAccessToken(payload.accessToken);
      setOtpInput('');
      setOtpRequested(false);
      setOtpSessionBackup(null);
      clearOtpSessionBackup();
      persistAccessToken(payload.accessToken);
      await onSaveConfig({
        accessToken: payload.accessToken,
        isConnected: true,
        userName: payload.userName,
        userClientCode: payload.userClientCode,
        todayTokenValid: true,
      });
      if (onRefreshPortfolio) onRefreshPortfolio();
      setStatusMsg({ type: 'success', text: payload.message });
    },
    [
      setAccessToken,
      setOtpInput,
      setOtpRequested,
      setOtpSessionBackup,
      onSaveConfig,
      onRefreshPortfolio,
      setStatusMsg,
    ],
  );

  // Dedicated 1-click SMS OTP sender (works with either entered mobile or server-stored mobile)
  const handleForceSendSmsOtp = useCallback(async () => {
    setLoading(true);
    setStatusMsg(null);
    const mobile = cleanMobile(savedMobile || DEFAULT_MOBILE);

    try {
      const { ok, data: otpData } = await requestSmsOtp(mobile);
      if (ok && otpData.success) {
        setOtpRequested(true);
        storeSessionBackup(otpData.sessionBackup);
        const maskedLabel =
          maskedMobile ||
          (mobile.length === 10 ? `${mobile.slice(0, 2)}******${mobile.slice(-2)}` : 'saved mobile');
        setStatusMsg({
          type: 'success',
          text:
            otpData.message ||
            (language === 'ml'
              ? `📲 നിങ്ങളുടെ ഫോണിലേക്ക് (${maskedLabel}) പുതിയ 6-അക്ക Upstox SMS OTP ഓട്ടോമാറ്റിക്കായി അയച്ചിട്ടുണ്ട്! ആ OTP താഴെ നൽകി കണക്റ്റ് ചെയ്യുക!`
              : `📲 Fresh 6-digit SMS OTP automatically sent to ${maskedLabel}! Enter the OTP below and connect!`),
        });
      } else {
        throw new Error(otpData?.error || 'Failed to send SMS OTP');
      }
    } catch (err) {
      setStatusMsg({
        type: 'error',
        text: errorMessage(err) || 'Connection failed',
      });
    } finally {
      setLoading(false);
    }
  }, [savedMobile, maskedMobile, language, setLoading, setStatusMsg, setOtpRequested, requestSmsOtp, storeSessionBackup]);

  // Auto-trigger full TOTP auto-login OR SMS OTP when modal opens if disconnected & credentials are saved
  useEffect(() => {
    if (!isOpen) {
      autoTriggeredForOpenRef.current = false;
      return;
    }
    if (isConnected || autoTriggeredForOpenRef.current) return;

    const canAutoTotp = Boolean(hasTotpSecret && hasPin);
    const canAutoSmsOtp = Boolean((hasMobile || savedMobile.length === 10) && !otpRequested);

    if (!canAutoTotp && !canAutoSmsOtp) return;
    autoTriggeredForOpenRef.current = true;

    if (canAutoTotp) {
      let active = true;
      (async () => {
        setLoading(true);
        try {
          const res = await apiFetch('/api/market/fully-auto-login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
          });
          const data = await res.json().catch(() => ({}));
          if (!active) return;
          if (res.ok && data?.success && data?.accessToken) {
            await connectWithToken({
              accessToken: data.accessToken,
              userName: data.userName || '',
              userClientCode: data.userClientCode || '',
              message:
                data.message ||
                (language === 'ml'
                  ? '🚀 100% ഓട്ടോമാറ്റിക് Upstox ലോഗിൻ വിജയകരമായി! ലൈവ് ടോക്കൺ ആക്റ്റീവ് ആയി.'
                  : '🚀 100% Automated Upstox Login Successful! Live Token Ready.'),
            });
            return;
          }
          // If auto-login started an SMS OTP session as fallback or returned UDAPI1325, inform clearly
          if (data?.error) {
            setStatusMsg({ type: 'error', text: String(data.error) });
          }
        } catch {
          /* ignore */
        } finally {
          if (active) setLoading(false);
        }
      })();
      return () => {
        active = false;
      };
    }

    if (canAutoSmsOtp) {
      void handleForceSendSmsOtp();
    }
  }, [
    isOpen,
    isConnected,
    hasTotpSecret,
    hasPin,
    hasMobile,
    savedMobile,
    otpRequested,
    language,
    setLoading,
    setStatusMsg,
    connectWithToken,
    handleForceSendSmsOtp,
  ]);

  // Tab 2: Single automatic handler for:
  // 1) Auto-sending the SMS OTP using the saved/server mobile number or running full TOTP auto-login
  // 2) Verifying the 6-digit OTP -> submitting PIN -> generating the access token
  const handleOtpOrAutoConnect = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setLoading(true);
    setStatusMsg(null);

    const trimmedInput = otpInput.trim();
    const digitsOnly = trimmedInput.replace(/\D+/g, '');

    try {
      // CASE A: User typed their 10-digit mobile number (one-time setup):
      // save it permanently on server and immediately send an SMS OTP.
      if (/^[6-9]\d{9}$/.test(digitsOnly)) {
        setSavedMobile(digitsOnly);
        persistSavedMobile(digitsOnly);

        const { ok, data: otpData } = await requestSmsOtp(digitsOnly);
        if (ok && otpData.success) {
          setOtpInput('');
          setOtpRequested(true);
          storeSessionBackup(otpData.sessionBackup);
          setStatusMsg({
            type: 'success',
            text:
              otpData.message ||
              (language === 'ml'
                ? `📲 മൊബൈൽ നമ്പർ സ്ഥിരമായി സേവ് ചെയ്തു! നിങ്ങളുടെ ഫോണിലേക്ക് 6-അക്ക SMS OTP അയച്ചിട്ടുണ്ട് — ആ OTP മാത്രം താഴെ നൽകി കണക്റ്റ് ചെയ്യുക!`
                : '📲 Mobile saved! 6-digit SMS OTP sent to your phone — enter the OTP below and connect!'),
          });
        } else {
          throw new Error(otpData?.error || 'Failed to send SMS OTP');
        }
        setLoading(false);
        return;
      }

      // CASE B: User entered the 6-digit OTP -> verify OTP, auto-submit PIN, generate token.
      if (/^\d{6}$/.test(digitsOnly)) {
        const backupToUse = otpSessionBackup || readOtpSessionBackup();
        const { ok, data } = await postWithAutoRetryAndRelay('/api/market/totp-login', {
          totp: digitsOnly,
          pin: '',
          mobile: savedMobile || DEFAULT_MOBILE,
          apiKey: resolvedKey(),
          apiSecret: resolvedSecret(),
          sessionBackup: backupToUse,
        });
        if (ok && data.success && data.accessToken) {
          await connectWithToken({
            accessToken: data.accessToken,
            userName: data.userName || '',
            userClientCode: data.userClientCode || '',
            message:
              data.message ||
              (language === 'ml'
                ? '🎉 OTP പരിശോധിച്ചു, PIN ഓട്ടോമാറ്റിക്കായി നൽകി, പുതിയ ടോക്കൺ ജനറേറ്റ് ചെയ്ത് അക്കൗണ്ട് ലൈവ് ആയി കണക്റ്റായി!'
                : '🎉 OTP Verified, PIN auto-submitted, and Upstox account connected live!'),
          });
          setLoading(false);
          return;
        }
        throw new Error(data?.error || 'OTP verification failed');
      }

      // CASE C: User pasted a redirected URL or auth code.
      if (trimmedInput.length > 6) {
        const { ok, data } = await postWithAutoRetryAndRelay('/api/market/token', {
          code: trimmedInput,
          apiKey: resolvedKey(),
          apiSecret: resolvedSecret(),
          redirectUri: resolvedUri(),
        });
        if (ok && data.accessToken) {
          await connectWithToken({
            accessToken: data.accessToken,
            userName: data.user_name || '',
            userClientCode: data.user_id || '',
            message:
              language === 'ml'
                ? '🎉 പുതിയ Access Token ജനറേറ്റ് ചെയ്ത് ലൈവ് ആയി കണക്റ്റായി!'
                : '🎉 Access Token generated and connected live!',
          });
          setLoading(false);
          return;
        }
        throw new Error(data?.error || 'Invalid code');
      }

      // CASE D: OTP box is empty -> try full TOTP+PIN auto-login first if configured, else request SMS OTP.
      if (hasTotpSecret && hasPin) {
        const res = await apiFetch('/api/market/fully-auto-login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
        });
        const autoData = await res.json().catch(() => ({}));
        if (res.ok && autoData?.success && autoData?.accessToken) {
          await connectWithToken({
            accessToken: autoData.accessToken,
            userName: autoData.userName || '',
            userClientCode: autoData.userClientCode || '',
            message:
              autoData.message ||
              (language === 'ml'
                ? '🚀 100% ഓട്ടോമാറ്റിക് ലോഗിൻ വിജയകരമായി! ലൈവ് ടോക്കൺ ആക്റ്റീവ് ആയി.'
                : '🚀 Automated Upstox Login Successful! Live Token Ready.'),
          });
          setLoading(false);
          return;
        }
        if (autoData?.error) {
          throw new Error(String(autoData.error));
        }
      }

      const mobile = cleanMobile(savedMobile || DEFAULT_MOBILE);
      if (mobile.length === 10 || hasMobile) {
        const { ok, data: otpData } = await requestSmsOtp(mobile);
        if (ok && otpData.success) {
          setOtpRequested(true);
          storeSessionBackup(otpData.sessionBackup);
          const maskedLabel =
            maskedMobile ||
            (mobile.length === 10 ? `${mobile.slice(0, 2)}******${mobile.slice(-2)}` : 'saved mobile');
          setStatusMsg({
            type: 'success',
            text:
              otpData.message ||
              (language === 'ml'
                ? `📲 നിങ്ങളുടെ ഫോണിലേക്ക് (${maskedLabel}) Upstox 6-അക്ക SMS OTP അയച്ചിട്ടുണ്ട്! ആ OTP മാത്രം താഴെ നൽകി വീണ്ടും ബട്ടൺ അമർത്തുക — PIN നൽകി ടോക്കൺ എടുക്കുന്ന ബാക്കി എല്ലാം ആപ്പ് തനിയെ ചെയ്യും!`
                : `📲 6-digit SMS OTP sent to ${maskedLabel}! Enter the OTP below and tap Connect!`),
          });
          setLoading(false);
          return;
        }
        throw new Error(otpData?.error || 'Failed to send SMS OTP');
      }

      setStatusMsg({
        type: 'info',
        text:
          language === 'ml'
            ? '📱 ആദ്യ തവണ മാത്രം നിങ്ങളുടെ 10-അക്ക Upstox മൊബൈൽ നമ്പർ താഴെയുള്ള ബോക്സിൽ നൽകി കണക്റ്റ് അമർത്തുക. ആപ്പ് നമ്പർ സ്ഥിരമായി സേവ് ചെയ്ത് ഉടൻ ഫോണിലേക്ക് SMS OTP അയക്കും!'
            : '📱 For the first time only, enter your 10-digit Upstox mobile number in the box below and tap Connect. It will be saved permanently and an SMS OTP will be sent immediately!',
      });
    } catch (err) {
      setStatusMsg({
        type: 'error',
        text: errorMessage(err) || 'Connection failed',
      });
    } finally {
      setLoading(false);
    }
  };

  return { handleForceSendSmsOtp, handleOtpOrAutoConnect };
}
