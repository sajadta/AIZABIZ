// PATH B of the Upstox TOTP login: direct TOTP login used when the caller never
// started an automated SMS OTP session.
import type { Response } from 'express';
import {
  upstoxConfig,
  botConfig,
  invalidTokens,
  setCachedUpstoxLivePositions,
} from '../../../state';
import { saveTokenBackupToDisk } from '../../../lib/tokens';
import { savePostgresDb } from '../../../services/persistence';
import { publishTokenToCloudRelay, resetVerifiedTokenCache } from '../../../services/tokenSync';
import { applyUpstoxTokenToConfig } from '../../../services/tokenActivationState';

export interface DirectTotpLoginContext {
  res: Response;
  cleanTotp: string;
  cleanPin: string;
  apiKey: string;
}

export async function completeDirectTotpLogin({
  res,
  cleanTotp,
  cleanPin,
  apiKey: key,
}: DirectTotpLoginContext): Promise<unknown> {
  // PATH B: Fallback to direct TOTP login if user didn't initiate an SMS OTP session
  try {
    const response = await fetch('https://api.upstox.com/v2/totp-login/authorization/token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'x-api-key': key,
        'Api-Version': '2.0',
      },
      body: JSON.stringify({
        totp: cleanTotp,
        pin: cleanPin,
      }),
    });

    const data = await response.json();
    const token = data.access_token || data.data?.access_token;

    if (token) {
      applyUpstoxTokenToConfig(upstoxConfig, botConfig, {
        accessToken: token,
        userName: data.user_name || data.data?.user_name || process.env.UPSTOX_USER_NAME || '',
        userEmail: data.email || data.data?.email || upstoxConfig.userEmail || '',
        userClientCode:
          data.user_id || data.data?.user_id || process.env.UPSTOX_CLIENT_CODE || '',
        tokenExpiresAt: 'Tomorrow 03:30 AM',
      });
      invalidTokens.delete(token);
      resetVerifiedTokenCache();
      setCachedUpstoxLivePositions({ timestamp: 0, list: [] });
      saveTokenBackupToDisk(token, upstoxConfig);
      await savePostgresDb().catch(() => {
        /* ignore */
      });
      publishTokenToCloudRelay(token).catch(() => {
        /* ignore */
      });

      return res.json({
        success: true,
        accessToken: token,
        userName: upstoxConfig.userName,
        userClientCode: upstoxConfig.userClientCode,
      });
    } else {
      let errMsg = data.errors?.[0]?.message || data.message;
      if (data.errors?.[0]?.errorCode === 'UDAPI100097' || errMsg === 'Invalid Credentials') {
        errMsg = 'നൽകിയ 6-അക്ക OTP / Authenticator (TOTP) കോഡ് തെറ്റാണ് അല്ലെങ്കിൽ സമയം കഴിഞ്ഞു. ദയവായി Google Authenticator-ൽ കാണുന്ന പുതിയ 6-അക്ക കോഡ് നൽകുക.';
      } else if (!errMsg) {
        errMsg = "നൽകിയ 6-അക്ക കോഡ് അസാധുവാണ്. ദയവായി Google Authenticator-ലെ Upstox TOTP കോഡോ ഫോണിൽ ലഭിച്ച SMS OTP-യോ നൽകുക.";
      }
      return res.status(400).json({
        success: false,
        error: errMsg,
        details: data,
      });
    }
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: 'Failed to contact Upstox OTP endpoint: ' + err.message,
    });
  }
}
