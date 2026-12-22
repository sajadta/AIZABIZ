// Low-level helpers for the Upstox SMS-OTP connect flow: resilient API posting,
// session-backup persistence and token storage.
import type { Language } from '../../types';
import { errorMessage } from '../../utils/errors';
import { apiFetch } from '../../utils/terminalAuth';
import { getTodayIstDateString } from '../../utils/istTime';

export const DEFAULT_API_KEY = '';
export const DEFAULT_API_SECRET = '';
export const DEFAULT_MOBILE = '';

export const getFallbackRedirectUri = (): string => {
  if (typeof window !== 'undefined' && window.location?.origin) {
    return `${window.location.origin}/api/market/callback`;
  }
  return 'http://localhost:3000/api/market/callback';
};

/** Opaque relay session blob handed back by the broker; stored and replayed verbatim. */
export type OtpSessionBackup = Record<string, unknown>;

/** Shape of the relay responses consumed by the OTP flow. */
export interface OtpResponseData {
  success?: boolean;
  accessToken?: string;
  userName?: string;
  user_name?: string;
  userClientCode?: string;
  user_id?: string;
  message?: string;
  error?: string;
  sessionBackup?: OtpSessionBackup;
  [key: string]: unknown;
}

export type OtpPostResult = { ok: boolean; data: OtpResponseData };

export type OtpPoster = (
  endpoint: string,
  payload: Record<string, unknown>,
) => Promise<OtpPostResult>;

/** Builds a POST helper that reports transport failures as a localized error object. */
export const createOtpPoster = (language: Language): OtpPoster => {
  return async (endpoint, payload) => {
    try {
      const res = await apiFetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data && (data.success || data.accessToken)) {
        return { ok: true, data };
      }
      const errStr = data?.error || (res.ok ? 'Operation failed' : `Server error (${res.status})`);
      return { ok: false, data: data || { success: false, error: errStr } };
    } catch (err) {
      return {
        ok: false,
        data: {
          success: false,
          error:
            errorMessage(err) ||
            (language === 'ml'
              ? 'നെറ്റ്‌വർക്ക് കണക്ഷൻ തടസ്സപ്പെട്ടു. വീണ്ടും ശ്രമിക്കുക.'
              : 'Network connection error. Please retry.'),
        },
      };
    }
  };
};

const OTP_BACKUP_STORAGE_KEY = 'upstox_otp_session_backup';

export const persistOtpSessionBackup = (backup: OtpSessionBackup | null | undefined): void => {
  if (!backup) return;
  try {
    localStorage.setItem(OTP_BACKUP_STORAGE_KEY, JSON.stringify(backup));
  } catch {
    /* ignored */
  }
};

export const readOtpSessionBackup = (): OtpSessionBackup | null => {
  try {
    const raw = localStorage.getItem(OTP_BACKUP_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as OtpSessionBackup) : null;
  } catch {
    return null;
  }
};

export const clearOtpSessionBackup = (): void => {
  try {
    localStorage.removeItem(OTP_BACKUP_STORAGE_KEY);
  } catch {
    /* ignored */
  }
};

/** Marks token refresh date without persisting sensitive access tokens in browser storage. */
export const persistAccessToken = (_token: string): void => {
  try {
    localStorage.removeItem('upstox_daily_token');
    localStorage.setItem('upstox_token_date', getTodayIstDateString());
  } catch {
    /* ignored */
  }
};

export const persistSavedMobile = (_mobile: string): void => {
  try {
    localStorage.removeItem('upstox_saved_mobile');
  } catch {
    /* ignored */
  }
};

export const cleanMobile = (mobile: string): string => mobile.replace(/\D+/g, '').slice(-10);
