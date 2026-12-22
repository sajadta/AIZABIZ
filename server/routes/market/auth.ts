// Upstox configuration, proxy, daily-token, clear-token and validate-token routes.
import express from 'express';
import type { Request, Response } from 'express';
import { upstoxConfig, botConfig, invalidTokens, setCachedUpstoxLivePositions } from '../../state';
import { isUpstoxAuthFailureError } from '../../utils';
import { saveTokenBackupToDisk } from '../../lib/tokens';
import { savePostgresDb } from '../../services/persistence';
import { publishTokenToCloudRelay, resetVerifiedTokenCache } from '../../services/tokenSync';
import { applyUpstoxTokenToConfig } from '../../services/tokenActivationState';
import { registerProxyConfigRoutes } from './proxyConfig';
import { registerTokenRoutes } from './tokenRoutes';
import { generateTotp } from '../../lib/totp';
import { maskMobile, requireTerminalAuth } from '../../lib/securityLock';

export function registerAuthConfigRoutes(app: express.Application) {
  registerProxyConfigRoutes(app);
  registerTokenRoutes(app);

  app.post('/api/market/config', requireTerminalAuth, async (req: Request, res: Response) => {
    const { apiKey, apiSecret, redirectUri, accessToken, mobile, pin, totpSecret } = req.body;
    if (apiKey !== undefined) upstoxConfig.apiKey = apiKey.trim();
    if (apiSecret !== undefined && apiSecret !== '••••••••' && apiSecret.trim() !== '') {
      upstoxConfig.apiSecret = apiSecret.trim();
    }
    if (redirectUri !== undefined) upstoxConfig.redirectUri = redirectUri.trim();
    if (mobile !== undefined && String(mobile).trim()) upstoxConfig.mobile = String(mobile).trim();
    if (pin !== undefined && String(pin).trim()) upstoxConfig.pin = String(pin).trim();
    if (totpSecret !== undefined && String(totpSecret).trim()) {
      upstoxConfig.totpSecret = String(totpSecret).trim().replace(/\s+/g, '').toUpperCase();
    }

    if (typeof accessToken === 'string') {
      let token = accessToken.trim();
      if (token.startsWith('Bearer ')) token = token.replace('Bearer ', '').trim();
      if (token) {
        // If the user explicitly posts a token, we remove it from invalidTokens to allow re-validation.
        // This helps in cases where a transient error might have incorrectly flagged a valid token.
        if (invalidTokens.has(token)) {
          invalidTokens.delete(token);
        }

        try {
          const response = await fetch('https://api.upstox.com/v2/user/profile', {
            headers: {
              Authorization: `Bearer ${token}`,
              Accept: 'application/json',
              'Api-Version': '2.0',
            },
          });
          const data = await response.json();
          if (data.status === 'success' && data.data) {
            applyUpstoxTokenToConfig(upstoxConfig, botConfig, {
              accessToken: token,
              userName: data.data.user_name || 'Live Trader',
              userEmail: data.data.email || 'trader@upstox.com',
              userClientCode: data.data.user_id || 'UPSTOX_USER',
              tokenExpiresAt: '03:30 AM (Next Day) ',
            });
            resetVerifiedTokenCache();
            setCachedUpstoxLivePositions({ timestamp: 0, list: [] });
            saveTokenBackupToDisk(token, upstoxConfig);
            await savePostgresDb().catch(() => {
              /* ignore */
            });
            publishTokenToCloudRelay(token).catch(() => {
              /* ignore */
            });
          } else if (isUpstoxAuthFailureError(response.status, data)) {
            invalidTokens.add(token);
            upstoxConfig.accessToken = '';
            return res.status(401).json({
              success: false,
              error: data.errors?.[0]?.message || 'Invalid or expired Upstox token provided',
            });
          }
        } catch (err) {
          return res.status(500).json({ success: false, error: 'Failed to validate token' });
        }
      }
    }

    await savePostgresDb().catch(() => {
      /* ignore */
    });

    res.json({
      success: true,
      message: 'Upstox configuration updated successfully',
      isConnected: Boolean(upstoxConfig.accessToken),
      hasApiKey: Boolean(upstoxConfig.apiKey || process.env.UPSTOX_API_KEY),
      hasApiSecret: Boolean(upstoxConfig.apiSecret || process.env.UPSTOX_API_SECRET),
      redirectUri: upstoxConfig.redirectUri,
      userName: upstoxConfig.userName,
      userClientCode: upstoxConfig.userClientCode,
      todayTokenValid: Boolean(upstoxConfig.accessToken),
      tokenGeneratedAt: upstoxConfig.tokenGeneratedAt,
      tokenExpiresAt: upstoxConfig.tokenExpiresAt,
    });
  });

  app.post('/api/market/save-config', requireTerminalAuth, (req: Request, res: Response) => {
    const { apiKey, apiSecret, redirectUri, accessToken, mobile, pin, totpSecret } = req.body;
    if (apiKey) upstoxConfig.apiKey = apiKey.trim();
    if (apiSecret && apiSecret !== '••••••••') upstoxConfig.apiSecret = apiSecret.trim();
    if (redirectUri) upstoxConfig.redirectUri = redirectUri.trim();
    if (mobile && String(mobile).trim()) upstoxConfig.mobile = String(mobile).trim();
    if (pin && String(pin).trim()) upstoxConfig.pin = String(pin).trim();
    if (totpSecret && String(totpSecret).trim()) {
      upstoxConfig.totpSecret = String(totpSecret).trim().replace(/\s+/g, '').toUpperCase();
    }
    if (typeof accessToken === 'string' && accessToken.trim().length > 20) {
      const cleanToken = accessToken.replace(/^Bearer\s+/i, '').trim();
      upstoxConfig.accessToken = cleanToken;
      invalidTokens.delete(cleanToken);
      resetVerifiedTokenCache();
      setCachedUpstoxLivePositions({ timestamp: 0, list: [] });
      saveTokenBackupToDisk(cleanToken, upstoxConfig);
      publishTokenToCloudRelay(cleanToken).catch(() => {
        /* ignore */
      });
    }

    savePostgresDb().catch(() => {
      /* ignore */
    });

    res.json({
      success: true,
      message: 'Upstox configuration updated successfully',
      isConnected: Boolean(upstoxConfig.accessToken),
      maskedMobile: maskMobile(upstoxConfig.mobile),
      hasTotpSecret: Boolean(upstoxConfig.totpSecret),
    });
  });

  app.post('/api/market/save-totp-secret', requireTerminalAuth, async (req: Request, res: Response) => {
    const { totpSecret, pin } = req.body;
    const cleanSecret = String(totpSecret || '').replace(/\s+/g, '').toUpperCase();
    const cleanPin = String(pin || upstoxConfig.pin || process.env.UPSTOX_PIN || '').trim();
    const apiKey = upstoxConfig.apiKey || process.env.UPSTOX_API_KEY || '';

    if (!apiKey || !cleanPin) {
      return res.status(400).json({
        success: false,
        error: 'API Key and Upstox PIN must be saved on server first before verifying TOTP Secret.',
      });
    }

    if (!cleanSecret || cleanSecret.length < 8) {
      return res.status(400).json({
        success: false,
        error: 'ദയവായി സാധുവായ Upstox TOTP Secret Key നൽകുക (Please provide a valid TOTP Secret Key).',
      });
    }

    try {
      const currentTotp = generateTotp(cleanSecret);
      const response = await fetch('https://api.upstox.com/v2/totp-login/authorization/token', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'x-api-key': apiKey,
          'Api-Version': '2.0',
        },
        body: JSON.stringify({
          totp: currentTotp,
          pin: cleanPin,
        }),
      });

      const data = await response.json();
      const token = data.access_token || data.data?.access_token;

      if (token) {
        upstoxConfig.totpSecret = cleanSecret;
        applyUpstoxTokenToConfig(upstoxConfig, botConfig, {
          accessToken: token,
          userName: data.user_name || data.data?.user_name || upstoxConfig.userName || 'Upstox Live User',
          userEmail: data.email || data.data?.email || upstoxConfig.userEmail || '',
          userClientCode: data.user_id || data.data?.user_id || upstoxConfig.userClientCode || '',
          tokenExpiresAt: 'Tomorrow 03:30 AM',
        });
        invalidTokens.delete(token);
        resetVerifiedTokenCache();
        setCachedUpstoxLivePositions({ timestamp: 0, list: [] });
        saveTokenBackupToDisk(token, upstoxConfig);
        await savePostgresDb().catch(() => {});
        publishTokenToCloudRelay(token).catch(() => {});

        return res.json({
          success: true,
          accessToken: token,
          userName: upstoxConfig.userName,
          userClientCode: upstoxConfig.userClientCode,
          message: '🚀 TOTP Secret Key വിജയകരമായി പരിശോധിച്ചു! ലൈവ് ടോക്കൺ ജനറേറ്റ് ആയി. ഇനി എല്ലാ ദിവസവും രാവിലെ 9:00 മണിക്ക് തനിയെ ലോഗിൻ ആകും.',
        });
      } else {
        const errMsg = data.errors?.[0]?.message || data.message;
        return res.status(400).json({
          success: false,
          error:
            errMsg === 'Invalid Credentials' || data.errors?.[0]?.errorCode === 'UDAPI100097'
              ? 'നൽകിയ TOTP Secret Key അല്ലെങ്കിൽ PIN തെറ്റാണ്. Upstox പ്രൊഫൈലിൽ Reset TOTP അമർത്തുമ്പോൾ കാണുന്ന Secret Key നൽകുക.'
              : errMsg || 'TOTP verification failed.',
          details: data,
        });
      }
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        error: 'Failed to verify TOTP secret: ' + err.message,
      });
    }
  });
}
