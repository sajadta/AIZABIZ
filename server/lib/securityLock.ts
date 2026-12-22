import crypto from 'crypto';
import type { Request, Response, NextFunction } from 'express';

export interface SecurityLockState {
  passHash: string;
  passSalt: string;
  sessionSigningSecret?: string;
  tokenVersion?: number;
}

export const securityLockState: SecurityLockState = {
  passHash: '',
  passSalt: '',
  sessionSigningSecret: crypto.randomBytes(32).toString('hex'),
  tokenVersion: 1,
};

const revokedSessionIds = new Set<string>();
// Keep trusted phone/browser unlocked for 90 days unless explicitly locked or passcode changed.
const SESSION_TTL_MS = 90 * 24 * 60 * 60 * 1000;

const authFailuresByIp = new Map<string, { count: number; lockedUntil: number }>();
const MAX_AUTH_FAILURES = 5;
const LOCKOUT_MS = 30 * 1000;

export function ensureSessionSigningSecret(): string {
  if (!securityLockState.sessionSigningSecret || securityLockState.sessionSigningSecret.length < 32) {
    securityLockState.sessionSigningSecret = crypto.randomBytes(32).toString('hex');
  }
  if (!Number.isFinite(Number(securityLockState.tokenVersion)) || Number(securityLockState.tokenVersion) < 1) {
    securityLockState.tokenVersion = 1;
  }
  return securityLockState.sessionSigningSecret;
}

export function getEnvPasscode(): string {
  return String(process.env.ADMIN_PASSCODE || '').trim();
}

export function isPasscodeConfigured(): boolean {
  return Boolean(getEnvPasscode() || (securityLockState.passHash && securityLockState.passSalt));
}

function hashWithSalt(passcode: string, salt: string): string {
  return crypto.scryptSync(passcode, salt, 64).toString('hex');
}

function constantTimeStringEqual(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(a).digest();
  const hashB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

export function setNewPasscode(passcode: string): { ok: boolean; error?: string } {
  const clean = String(passcode || '').trim();
  if (clean.length < 4 || clean.length > 64) {
    return { ok: false, error: 'Passcode must be between 4 and 64 characters.' };
  }
  const salt = crypto.randomBytes(16).toString('hex');
  securityLockState.passSalt = salt;
  securityLockState.passHash = hashWithSalt(clean, salt);
  securityLockState.tokenVersion = (Number(securityLockState.tokenVersion) || 1) + 1;
  ensureSessionSigningSecret();
  return { ok: true };
}

export function verifyPasscode(passcode: string): boolean {
  const clean = String(passcode || '').trim();
  if (!clean) return false;

  const envPass = getEnvPasscode();
  if (envPass) {
    return constantTimeStringEqual(clean, envPass);
  }

  if (!securityLockState.passHash || !securityLockState.passSalt) {
    return false;
  }

  const candidateHex = hashWithSalt(clean, securityLockState.passSalt);
  const a = Buffer.from(candidateHex, 'hex');
  const b = Buffer.from(securityLockState.passHash, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function issueSessionToken(): string {
  const secret = ensureSessionSigningSecret();
  const ver = Number(securityLockState.tokenVersion) || 1;
  const sid = crypto.randomBytes(12).toString('hex');
  const exp = Date.now() + SESSION_TTL_MS;
  const payload = `${sid}.${exp}.${ver}`;
  const sig = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  return `${payload}.${sig}`;
}

export function verifySessionToken(token: string | undefined | null): boolean {
  const raw = String(token || '').trim();
  if (!raw) return false;
  const parts = raw.split('.');
  if (parts.length !== 3 && parts.length !== 4) return false;

  const sid = parts[0];
  const expStr = parts[1];
  const verStr = parts.length === 4 ? parts[2] : '';
  const sig = parts.length === 4 ? parts[3] : parts[2];
  if (!sid || !expStr || !sig || revokedSessionIds.has(sid)) return false;

  if (parts.length === 4) {
    const expectedVer = String(Number(securityLockState.tokenVersion) || 1);
    if (verStr !== expectedVer) return false;
  }

  const exp = Number(expStr);
  if (!Number.isFinite(exp) || Date.now() > exp) return false;

  const payload = parts.length === 4 ? `${sid}.${expStr}.${verStr}` : `${sid}.${expStr}`;
  const secret = ensureSessionSigningSecret();
  const expectedSig = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  if (!/^[0-9a-f]+$/i.test(sig) || sig.length !== expectedSig.length) return false;
  const a = Buffer.from(sig, 'hex');
  const b = Buffer.from(expectedSig, 'hex');
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(a, b);
}

export function revokeSessionToken(token: string | undefined | null): void {
  const raw = String(token || '').trim();
  const sid = raw.split('.')[0];
  if (sid) {
    revokedSessionIds.add(sid);
    if (revokedSessionIds.size > 500) {
      const first = revokedSessionIds.values().next().value;
      if (first) revokedSessionIds.delete(first);
    }
  }
}

export function getRequestClientIp(req: Request): string {
  const fwd = String(req.headers['x-forwarded-for'] || '')
    .split(',')[0]
    .trim();
  return fwd || req.ip || 'unknown';
}

export function checkAuthRateLimit(ip: string): { allowed: boolean; retryAfterSec: number } {
  const rec = authFailuresByIp.get(ip);
  if (!rec) return { allowed: true, retryAfterSec: 0 };
  if (rec.lockedUntil > Date.now()) {
    return { allowed: false, retryAfterSec: Math.ceil((rec.lockedUntil - Date.now()) / 1000) };
  }
  return { allowed: true, retryAfterSec: 0 };
}

export function recordAuthFailure(ip: string): void {
  const now = Date.now();
  const prev = authFailuresByIp.get(ip);
  const nextCount = prev && prev.lockedUntil <= now && prev.count < MAX_AUTH_FAILURES ? prev.count + 1 : 1;
  authFailuresByIp.set(ip, {
    count: nextCount,
    lockedUntil: nextCount >= MAX_AUTH_FAILURES ? now + LOCKOUT_MS : 0,
  });
}

export function clearAuthFailure(ip: string): void {
  authFailuresByIp.delete(ip);
}

export function extractTerminalSessionToken(req: Request): string {
  const headerVal = req.headers['x-terminal-session'];
  if (Array.isArray(headerVal)) return String(headerVal[0] || '').trim();
  return String(headerVal || '').trim();
}

export function isRequestAuthenticated(req: Request): boolean {
  return verifySessionToken(extractTerminalSessionToken(req));
}

export function requireTerminalAuth(req: Request, res: Response, next: NextFunction) {
  if (isRequestAuthenticated(req)) {
    return next();
  }
  return res.status(401).json({
    success: false,
    locked: true,
    error: 'Terminal locked. Please unlock with your Security PIN.',
  });
}

export function escapeHtml(str: unknown): string {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function maskSecret(value: unknown): string {
  return String(value ?? '').trim() ? '••••••••' : '';
}

export function maskMobile(mobile: unknown): string {
  const digits = String(mobile ?? '').replace(/\D+/g, '');
  if (digits.length < 4) return '';
  return `${'*'.repeat(Math.max(4, digits.length - 4))}${digits.slice(-4)}`;
}

export function maskProxyUrl(proxyUrl: unknown): string {
  const raw = String(proxyUrl ?? '').trim();
  if (!raw) return '';
  return raw.replace(/:([^:@/]+)@/, ':••••••••@');
}
