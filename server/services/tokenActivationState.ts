// Pure helpers for resolving execution mode and applying verified Upstox tokens
// without silently overriding PAPER_TRADING into real-money UPSTOX_LIVE.

export type BotExecutionMode = 'PAPER_TRADING' | 'UPSTOX_LIVE';

export interface TokenActivationProfile {
  accessToken: string;
  userName?: string;
  userEmail?: string;
  userClientCode?: string;
  tokenExpiresAt?: string;
}

export interface UpstoxTokenTarget {
  accessToken: string;
  userName: string;
  userEmail: string;
  userClientCode: string;
  tokenGeneratedAt: string;
  tokenExpiresAt: string;
}

export interface BotModeTarget {
  mode: string;
  userExplicitlySelectedMode?: boolean;
}

export function resolveExecutionModeAfterTokenActivation(
  currentMode: string | undefined,
  userExplicitlySelectedMode: boolean | undefined,
): BotExecutionMode {
  if (userExplicitlySelectedMode && currentMode === 'UPSTOX_LIVE') {
    return 'UPSTOX_LIVE';
  }
  return 'PAPER_TRADING';
}

export function applyUpstoxTokenToConfig(
  upstoxTarget: UpstoxTokenTarget,
  botTarget: BotModeTarget,
  profile: TokenActivationProfile,
): BotExecutionMode {
  upstoxTarget.accessToken = profile.accessToken;
  if (profile.userName) {
    upstoxTarget.userName = profile.userName;
  }
  if (profile.userEmail) {
    upstoxTarget.userEmail = profile.userEmail;
  }
  if (profile.userClientCode) {
    upstoxTarget.userClientCode = profile.userClientCode;
  }
  upstoxTarget.tokenGeneratedAt = new Date().toLocaleTimeString('en-IN', {
    timeZone: 'Asia/Kolkata',
  });
  upstoxTarget.tokenExpiresAt = profile.tokenExpiresAt || 'Tomorrow 03:30 AM';

  const resolvedMode = resolveExecutionModeAfterTokenActivation(
    botTarget.mode,
    botTarget.userExplicitlySelectedMode,
  );
  botTarget.mode = resolvedMode;
  return resolvedMode;
}
