// 100% Fully Automated Upstox Login using stored TOTP secret, Mobile, and PIN.
import type { Request, Response } from 'express';
import { performFullAutoUpstoxLogin } from '../../../services/tokenSync';
import { requireTerminalAuth } from '../../../lib/securityLock';

export function registerFullyAutoLoginRoutes(app: any) {
  app.post('/api/market/fully-auto-login', requireTerminalAuth, async (_req: Request, res: Response) => {
    try {
      const result = await performFullAutoUpstoxLogin({ forceOAuthFallback: true });
      if (result.success && result.accessToken) {
        return res.json({
          success: true,
          accessToken: result.accessToken,
          userName: result.userName,
          userClientCode: result.userClientCode,
          method: result.method,
          message:
            result.message ||
            '🚀 100% Fully Automated Upstox Login Successful! Live Token Generated.',
        });
      }
      return res.status(400).json({
        success: false,
        errorCode: result.errorCode,
        error: result.error || 'Fully automated login failed.',
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        error: 'Fully automated login error: ' + err.message,
      });
    }
  });
}
