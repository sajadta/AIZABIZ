// 24x7 anti-sleep keep-alive engine for Cloud Run / Render deployments.
export function extractOrigin(rawUrl?: string): string | null {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

export function buildWakeupTargets(
  env: NodeJS.ProcessEnv,
  port: number,
): string[] {
  const candidates = [
    extractOrigin(env.APP_URL),
    extractOrigin(env.PUBLIC_URL),
    extractOrigin(env.RENDER_EXTERNAL_URL),
    extractOrigin(env.UPSTOX_REDIRECT_URI),
    `http://127.0.0.1:${port}`,
  ];
  return Array.from(new Set(candidates.filter(Boolean) as string[]));
}

export const WAKEUP_INTERVAL_MS = 3 * 60 * 1000;

export function startWakeupEngine(port: number) {
  async function executeWakeupPing() {
    const targets = buildWakeupTargets(process.env, port);

    for (const base of targets) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 8000);
      try {
        await fetch(`${base}/api/ping?t=${Date.now()}`, {
          signal: ctrl.signal,
          redirect: "manual",
          headers: {
            "User-Agent": "AIZABIZ-24x7-Wakeup-Engine/2.0",
            Accept: "application/json",
            "Cache-Control": "no-cache",
          },
        });
      } catch {
        // Ignore unreachable secondary URLs quietly
      } finally {
        clearTimeout(timer);
      }
    }
  }

  // Run initial wakeup ping 15 seconds after boot, then every 3 minutes
  setTimeout(executeWakeupPing, 15 * 1000);
  setInterval(executeWakeupPing, WAKEUP_INTERVAL_MS);
}
