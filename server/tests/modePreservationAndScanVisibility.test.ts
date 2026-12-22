import test from 'node:test';
import assert from 'node:assert/strict';
import { botConfig, upstoxConfig } from '../state';
import {
  applyUpstoxTokenToConfig,
  resolveExecutionModeAfterTokenActivation,
} from '../services/tokenActivationState';
import { sanitizeLoadedState } from '../services/persistenceSanitize';
import {
  buildCapitalShortfallLogMessage,
  buildMarketScanStatusLog,
  shouldEmitThrottledLog,
} from '../services/bot/entryScan/scanVisibility';
import { makeMockJwt } from './helpers';

test('resolveExecutionModeAfterTokenActivation keeps PAPER_TRADING unless user explicitly chose UPSTOX_LIVE', () => {
  assert.equal(resolveExecutionModeAfterTokenActivation('PAPER_TRADING', false), 'PAPER_TRADING');
  assert.equal(resolveExecutionModeAfterTokenActivation('UPSTOX_LIVE', false), 'PAPER_TRADING');
  assert.equal(resolveExecutionModeAfterTokenActivation(undefined, false), 'PAPER_TRADING');
  assert.equal(resolveExecutionModeAfterTokenActivation('PAPER_TRADING', true), 'PAPER_TRADING');
  assert.equal(resolveExecutionModeAfterTokenActivation('UPSTOX_LIVE', true), 'UPSTOX_LIVE');
});

test('applyUpstoxTokenToConfig activates market token without silently flipping PAPER_TRADING to UPSTOX_LIVE', () => {
  const targetUpstox = {
    accessToken: '',
    userName: '',
    userEmail: '',
    userClientCode: '',
    tokenGeneratedAt: '',
    tokenExpiresAt: '',
  };
  const targetBot = {
    mode: 'PAPER_TRADING',
    userExplicitlySelectedMode: false,
  };

  const resolved = applyUpstoxTokenToConfig(targetUpstox, targetBot, {
    accessToken: 'tok_abc_123456789012345678901234567890',
    userName: 'Test Trader',
    userEmail: 'test@example.com',
    userClientCode: '5VCABX',
  });

  assert.equal(resolved, 'PAPER_TRADING');
  assert.equal(targetBot.mode, 'PAPER_TRADING');
  assert.equal(targetUpstox.accessToken, 'tok_abc_123456789012345678901234567890');
  assert.equal(targetUpstox.userName, 'Test Trader');
  assert.equal(targetUpstox.userClientCode, '5VCABX');
  assert.ok(targetUpstox.tokenGeneratedAt.length > 0);

  // Explicit UPSTOX_LIVE stays UPSTOX_LIVE across token renewal
  targetBot.mode = 'UPSTOX_LIVE';
  targetBot.userExplicitlySelectedMode = true;
  const liveResolved = applyUpstoxTokenToConfig(targetUpstox, targetBot, {
    accessToken: 'tok_xyz_123456789012345678901234567890',
  });
  assert.equal(liveResolved, 'UPSTOX_LIVE');
  assert.equal(targetBot.mode, 'UPSTOX_LIVE');
});

test('sanitizeLoadedState restores PAPER_TRADING from legacy implicit UPSTOX_LIVE state', () => {
  const prevMode = botConfig.mode;
  const prevExplicit = botConfig.userExplicitlySelectedMode;
  const prevToken = upstoxConfig.accessToken;

  try {
    upstoxConfig.accessToken = makeMockJwt(Math.floor(Date.now() / 1000) + 3600);
    botConfig.mode = 'UPSTOX_LIVE';
    botConfig.userExplicitlySelectedMode = false;

    sanitizeLoadedState();
    assert.equal(botConfig.mode, 'PAPER_TRADING');

    botConfig.mode = 'UPSTOX_LIVE';
    botConfig.userExplicitlySelectedMode = true;
    sanitizeLoadedState();
    assert.equal(botConfig.mode, 'UPSTOX_LIVE');
  } finally {
    botConfig.mode = prevMode;
    botConfig.userExplicitlySelectedMode = prevExplicit;
    upstoxConfig.accessToken = prevToken;
  }
});

test('scanVisibility logs throttled capital shortfall across all indices and builds idle market summary', () => {
  const throttleMap: Record<string, number> = {};
  assert.equal(shouldEmitThrottledLog(throttleMap, 'MIDCPNIFTY', 1_000_000, 300_000), true);
  assert.equal(shouldEmitThrottledLog(throttleMap, 'MIDCPNIFTY', 1_010_000, 300_000), false);
  assert.equal(shouldEmitThrottledLog(throttleMap, 'NIFTY BANK', 1_010_000, 300_000), true);
  assert.equal(shouldEmitThrottledLog(throttleMap, 'MIDCPNIFTY', 1_305_000, 300_000), true);

  const shortfallMsg = buildCapitalShortfallLogMessage({
    mode: 'PAPER_TRADING',
    symbol: 'MIDCPNIFTY',
    strikePrice: 14625,
    optType: 'CE',
    ltp: 132,
    requiredCash: 15957,
    availableCash: 10405.74,
  });
  assert.match(shortfallMsg, /PAPER CAPITAL GUARD/);
  assert.match(shortfallMsg, /MIDCPNIFTY/);
  assert.match(shortfallMsg, /14625 CE/);
  assert.match(shortfallMsg, /15,957/);
  assert.match(shortfallMsg, /10405\.74/);

  const summary = buildMarketScanStatusLog({
    mode: 'PAPER_TRADING',
    effectiveCapital: 10405.74,
    dailyLossLocked: false,
    isInPostExitCooldown: false,
    rows: [
      { symbol: 'NIFTY 50', signalType: 'HOLD', trend15m: 'NEUTRAL', statusTextEn: 'Consolidation' },
      {
        symbol: 'MIDCPNIFTY',
        signalType: 'HOLD',
        trend15m: 'BULLISH',
        totalRequiredCashWithBrokerage: 15957,
        statusTextEn: 'Insufficient Funds: 1 Lot needs ₹15,957',
      },
    ],
  });
  assert.ok(summary);
  assert.match(summary, /PAPER_TRADING \(₹10405\.74\)/);
  assert.match(summary, /NIFTY 50: HOLD/);
  assert.match(summary, /MIDCPNIFTY: Cap Shortfall \(₹15,957\)/);
});
