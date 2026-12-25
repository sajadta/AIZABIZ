import test from 'node:test';
import assert from 'node:assert/strict';
import {
  setNewPasscode,
  verifyPasscode,
  isPasscodeConfigured,
  issueSessionToken,
  verifySessionToken,
  revokeSessionToken,
  escapeHtml,
  maskSecret,
  maskMobile,
  maskProxyUrl,
  checkAuthRateLimit,
  recordAuthFailure,
  clearAuthFailure,
  securityLockState,
} from '../lib/securityLock';
import { monitorEquityPosition } from '../services/bot/positionMonitor/equityExit';
import { evaluateCandidateCosting } from '../services/bot/entryScan/candidateCosting';
import { getCapitalTierOptionConstraints } from '../lib/optionTradeRules';
import { evaluateOptionExitRules } from '../services/bot/positionMonitor/optionExit/exitRules';
import { applyLevelConfluence } from '../../src/utils/indicators/signals/levelConfluence';
import { resolveOptionContract } from '../../src/utils/indicators/signals/optionContract';
import { buildOptionPremiumPlan } from '../../src/utils/indicators/signals/optionPremiumPlan';
import {
  buildTerminalAuthInit,
  clearTerminalSessionToken,
  installTerminalAuthFetch,
  onTerminalAuthLocked,
  setTerminalSessionToken,
} from '../../src/utils/terminalAuth';
import { resolveUpstoxRedirectUri } from '../lib/upstoxRedirect';
import { botConfig, paperPositions, paperTradeHistory, upstoxConfig } from '../state';

test('securityLock enforces salted scrypt passcode, HMAC session tokens, revocation, masking, and HTML escaping', () => {
  const prevHash = securityLockState.passHash;
  const prevSalt = securityLockState.passSalt;
  try {
    const shortRes = setNewPasscode('12');
    assert.equal(shortRes.ok, false);

    const setRes = setNewPasscode('482910');
    assert.equal(setRes.ok, true);
    assert.equal(isPasscodeConfigured(), true);
    assert.equal(verifyPasscode('482910'), true);
    assert.equal(verifyPasscode('000000'), false);

    const tok = issueSessionToken();
    assert.equal(verifySessionToken(tok), true);
    assert.equal(verifySessionToken(`${tok}tampered`), false);
    revokeSessionToken(tok);
    assert.equal(verifySessionToken(tok), false);

    assert.equal(escapeHtml('<script>alert("x")</script>'), '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
    assert.equal(maskSecret('secret-token'), '••••••••');
    assert.equal(maskSecret(''), '');
    assert.equal(maskMobile('9876543210'), '******3210');
    assert.equal(
      maskProxyUrl('socks5://user:verysecret@10.20.30.40:1080'),
      'socks5://user:••••••••@10.20.30.40:1080',
    );

    const testIp = '198.51.100.77';
    clearAuthFailure(testIp);
    for (let i = 0; i < 5; i++) recordAuthFailure(testIp);
    const limitState = checkAuthRateLimit(testIp);
    assert.equal(limitState.allowed, false);
    assert.ok(limitState.retryAfterSec >= 1);
    clearAuthFailure(testIp);
  } finally {
    securityLockState.passHash = prevHash;
    securityLockState.passSalt = prevSalt;
  }
});

test('monitorEquityPosition computes short (SELL) PnL, lowestLTP, and downward trailing SL accurately', async () => {
  const prevMode = botConfig.tradeMode;
  const prevPositions = [...paperPositions];
  const prevHistory = [...paperTradeHistory];
  try {
    botConfig.tradeMode = 'STOCKS_ONLY';
    const shortPos: any = {
      id: 'EQ_SHORT_TEST_1',
      symbol: 'INFY-EQ',
      instrumentKey: 'NSE_EQ|INFY',
      productType: 'INTRADAY',
      type: 'SELL',
      quantity: 10,
      buyPrice: 1500, // entry short price
      currentLTP: 1475, // dropped -1.67% -> +250 gross gain!
      mode: 'PAPER_TRADING',
      isOption: false,
    };
    paperPositions.push(shortPos);

    const handled = await monitorEquityPosition(shortPos, { token: '', isEodSquareOff: false });
    assert.equal(handled, true);
    assert.equal(shortPos.lowestLTP, 1475);
    assert.equal(shortPos.pnl, 250);
    assert.ok(shortPos.stopLoss < shortPos.buyPrice, `Short trailing SL must tighten below entry 1500, got ${shortPos.stopLoss}`);
    assert.equal(shortPos.target, 1462.5);
  } finally {
    botConfig.tradeMode = prevMode;
    paperPositions.length = 0;
    paperPositions.push(...prevPositions);
    paperTradeHistory.length = 0;
    paperTradeHistory.push(...prevHistory);
  }
});

test('evaluateCandidateCosting scales brokerage across affordable lots instead of locking to 1 lot', () => {
  const tier = getCapitalTierOptionConstraints(20000, true, 'NIFTY');
  const cand: any = {
    strikePrice: 25000,
    delta: 0.48,
    gamma: 0.0005,
    theta: -8,
    iv: 14,
    bidAskRatio: 1.4,
  };
  const passed = evaluateCandidateCosting({
    cand,
    signal: {
      indicators: { rvol: 1.2 },
      institutionalQuantAnalysis: { atr14: 25, nearestResistance: 25300, nearestSupport: 24700 },
    },
    isBullish: true,
    liveLtp: 25000,
    liveOptLtp: 80,
    lotSz: 65,
    compactCapCeiling: 20000,
    effectiveCapital: 20000,
    tierCfg: tier,
    calcEntryAffordableLots: () => 3,
    momentumOk: true,
    callWallStrike: 25500,
    putWallStrike: 24500,
    expiryDate: '2026-12-24',
  });
  assert.equal(passed, true);
  assert.equal(cand.possibleLots, 3);
  assert.ok(cand.estimatedBrokerage > 55, `Expected multi-lot scaled brokerage > single-lot ₹55, got ${cand.estimatedBrokerage}`);
});

test('applyLevelConfluence uses neutral RANGE_CONSOLIDATION and 50% baseline when 5-year metrics are omitted', () => {
  const res = applyLevelConfluence({
    optionMetrics: {
      ltp: 0,
      optionType: 'CE',
    },
    swingHighs: [25200],
    swingLows: [24800],
    currentLtp: 25000,
    atr14: 20,
    rvol: 1.0,
    macdHist: 0,
    move1m: 0,
    move2m: 0,
    prevClose: 25000,
    tf15m: 'NEUTRAL',
    supertrendSignal: 'BUY',
    vwapPrice: 25000,
    chartStructureEn: 'Normal',
    chartStructureMl: 'Normal',
  });
  assert.equal(res.histWinProb, 50);
  assert.equal(res.bullishPointsDelta, 0);
  assert.equal(res.bearishPointsDelta, 0);
});

test('evaluateOptionExitRules activates 0-DTE 8-min stagnation shield only on the contract actual expiry date', () => {
  const todayIst = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const baseExitParams: any = {
    ltp: 103.5,
    qty: 65,
    pnlPercent: 3.5,
    peakLtp: 103.5,
    peakGainPct: 3.5,
    peakNetProfit: 170,
    dropFromPeakPct: 0,
    posPnL: 227.5,
    posNetPnL: 170,
    roundTripTax: 57.5,
    staticStopLossPrice: 84,
    dynamicStopLossPrice: 84,
    minZeroLossPrice: 101.2,
    maxAllowedRupeeLoss: 400,
    forecastedMaxPrice: 135,
    isStaticSlConfirmed: false,
    isStaticSlBreachedNow: false,
    isInitialWiggleProtected: false,
    tradeAgeSeconds: 600,
    openedMs: Date.now() - 10 * 60 * 1000, // 10 mins held (>8m, <18m)
    isShortPosition: false,
    isMicroDeployedOpt: true,
    isSmallCapitalSafeZone: true,
    isOptionClimaxReversal: false,
    isOption1mBreakingDown: false,
    isOption1mTrendIntact: true,
    isPeakInflectionAlert: false,
    isUnderlyingAtExtremeExhaustion: false,
    isUnderlyingParametersReversing: false,
    underlyingReversalDetails: '',
    isEodSquareOff: false,
  };

  // Next week's expiry held 10m must NEVER trigger 0-DTE expiry shield
  const farExpiryRes = evaluateOptionExitRules({
    ...baseExitParams,
    pos: { symbol: 'NIFTY 25000 CE', buyPrice: 100, quantity: 65, expiryDate: '2099-12-31' },
  });
  assert.equal(farExpiryRes.shouldSell, false);

  // On non-0DTE / morning sessions, keep holding past 18m while the 1m trend remains intact
  const intactHoldRes = evaluateOptionExitRules({
    ...baseExitParams,
    openedMs: Date.now() - 19 * 60 * 1000,
    pos: { symbol: 'NIFTY 25000 CE', buyPrice: 100, quantity: 65, expiryDate: '2099-12-31' },
  });
  assert.equal(intactHoldRes.shouldSell, false);

  // Once the 1m trend weakens after >18m stagnation, lock profit before theta decay
  const regularThetaRes = evaluateOptionExitRules({
    ...baseExitParams,
    openedMs: Date.now() - 19 * 60 * 1000,
    isOption1mTrendIntact: false,
    pos: { symbol: 'NIFTY 25000 CE', buyPrice: 100, quantity: 65, expiryDate: todayIst },
  });
  assert.equal(regularThetaRes.shouldSell, true);
});

test('resolveOptionContract and buildOptionPremiumPlan never suggest a vetoed PE during bullish HOLD', () => {
  const contract = resolveOptionContract({
    symbol: 'NIFTY 50',
    signalType: 'HOLD',
    isStrongTechUptrend: false,
    isStrongTechDowntrend: false,
    totalBullishConfidence: 42,
    totalBearishConfidence: 55,
    corpScore: 10,
    optionMetrics: { ltp: 100, optionType: 'PE', strikePrice: 25900, optionSymbol: 'NIFTY 25900 PE' },
    currentLtp: 25921.8,
    strikeStep: 50,
    indexPrefix: 'NIFTY',
    isCorporateMtfBullBlocked: false,
    isCorporateMtfBearBlocked: true, // Puts vetoed!
  });
  assert.equal(contract.optType, 'CE');
  assert.equal(contract.optSymbol, 'NIFTY 25900 CE');

  const plan = buildOptionPremiumPlan({
    optSymbol: contract.optSymbol,
    indexPrefix: 'NIFTY',
    isBullish: contract.isBullish,
    atr14: 25,
    currentLtp: 25921.8,
    nearestSupport: 25850,
    nearestResistance: 26020,
    optionMetrics: { ltp: 110, optionType: 'CE', strikePrice: 25900, delta: 0.52, iv: 14 },
    stopLoss: 25840,
    target1: 26000,
    target2: 26080,
    target3: 26160,
    rationale: 'Puts strictly vetoed to prevent shorting an uptrend.',
    rationaleMalayalam: 'പുട്ട് (PE) ഒഴിവാക്കി.',
    signalType: 'HOLD',
  });
  assert.ok(plan.rationale.includes('Watchlist Strike: NIFTY 25900 CE'));
  assert.ok(!plan.rationale.includes('Selected high-momentum'));
});

test('installTerminalAuthFetch never throws on getter-only or non-configurable Window.fetch and preserves X-Terminal-Session', async () => {
  try {
    setTerminalSessionToken('sess_test_123');

    let capturedHeader = '';
    const mockNativeFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const hdrs = new Headers(init?.headers);
      capturedHeader = hdrs.get('X-Terminal-Session') || '';
      return new Response('{}', { status: 200 });
    }) as typeof fetch;

    // 1. Prototype getter-only fetch (where direct `host.fetch = ...` throws TypeError in strict mode)
    const protoHost: { fetch?: typeof fetch } = {};
    Object.defineProperty(protoHost, 'fetch', {
      get: () => mockNativeFetch,
      configurable: true,
    });
    const hostFromProto = Object.create(protoHost) as { fetch: typeof fetch };
    assert.throws(() => {
      hostFromProto.fetch = mockNativeFetch;
    }, TypeError);

    const installed = installTerminalAuthFetch(hostFromProto);
    assert.equal(installed, true);
    await hostFromProto.fetch('/api/market/config');
    assert.equal(capturedHeader, 'sess_test_123');

    // 2. Non-configurable getter-only fetch (must gracefully return false without throwing)
    const lockedHost = {} as { fetch: typeof fetch };
    Object.defineProperty(lockedHost, 'fetch', {
      get: () => mockNativeFetch,
      configurable: false,
    });
    const lockedInstalled = installTerminalAuthFetch(lockedHost);
    assert.equal(lockedInstalled, false);

    // 3. buildTerminalAuthInit attaches token only for same-origin /api/* calls
    const apiInit = buildTerminalAuthInit('/api/bot/logs');
    assert.equal(new Headers(apiInit?.headers).get('X-Terminal-Session'), 'sess_test_123');
    const externalInit = buildTerminalAuthInit('https://example.com/api/bot/logs');
    assert.equal(new Headers(externalInit?.headers).get('X-Terminal-Session'), null);

    // 4. 401 { locked: true } from /api/* notifies listeners and clears session token
    let lockNotified = 0;
    const unsubscribe = onTerminalAuthLocked(() => {
      lockNotified += 1;
    });
    const lockingHost = {
      fetch: (async () =>
        new Response(JSON.stringify({ locked: true }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        })) as typeof fetch,
    };
    assert.equal(installTerminalAuthFetch(lockingHost), true);
    setTerminalSessionToken('sess_stale_456');
    await lockingHost.fetch('/api/market/config');
    assert.equal(lockNotified, 1);
    unsubscribe();
  } finally {
    clearTerminalSessionToken();
  }
});

test('persistent sessionSigningSecret keeps sessions valid across simulated restarts and revokes on passcode change', () => {
  const prevHash = securityLockState.passHash;
  const prevSalt = securityLockState.passSalt;
  const prevSecret = securityLockState.sessionSigningSecret;
  const prevVersion = securityLockState.tokenVersion;
  try {
    securityLockState.sessionSigningSecret = 'a'.repeat(64);
    securityLockState.tokenVersion = 3;
    const setRes = setNewPasscode('559911');
    assert.equal(setRes.ok, true);
    const issuedVersion = securityLockState.tokenVersion;

    const sessionToken = issueSessionToken();
    assert.equal(verifySessionToken(sessionToken), true);

    // Simulate process restart restoring persisted securityLockState
    securityLockState.sessionSigningSecret = 'temp-other-boot-secret'.padEnd(64, '0');
    assert.equal(verifySessionToken(sessionToken), false);
    securityLockState.sessionSigningSecret = 'a'.repeat(64);
    securityLockState.tokenVersion = issuedVersion;
    assert.equal(verifySessionToken(sessionToken), true);

    // Changing passcode bumps tokenVersion and invalidates old tokens
    setNewPasscode('667788');
    assert.equal(verifySessionToken(sessionToken), false);
  } finally {
    securityLockState.passHash = prevHash;
    securityLockState.passSalt = prevSalt;
    securityLockState.sessionSigningSecret = prevSecret;
    securityLockState.tokenVersion = prevVersion;
  }
});

test('resolveUpstoxRedirectUri prefers canonical APP_URL over localhost or alternate preview hosts', () => {
  const prevSaved = upstoxConfig.redirectUri;
  const prevEnvRedirect = process.env.UPSTOX_REDIRECT_URI;
  const prevAppUrl = process.env.APP_URL;
  try {
    upstoxConfig.redirectUri = 'http://localhost:3000/api/market/callback';
    delete process.env.UPSTOX_REDIRECT_URI;
    process.env.APP_URL = 'https://ais-dev-example.run.app';

    assert.equal(
      resolveUpstoxRedirectUri({ protocol: 'https', host: 'ais-pre-other.run.app' }),
      'https://ais-dev-example.run.app/api/market/callback',
    );

    upstoxConfig.redirectUri = 'https://custom-broker-callback.example.com/api/market/callback';
    assert.equal(
      resolveUpstoxRedirectUri({ protocol: 'http', host: 'localhost:3000' }),
      'https://custom-broker-callback.example.com/api/market/callback',
    );
  } finally {
    upstoxConfig.redirectUri = prevSaved;
    if (prevEnvRedirect === undefined) delete process.env.UPSTOX_REDIRECT_URI;
    else process.env.UPSTOX_REDIRECT_URI = prevEnvRedirect;
    if (prevAppUrl === undefined) delete process.env.APP_URL;
    else process.env.APP_URL = prevAppUrl;
  }
});
