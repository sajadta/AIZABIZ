export const TERMINAL_SESSION_STORAGE_KEY = 'aizabiz_terminal_session';

let terminalSessionToken = '';
let fetchWrapped = false;
let capturedNativeFetch: typeof fetch | null = null;
const authLockedListeners = new Set<() => void>();

export interface FetchHost {
  fetch: typeof fetch;
  location?: { origin: string };
}

export function setTerminalSessionToken(token: string): void {
  terminalSessionToken = String(token || '').trim();
}

export function persistTerminalSessionToken(token: string): void {
  const clean = String(token || '').trim();
  terminalSessionToken = clean;
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      if (clean) {
        window.localStorage.setItem(TERMINAL_SESSION_STORAGE_KEY, clean);
      } else {
        window.localStorage.removeItem(TERMINAL_SESSION_STORAGE_KEY);
      }
    } catch {
      /* ignored */
    }
  }
}

export function restoreTerminalSessionToken(): string {
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      const saved = String(window.localStorage.getItem(TERMINAL_SESSION_STORAGE_KEY) || '').trim();
      if (saved) {
        terminalSessionToken = saved;
        return saved;
      }
    } catch {
      /* ignored */
    }
  }
  return terminalSessionToken;
}

export function clearTerminalSessionToken(): void {
  terminalSessionToken = '';
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.removeItem(TERMINAL_SESSION_STORAGE_KEY);
    } catch {
      /* ignored */
    }
  }
}

export function getTerminalSessionToken(): string {
  return terminalSessionToken;
}

export function hasTerminalSessionToken(): boolean {
  return terminalSessionToken.length > 0;
}

export function onTerminalAuthLocked(listener: () => void): () => void {
  authLockedListeners.add(listener);
  return () => {
    authLockedListeners.delete(listener);
  };
}

function notifyAuthLocked(): void {
  clearTerminalSessionToken();
  for (const listener of authLockedListeners) {
    try {
      listener();
    } catch {
      /* ignored */
    }
  }
}

function getOrigin(): string {
  if (typeof window !== 'undefined' && window.location?.origin) {
    return window.location.origin;
  }
  return 'http://localhost';
}

function getApiPathname(input: RequestInfo | URL): string {
  try {
    const urlStr =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const parsed = new URL(urlStr, getOrigin());
    return parsed.pathname;
  } catch {
    return '';
  }
}

export function isSameOriginApiRequest(input: RequestInfo | URL): boolean {
  try {
    const urlStr =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    if (urlStr.startsWith('/api/')) return true;
    const origin = getOrigin();
    const parsed = new URL(urlStr, origin);
    return parsed.origin === origin && parsed.pathname.startsWith('/api/');
  } catch {
    return false;
  }
}

export function buildTerminalAuthInit(
  input: RequestInfo | URL,
  init?: RequestInit,
): RequestInit | undefined {
  if (!terminalSessionToken || !isSameOriginApiRequest(input)) {
    return init;
  }
  const existingHeaders =
    init?.headers ||
    (typeof input !== 'string' && !(input instanceof URL) ? input.headers : undefined);
  const headers = new Headers(existingHeaders);
  if (!headers.has('X-Terminal-Session')) {
    headers.set('X-Terminal-Session', terminalSessionToken);
  }
  return { ...init, headers };
}

function getDefaultFetchHost(): FetchHost | null {
  if (typeof window !== 'undefined') return window as unknown as FetchHost;
  if (typeof globalThis !== 'undefined' && typeof globalThis.fetch === 'function') {
    return globalThis as unknown as FetchHost;
  }
  return null;
}

function resolveNativeFetch(host?: FetchHost | null): typeof fetch {
  if (capturedNativeFetch) return capturedNativeFetch;
  const target = host ?? getDefaultFetchHost();
  if (target && typeof target.fetch === 'function') {
    return target.fetch.bind(target);
  }
  return fetch;
}

async function handlePotentialLockedResponse(
  input: RequestInfo | URL,
  res: Response,
): Promise<Response> {
  if (res.status === 401 && isSameOriginApiRequest(input)) {
    const pathname = getApiPathname(input);
    if (
      pathname !== '/api/auth/unlock' &&
      pathname !== '/api/auth/setup' &&
      pathname !== '/api/auth/status' &&
      pathname !== '/api/auth/google'
    ) {
      try {
        const body = await res.clone().json().catch(() => null);
        if (body?.locked === true) {
          notifyAuthLocked();
        }
      } catch {
        /* ignored */
      }
    }
  }
  return res;
}

/**
 * Guaranteed authenticated fetch wrapper for same-origin /api/* calls.
 * Works even in browser/iframe sandboxes where window.fetch cannot be monkeypatched.
 */
export async function apiFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const nativeFetch = resolveNativeFetch();
  const res = await nativeFetch(input, buildTerminalAuthInit(input, init));
  return handlePotentialLockedResponse(input, res);
}

/**
 * Installs a lightweight wrapper on window.fetch via Object.defineProperty (never direct
 * assignment, which throws TypeError when Window.prototype.fetch is getter-only).
 * Returns true if the global/target fetch wrapper was installed, or false if locked/unsupported.
 */
export function installTerminalAuthFetch(customTarget?: FetchHost): boolean {
  const isDefaultTarget = !customTarget;
  if (isDefaultTarget && fetchWrapped) return true;

  const target = customTarget ?? getDefaultFetchHost();
  if (!target || typeof target.fetch !== 'function') {
    return false;
  }

  const nativeFetch = target.fetch.bind(target);
  if (isDefaultTarget && !capturedNativeFetch) {
    capturedNativeFetch = nativeFetch;
  }

  const wrappedFetch: typeof fetch = async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const res = await nativeFetch(input, buildTerminalAuthInit(input, init));
    return handlePotentialLockedResponse(input, res);
  };

  try {
    const ownDesc = Object.getOwnPropertyDescriptor(target, 'fetch');
    if (ownDesc && ownDesc.configurable === false) {
      if (isDefaultTarget) fetchWrapped = true;
      return false;
    }
    Object.defineProperty(target, 'fetch', {
      value: wrappedFetch,
      configurable: true,
      writable: true,
      enumerable: ownDesc ? ownDesc.enumerable : true,
    });
    if (isDefaultTarget) fetchWrapped = true;
    return true;
  } catch {
    if (isDefaultTarget) fetchWrapped = true;
    return false;
  }
}
