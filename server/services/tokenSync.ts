// Token synchronization service.
// Publishes freshly minted Upstox access tokens to the public relay, discovers
// tokens from the relay / Render bridges / disk backup, and reports the live
// outbound IP used for Upstox's IP whitelisting.
import {
  upstoxConfig, botConfig, invalidTokens, setLastWebhookDiagnostic,
  FIXED_PRIMARY_IP, FIXED_SECONDARY_IP,
} from "../state";
import { isJwtTokenActuallyExpired, saveTokenBackupToDisk, loadTokenBackupFromDisk } from "../lib/tokens";
import { isUpstoxAuthFailureError } from "../utils";
import { getDetectedContainerIp, getProxyStatusSummary } from "./upstoxTransport";
import { savePostgresDb } from "./persistence";
import { applyUpstoxTokenToConfig } from "./tokenActivationState";

// Auto-Sync Approved Token only via explicitly configured PRIVATE_TOKEN_RELAY_URL
const PRIVATE_WEBHOOK_RELAY_URL = String(process.env.PRIVATE_TOKEN_RELAY_URL || "").trim();
let lastPublishedRelayToken = "";

export async function publishTokenToCloudRelay(tokenToSave: string) {
  const clean = (tokenToSave || "").trim();
  if (!PRIVATE_WEBHOOK_RELAY_URL || !clean || clean.length < 30 || clean === lastPublishedRelayToken) {
    return;
  }
  lastPublishedRelayToken = clean;
  try {
    await fetch(PRIVATE_WEBHOOK_RELAY_URL, {
      method: "POST",
      headers: {
        "Content-Type": "text/plain",
        Title: "Upstox Daily Token Backup",
      },
      body: JSON.stringify({
        access_token: clean,
        user_id: upstoxConfig.userClientCode || process.env.UPSTOX_CLIENT_CODE || "",
        user_name: upstoxConfig.userName || process.env.UPSTOX_USER_NAME || "",
        saved_at: new Date().toISOString(),
      }),
    });
  } catch {
    /* ignore */
  }
}

export type VerifiedTokenStatus = {
  token: string;
  verifiedAt: number;
  availableMargin: number;
  settledCash?: number;
  deliverySellCredit?: number;
  usedMargin: number;
  utilizedMargin: number;
  payin: number;
  payout: number;
  holdingsCount: number;
  userName: string;
  userEmail: string;
  userClientCode: string;
};

export let lastVerifiedTokenStatus: VerifiedTokenStatus = {
  token: "",
  verifiedAt: 0,
  availableMargin: 0,
  settledCash: 0,
  deliverySellCredit: 0,
  usedMargin: 0,
  utilizedMargin: 0,
  payin: 0,
  payout: 0,
  holdingsCount: 0,
  userName: process.env.UPSTOX_USER_NAME || "",
  userEmail: process.env.UPSTOX_USER_EMAIL || "",
  userClientCode: process.env.UPSTOX_CLIENT_CODE || "",
};

export const setLastVerifiedTokenStatus = (v: VerifiedTokenStatus) => { lastVerifiedTokenStatus = v; };

export const resetVerifiedTokenCache = () => {
  lastVerifiedTokenStatus = {
    ...lastVerifiedTokenStatus,
    token: "",
    verifiedAt: 0,
    availableMargin: 0,
    usedMargin: 0,
    utilizedMargin: 0,
    payin: 0,
    payout: 0,
    holdingsCount: 0,
  };
};

let inFlightBridgeSync: Promise<boolean> | null = null;
let lastBridgeSyncAttemptMs = 0;

export async function activateDiscoveredToken(tokenCandidate: string, sourceLabel: string) {
  const cleanToken = (tokenCandidate || "").trim();
  if (
    !cleanToken ||
    cleanToken.length < 30 ||
    invalidTokens.has(cleanToken) ||
    isJwtTokenActuallyExpired(cleanToken)
  ) {
    return false;
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 3500);
  try {
    const pRes = await fetch("https://api.upstox.com/v2/user/profile", {
      signal: ctrl.signal,
      headers: {
        Authorization: `Bearer ${cleanToken}`,
        Accept: "application/json",
        "Api-Version": "2.0",
      },
    });
    const pData = await pRes.json();
    if (pData.status === "success" && pData.data) {
      applyUpstoxTokenToConfig(upstoxConfig, botConfig, {
        accessToken: cleanToken,
        userName: pData.data.user_name || process.env.UPSTOX_USER_NAME || "",
        userEmail: pData.data.email || upstoxConfig.userEmail || "",
        userClientCode: pData.data.user_id || process.env.UPSTOX_CLIENT_CODE || "",
        tokenExpiresAt: "Tomorrow 03:30 AM",
      });
      resetVerifiedTokenCache();
      setLastWebhookDiagnostic(`✅ Token auto-activated via ${sourceLabel} at ${upstoxConfig.tokenGeneratedAt}`);
      saveTokenBackupToDisk(cleanToken, upstoxConfig);
      await savePostgresDb().catch(() => { /* ignore */ });
      return true;
    } else if (isUpstoxAuthFailureError(pRes.status, pData) && isJwtTokenActuallyExpired(cleanToken)) {
      invalidTokens.add(cleanToken);
    }
  } catch {
    /* ignore */
  }
  finally {
    clearTimeout(timer);
  }
  return false;
}

export async function syncTokenFromRenderWebhookBridge(force = false) {
  if (
    upstoxConfig.accessToken &&
    !invalidTokens.has(upstoxConfig.accessToken) &&
    !isJwtTokenActuallyExpired(upstoxConfig.accessToken)
  ) {
    return true;
  }

  if (inFlightBridgeSync) {
    return inFlightBridgeSync;
  }
  if (!force && Date.now() - lastBridgeSyncAttemptMs < 15000) {
    return false;
  }
  lastBridgeSyncAttemptMs = Date.now();

  inFlightBridgeSync = (async () => {
    try {
      // 0. Check local persistent disk backup first
      const diskTok = loadTokenBackupFromDisk();
      if (diskTok) {
        const ok = await activateDiscoveredToken(diskTok, "Local Persistent Disk Backup");
        if (ok) return true;
      }

      // 1. Check Private Webhook Relay only when explicitly configured via env
      if (PRIVATE_WEBHOOK_RELAY_URL) {
        try {
          const relayCtrl = new AbortController();
          const relayTimeout = setTimeout(() => relayCtrl.abort(), 2200);
          const relayRes = await fetch(PRIVATE_WEBHOOK_RELAY_URL, {
            signal: relayCtrl.signal,
            headers: { Accept: "application/x-ndjson, application/json, text/plain" },
          });
          clearTimeout(relayTimeout);
          if (relayRes.ok) {
            const text = await relayRes.text();
            const lines = text.trim().split("\n").reverse();
            for (const line of lines) {
              if (!line.trim()) continue;
              const jwtMatch = line.match(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/);
              if (jwtMatch && jwtMatch[0]) {
                const ok = await activateDiscoveredToken(jwtMatch[0], "Private Token Relay");
                if (ok) return true;
              }
            }
          }
        } catch {
          /* ignore */
        }
      }
      return false;
    } finally {
      inFlightBridgeSync = null;
    }
  })();

  return inFlightBridgeSync;
}

import { generateTotp } from "../lib/totp";
import { resolveUpstoxRedirectUri } from "../lib/upstoxRedirect";
import { ensureProxyHealthVerified } from "./upstoxTransport";
import {
  buildUpstoxBrowserHeaders,
  fetchUpstoxWithRetry,
  mergeSetCookies,
  otpSessionState,
  type UpstoxAutoOtpSession,
} from "../routes/market/otpSession";
import { safeParseJsonResponse } from "../routes/market/otpAuth/parseJson";

let lastMorningAutoLoginAttemptMs = 0;
let lastOAuthAutoLoginAttemptMs = 0;

export interface FullAutoLoginResult {
  success: boolean;
  accessToken?: string;
  userName?: string;
  userClientCode?: string;
  method?: "DIRECT_TOTP" | "OAUTH_TOTP_PIN";
  error?: string;
  errorCode?: string;
  message?: string;
}

async function runOAuthTotpAutoFlow(params: {
  apiKey: string;
  apiSecret: string;
  mobile: string;
  pin: string;
  totpSecret: string;
  redirectUri: string;
}): Promise<FullAutoLoginResult> {
  const { apiKey, apiSecret, mobile, pin, totpSecret, redirectUri } = params;
  const cleanMobile = mobile.replace(/\D+/g, "").slice(-10);
  if (!apiKey || !apiSecret || cleanMobile.length !== 10 || !pin || !totpSecret || !redirectUri) {
    return {
      success: false,
      error: "Missing API Key, Secret, Mobile, PIN, TOTP Secret, or Redirect URI for OAuth auto-login.",
    };
  }

  const requestId = "WAUTO-" + Math.random().toString(36).substring(2, 12);
  const cookieJar: Record<string, string> = {};
  const dialogUrl = `https://api.upstox.com/v2/login/authorization/dialog?response_type=code&client_id=${encodeURIComponent(apiKey)}&redirect_uri=${encodeURIComponent(redirectUri)}`;

  const dialogRes = await fetchUpstoxWithRetry(dialogUrl, {
    method: "GET",
    redirect: "manual",
    headers: buildUpstoxBrowserHeaders(requestId, cookieJar),
  });
  mergeSetCookies(cookieJar, dialogRes);

  const loc = dialogRes.headers.get("location") || "";
  let userId = "";
  let internalClientId = "";
  if (loc) {
    try {
      const parsedLoc = new URL(loc);
      userId = parsedLoc.searchParams.get("user_id") || "";
      internalClientId = parsedLoc.searchParams.get("client_id") || "";
    } catch {
      /* ignore */
    }
  }
  if (!userId || !internalClientId) {
    return {
      success: false,
      error: "Upstox authorization dialog did not return a login session (check API Key & Redirect URI).",
    };
  }

  const otpGenRes = await fetchUpstoxWithRetry(
    "https://service.upstox.com/login/open/v6/auth/1fa/otp/generate",
    {
      method: "POST",
      headers: buildUpstoxBrowserHeaders(requestId, cookieJar),
      body: JSON.stringify({
        data: {
          mobileNumber: cleanMobile,
          userId,
          countryIsdCode: "+91",
        },
      }),
    },
    2,
  );
  mergeSetCookies(cookieJar, otpGenRes);
  const { data: otpGenData } = await safeParseJsonResponse(otpGenRes);
  const validateOtpToken = otpGenData?.data?.validateOTPToken || "";
  if (!otpGenData?.success || !validateOtpToken) {
    return {
      success: false,
      error: otpGenData?.error?.message || otpGenData?.message || "Failed to initiate Upstox login session.",
    };
  }

  // Save active OTP session so even if TOTP verify fails, user can submit the SMS OTP immediately
  const newSess: UpstoxAutoOtpSession = {
    requestId,
    userId,
    internalClientId,
    validateOtpToken,
    cookies: cookieJar,
    apiKey,
    apiSecret,
    redirectUri,
    mobile: cleanMobile,
    pin,
    createdAt: Date.now(),
  };
  otpSessionState.active = newSess;
  otpSessionState.recent = [
    newSess,
    ...otpSessionState.recent.filter((s) => s.validateOtpToken !== newSess.validateOtpToken),
  ].slice(0, 10);

  const totpCode = generateTotp(totpSecret);
  let verifyRes = await fetchUpstoxWithRetry(
    "https://service.upstox.com/login/open/v5/auth/1fa/otp-totp/verify",
    {
      method: "POST",
      headers: buildUpstoxBrowserHeaders(requestId, cookieJar),
      body: JSON.stringify({
        data: {
          otp: totpCode,
          validateOtpToken,
        },
      }),
    },
    2,
  );
  mergeSetCookies(cookieJar, verifyRes);
  let verifyData = await verifyRes.json().catch(() => ({}));
  if (!verifyData?.success && verifyRes.status === 404) {
    verifyRes = await fetchUpstoxWithRetry(
      "https://service.upstox.com/login/open/v4/auth/1fa/otp-totp/verify",
      {
        method: "POST",
        headers: buildUpstoxBrowserHeaders(requestId, cookieJar),
        body: JSON.stringify({
          data: {
            otp: totpCode,
            validateOtpToken,
          },
        }),
      },
      2,
    );
    mergeSetCookies(cookieJar, verifyRes);
    verifyData = await verifyRes.json().catch(() => ({}));
  }

  if (!verifyData?.success) {
    return {
      success: false,
      error:
        verifyData?.error?.message ||
        "SMS OTP session started on phone — TOTP auto-verify failed; enter the 6-digit SMS OTP received on your phone to complete login.",
    };
  }

  const profileId =
    verifyData.data?.userProfile?.profileId ||
    verifyData.data?.accounts?.[0]?.profileId ||
    cookieJar["profile_id"] ||
    "";
  const verifiedUserId =
    verifyData.data?.userProfile?.userId ||
    verifyData.data?.accounts?.[0]?.userId ||
    cookieJar["user_id"] ||
    "";
  const pinHeaders: Record<string, string> = {};
  if (profileId) pinHeaders["X-Profile-Id"] = String(profileId);
  if (verifiedUserId) pinHeaders["X-User-Id"] = String(verifiedUserId);

  const encodedPin = Buffer.from(pin, "utf-8").toString("base64");
  const upstoxInternalRedirect = "https://api-v2.upstox.com/login/authorization/redirect";
  const twoFaUrl = `https://service.upstox.com/login/open/v3/auth/2fa?client_id=${encodeURIComponent(internalClientId)}&redirect_uri=${encodeURIComponent(upstoxInternalRedirect)}`;
  const twoFaRes = await fetchUpstoxWithRetry(twoFaUrl, {
    method: "POST",
    headers: buildUpstoxBrowserHeaders(requestId, cookieJar, pinHeaders),
    body: JSON.stringify({
      data: {
        twoFAMethod: "SECRET_PIN",
        inputText: encodedPin,
      },
    }),
  });
  mergeSetCookies(cookieJar, twoFaRes);
  const twoFaData = await twoFaRes.json().catch(() => ({}));
  if (!twoFaData?.success) {
    return {
      success: false,
      error: twoFaData?.error?.message || "Auto 2FA PIN verification failed.",
    };
  }

  let finalRedirectUri = twoFaData.data?.redirectUri || "";
  if (!finalRedirectUri || !finalRedirectUri.includes("code=")) {
    const oauthUrl = `https://service.upstox.com/login/v2/oauth/authorize?client_id=${encodeURIComponent(internalClientId)}&redirect_uri=${encodeURIComponent(upstoxInternalRedirect)}&requestId=${encodeURIComponent(requestId)}&response_type=code`;
    const oauthRes = await fetchUpstoxWithRetry(oauthUrl, {
      method: "POST",
      headers: buildUpstoxBrowserHeaders(requestId, cookieJar, pinHeaders),
      body: JSON.stringify({
        data: { userOAuthApproval: true },
      }),
    });
    mergeSetCookies(cookieJar, oauthRes);
    const oauthData = await oauthRes.json().catch(() => ({}));
    if (oauthData?.success && oauthData.data?.redirectUri) {
      finalRedirectUri = oauthData.data.redirectUri;
    }
  }

  let authCode = "";
  if (finalRedirectUri) {
    try {
      authCode = new URL(finalRedirectUri).searchParams.get("code") || "";
    } catch {
      const m = finalRedirectUri.match(/[?&]code=([^&#\s]+)/);
      if (m && m[1]) authCode = decodeURIComponent(m[1]);
    }
  }
  if (!authCode) {
    return {
      success: false,
      error: "Auto OAuth approval did not return an authorization code.",
    };
  }

  const candidateSecrets = Array.from(
    new Set([apiSecret, process.env.UPSTOX_API_SECRET_FALLBACK || ""].filter(Boolean)),
  );
  let tokenData: any = null;
  for (const candSecret of candidateSecrets) {
    const tokenParams = new URLSearchParams();
    tokenParams.append("code", authCode.trim());
    tokenParams.append("client_id", apiKey);
    tokenParams.append("client_secret", candSecret);
    tokenParams.append("redirect_uri", redirectUri);
    tokenParams.append("grant_type", "authorization_code");

    const tokenRes = await fetchUpstoxWithRetry("https://api.upstox.com/v2/login/authorization/token", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
        "Api-Version": "2.0",
      },
      body: tokenParams.toString(),
    });
    const resJson = await tokenRes.json().catch(() => ({}));
    if (resJson?.access_token) {
      tokenData = resJson;
      upstoxConfig.apiSecret = candSecret;
      break;
    }
    tokenData = resJson;
  }

  if (tokenData?.access_token) {
    otpSessionState.active = null;
    const ok = await activateDiscoveredToken(tokenData.access_token, "Automated OAuth + TOTP + PIN");
    if (ok) {
      await publishTokenToCloudRelay(tokenData.access_token).catch(() => {});
      return {
        success: true,
        accessToken: tokenData.access_token,
        userName: upstoxConfig.userName,
        userClientCode: upstoxConfig.userClientCode,
        method: "OAUTH_TOTP_PIN",
        message: "🚀 100% ഓട്ടോമാറ്റിക് Upstox ലോഗിൻ വിജയകരമായി! ലൈവ് ടോക്കൺ ആക്റ്റീവ് ആയി.",
      };
    }
  }

  return {
    success: false,
    error:
      tokenData?.errors?.[0]?.message ||
      tokenData?.message ||
      "Token exchange failed during automated OAuth login.",
  };
}

export async function performFullAutoUpstoxLogin(options?: {
  forceOAuthFallback?: boolean;
}): Promise<FullAutoLoginResult> {
  await ensureProxyHealthVerified(5000);

  const totpSecret =
    upstoxConfig.totpSecret || process.env.UPSTOX_TOTP_SECRET || process.env.TOTP_SECRET_KEY || "";
  const pin = upstoxConfig.pin || process.env.UPSTOX_PIN || "";
  const apiKey = upstoxConfig.apiKey || process.env.UPSTOX_API_KEY || "";
  const apiSecret = upstoxConfig.apiSecret || process.env.UPSTOX_API_SECRET || "";
  const mobile = upstoxConfig.mobile || process.env.UPSTOX_MOBILE || "";
  const redirectUri = resolveUpstoxRedirectUri();

  if (!totpSecret || !pin || !apiKey) {
    return {
      success: false,
      error: "API Key, Upstox PIN, and TOTP Secret must be saved on server first.",
    };
  }

  let directErrMsg = "";
  let directErrCode = "";

  // 1. Direct TOTP Token API (zero SMS sent)
  try {
    const currentTotp = generateTotp(totpSecret);
    const response = await fetch("https://api.upstox.com/v2/totp-login/authorization/token", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "x-api-key": apiKey,
        "Api-Version": "2.0",
      },
      body: JSON.stringify({
        totp: currentTotp,
        pin,
      }),
    });

    const data = await response.json().catch(() => ({}));
    const token = data.access_token || data.data?.access_token;
    if (token) {
      await activateDiscoveredToken(token, "Automated TOTP Token Gen");
      await publishTokenToCloudRelay(token).catch(() => {});
      return {
        success: true,
        accessToken: token,
        userName: upstoxConfig.userName,
        userClientCode: upstoxConfig.userClientCode,
        method: "DIRECT_TOTP",
        message: "🚀 100% Fully Automated Upstox Login Successful! Live Token Generated.",
      };
    }
    directErrCode = data?.errors?.[0]?.errorCode || data?.errors?.[0]?.error_code || "";
    directErrMsg = data?.errors?.[0]?.message || data?.message || "";
  } catch (err: any) {
    directErrMsg = err?.message || "Direct TOTP login network error";
  }

  // 2. OAuth + TOTP + PIN Automated Fallback (e.g. when UDAPI1325 requires an OAuth login first)
  const canTryOAuthFallback =
    Boolean(apiSecret && mobile.replace(/\D+/g, "").length >= 10 && redirectUri) &&
    (options?.forceOAuthFallback || Date.now() - lastOAuthAutoLoginAttemptMs > 30 * 60 * 1000);

  if (canTryOAuthFallback) {
    lastOAuthAutoLoginAttemptMs = Date.now();
    try {
      const oauthRes = await runOAuthTotpAutoFlow({
        apiKey,
        apiSecret,
        mobile,
        pin,
        totpSecret,
        redirectUri,
      });
      if (oauthRes.success) {
        return oauthRes;
      }
      const combinedErr = directErrCode === "UDAPI1325" ? `${directErrMsg} (${oauthRes.error || ""})` : oauthRes.error || directErrMsg;
      setLastWebhookDiagnostic(`⚠️ Auto-login pending: ${combinedErr}`);
      return {
        success: false,
        errorCode: directErrCode,
        error: combinedErr,
      };
    } catch (err: any) {
      const msg = err?.message || directErrMsg || "OAuth auto-login failed";
      setLastWebhookDiagnostic(`⚠️ Auto-login error: ${msg}`);
      return {
        success: false,
        errorCode: directErrCode,
        error: msg,
      };
    }
  }

  if (directErrMsg) {
    setLastWebhookDiagnostic(`⚠️ Auto-login (${directErrCode || "ERR"}): ${directErrMsg}`);
  }
  return {
    success: false,
    errorCode: directErrCode,
    error: directErrMsg || "Automated login failed.",
  };
}

export async function runScheduledMorningAutoLogin() {
  const nowIst = new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Kolkata" }));
  const day = nowIst.getDay(); // 1-5 is Mon-Fri
  const isTradingDay = day >= 1 && day <= 5;

  const needsToken =
    !upstoxConfig.accessToken ||
    invalidTokens.has(upstoxConfig.accessToken) ||
    isJwtTokenActuallyExpired(upstoxConfig.accessToken);

  if (isTradingDay && needsToken) {
    const nowMs = Date.now();
    if (nowMs - lastMorningAutoLoginAttemptMs < 10 * 60 * 1000) {
      return; // Rate limited: allow at least 10 minutes between automated TOTP attempts
    }

    const totpSecret =
      upstoxConfig.totpSecret ||
      process.env.UPSTOX_TOTP_SECRET ||
      process.env.TOTP_SECRET_KEY ||
      "";
    const pin = upstoxConfig.pin || process.env.UPSTOX_PIN || "";
    const apiKey = upstoxConfig.apiKey || process.env.UPSTOX_API_KEY || "";

    if (totpSecret && pin && apiKey) {
      lastMorningAutoLoginAttemptMs = nowMs;
      const result = await performFullAutoUpstoxLogin({ forceOAuthFallback: false }).catch(
        () => ({ success: false }) as FullAutoLoginResult,
      );
      if (result.success) {
        console.log(`✅ Automated Upstox Token Generation successful (${result.method})!`);
        return;
      }
    }

    // Fallback: sync from disk backup or cloud webhook relay bridge
    try {
      await syncTokenFromRenderWebhookBridge(true);
    } catch {
      // Ignored
    }
  }
}



export async function getLiveOutboundIp(): Promise<{ ip: string; secondaryIp: string; isFixedProxy: boolean; actualDetectedIp: string; mismatch: boolean }> {
  const summary = getProxyStatusSummary();
  const containerIp = summary.isProxyActive
    ? await Promise.race([
        getDetectedContainerIp(),
        new Promise<string>((resolve) => setTimeout(() => resolve(""), 250)),
      ])
    : await getDetectedContainerIp();
  const actualDetectedIp = summary.isProxyActive
    ? summary.activeIp
    : (containerIp || "Unknown");
  const secondaryIp = containerIp || FIXED_SECONDARY_IP;
  const mismatch = actualDetectedIp !== FIXED_PRIMARY_IP && actualDetectedIp !== FIXED_SECONDARY_IP;

  return {
    ip: FIXED_PRIMARY_IP,
    secondaryIp,
    isFixedProxy: summary.isProxyActive,
    actualDetectedIp,
    mismatch,
  };
}

