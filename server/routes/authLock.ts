import express from 'express';
import type { Request, Response } from 'express';
import {
  checkAuthRateLimit,
  clearAuthFailure,
  extractTerminalSessionToken,
  getEnvPasscode,
  getRequestClientIp,
  isPasscodeConfigured,
  isRequestAuthenticated,
  issueSessionToken,
  recordAuthFailure,
  requireTerminalAuth,
  revokeSessionToken,
  setNewPasscode,
  verifyPasscode,
} from '../lib/securityLock';
import { savePostgresDb } from '../services/persistence';
import { requireAuth, type AuthRequest } from '../../src/middleware/auth.ts';
import { getOrCreateUser } from '../../src/db/users.ts';

export function registerAuthLockRoutes(app: express.Application) {
  app.get('/api/auth/status', (req: Request, res: Response) => {
    const configured = isPasscodeConfigured();
    const envManaged = Boolean(getEnvPasscode());
    const locked = !isRequestAuthenticated(req);
    res.json({
      configured,
      envManaged,
      locked,
    });
  });

  app.post('/api/auth/setup', async (req: Request, res: Response) => {
    if (isPasscodeConfigured()) {
      return res.status(409).json({
        success: false,
        error: 'Security PIN is already configured. Please unlock instead.',
      });
    }

    const passcode = String(req.body?.passcode || '').trim();
    const result = setNewPasscode(passcode);
    if (!result.ok) {
      return res.status(400).json({ success: false, error: result.error });
    }

    await savePostgresDb().catch(() => {
      /* ignore */
    });
    const sessionToken = issueSessionToken();
    return res.json({
      success: true,
      sessionToken,
    });
  });

  app.post('/api/auth/unlock', async (req: Request, res: Response) => {
    if (!isPasscodeConfigured()) {
      return res.status(400).json({
        success: false,
        needsSetup: true,
        error: 'Security PIN is not set yet.',
      });
    }

    const ip = getRequestClientIp(req);
    const limit = checkAuthRateLimit(ip);
    if (!limit.allowed) {
      return res.status(429).json({
        success: false,
        retryAfterSec: limit.retryAfterSec,
        error: `Too many failed attempts. Wait ${limit.retryAfterSec}s before retrying.`,
      });
    }

    const passcode = String(req.body?.passcode || '').trim();
    if (!verifyPasscode(passcode)) {
      recordAuthFailure(ip);
      return res.status(401).json({
        success: false,
        error: 'Incorrect Security PIN.',
      });
    }

    clearAuthFailure(ip);
    const sessionToken = issueSessionToken();
    await savePostgresDb().catch(() => {
      /* ignore */
    });
    return res.json({
      success: true,
      sessionToken,
    });
  });

  app.post('/api/auth/google', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
      const uid = req.user?.uid;
      const email = req.user?.email ?? '';
      if (!uid) {
        return res.status(401).json({ success: false, error: 'Unauthorized: Missing user ID' });
      }
      await getOrCreateUser(uid, email);
      const sessionToken = issueSessionToken();
      return res.json({
        success: true,
        sessionToken,
        user: { uid, email },
      });
    } catch (error) {
      console.error('Google sign-in sync failed:', error);
      const message = error instanceof Error ? error.message : 'Authentication failed';
      return res.status(500).json({ success: false, error: message });
    }
  });

  app.post('/api/auth/lock', (req: Request, res: Response) => {
    const token = extractTerminalSessionToken(req);
    if (token) revokeSessionToken(token);
    res.json({ success: true });
  });

  app.post('/api/auth/change-passcode', requireTerminalAuth, async (req: Request, res: Response) => {
    if (getEnvPasscode()) {
      return res.status(400).json({
        success: false,
        error: 'Passcode is managed by server environment variable ADMIN_PASSCODE.',
      });
    }

    const currentPasscode = String(req.body?.currentPasscode || '').trim();
    const newPasscode = String(req.body?.newPasscode || '').trim();

    if (!verifyPasscode(currentPasscode)) {
      return res.status(401).json({
        success: false,
        error: 'Current Security PIN is incorrect.',
      });
    }

    const result = setNewPasscode(newPasscode);
    if (!result.ok) {
      return res.status(400).json({ success: false, error: result.error });
    }

    await savePostgresDb().catch(() => {
      /* ignore */
    });
    const sessionToken = issueSessionToken();
    return res.json({ success: true, sessionToken });
  });
}
