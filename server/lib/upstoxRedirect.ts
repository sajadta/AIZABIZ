import { upstoxConfig } from '../state';

export interface RedirectUriRequestInfo {
  protocol?: string;
  host?: string;
}

function isLocalUrl(urlStr: string): boolean {
  const lower = urlStr.toLowerCase();
  return lower.includes('localhost') || lower.includes('127.0.0.1');
}

function normalizeCallbackUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (trimmed.endsWith('/api/market/callback') || trimmed.endsWith('/api/market/webhook')) {
    return trimmed;
  }
  return `${trimmed}/api/market/callback`;
}

/**
 * Resolves the canonical Upstox OAuth Redirect URI.
 * Prefers explicitly configured UPSTOX_REDIRECT_URI / upstoxConfig.redirectUri,
 * then APP_URL / RENDER_EXTERNAL_URL (so Shared preview URLs or localhost never
 * mismatch the Upstox Developer Console registered callback), then request host.
 */
export function resolveUpstoxRedirectUri(reqInfo?: RedirectUriRequestInfo): string {
  const saved = String(upstoxConfig.redirectUri || '').trim();
  if (saved && !isLocalUrl(saved)) {
    return saved;
  }

  const envRedirect = String(process.env.UPSTOX_REDIRECT_URI || '').trim();
  if (envRedirect) {
    return envRedirect;
  }

  const appUrl = String(process.env.APP_URL || process.env.RENDER_EXTERNAL_URL || '').trim();
  if (appUrl && !isLocalUrl(appUrl)) {
    return normalizeCallbackUrl(appUrl);
  }

  if (reqInfo?.host) {
    const proto = (reqInfo.protocol || 'https').split(',')[0].trim() || 'https';
    return `${proto}://${reqInfo.host}/api/market/callback`;
  }

  if (saved) return saved;
  return 'http://localhost:3000/api/market/callback';
}
