import test from 'node:test';
import assert from 'node:assert/strict';

import https from 'https';
import { EventEmitter } from 'events';
import { isRunningUnderTest } from '../lib/testEnv';
import { sendTelegramNotification } from '../services/notifications';
import {
  botConfig,
  botLogs,
  paperOrders,
  paperPositions,
  paperTradeHistory,
  recentClosedStrikes,
  upstoxConfig,
} from '../state';
import { handleShortOptionExit } from '../services/bot/positionMonitor/shortOptionExit';
import { monitorOptionPosition } from '../services/bot/positionMonitor/optionExit';
import { executeTopCandidates } from '../services/bot/entryScan/executeCandidates';
import { sanitizeLoadedState } from '../services/persistenceSanitize';

function resetSharedState() {
  paperOrders.length = 0;
  paperPositions.length = 0;
  paperTradeHistory.length = 0;
  botLogs.length = 0;
  for (const k of Object.keys(recentClosedStrikes)) {
    delete recentClosedStrikes[k];
  }
}

function withMockedOrderTransport(
  onOrderBody: (body: any) => { statusCode?: number; body: any },
  fn: () => Promise<void>,
): Promise<void> {
  const prevProxyUrl = upstoxConfig.outboundProxyUrl;
  const prevHttpsRequest = https.request;
  upstoxConfig.outboundProxyUrl = 'DIRECT';

  (https as any).request = (_url: any, _opts: any, cb?: (res: any) => void) => {
    const req = new EventEmitter() as any;
    let rawReq = '';
    req.setTimeout = () => req;
    req.destroy = () => req;
    req.write = (chunk: any) => {
      rawReq += String(chunk || '');
    };
    req.end = () => {
      queueMicrotask(() => {
        let parsedBody: any = {};
        try {
          parsedBody = rawReq ? JSON.parse(rawReq) : {};
        } catch {
          parsedBody = {};
        }
        const reply = onOrderBody(parsedBody);
        const res = new EventEmitter() as any;
        res.statusCode = reply.statusCode ?? 400;
        if (cb) cb(res);
        res.emit('data', JSON.stringify(reply.body));
        res.emit('end');
      });
    };
    return req;
  };

  return fn().finally(() => {
    (https as any).request = prevHttpsRequest;
    upstoxConfig.outboundProxyUrl = prevProxyUrl;
  });
}

test('sendTelegramNotification is suppressed automatically during test runs unless forced with mock transport', async () => {
  assert.equal(isRunningUnderTest(), true);

  const prevEnabled = botConfig.telegramAlertsEnabled;
  const prevToken = botConfig.telegramBotToken;
  const prevChat = botConfig.telegramChatId;
  const prevFetch = globalThis.fetch;

  let realNetworkCalled = 0;
  let forcedCalls = 0;
  try {
    botConfig.telegramAlertsEnabled = true;
    botConfig.telegramBotToken = 'test-bot-token';
    botConfig.telegramChatId = '123456';

    globalThis.fetch = (async () => {
      realNetworkCalled++;
      return new Response('{}', { status: 200 });
    }) as typeof fetch;

    await sendTelegramNotification('Simulated test trade message');
    assert.equal(realNetworkCalled, 0, 'test runner must never fire real Telegram notifications');

    await sendTelegramNotification('Mocked transport message', {
      forceInTest: true,
      transport: (async (url, init) => {
        forcedCalls++;
        assert.match(String(url), /api\.telegram\.org\/bottest-bot-token\/sendMessage/);
        const parsed = JSON.parse(String(init?.body || '{}'));
        assert.equal(parsed.chat_id, '123456');
        assert.equal(parsed.text, 'Mocked transport message');
        return new Response('{"ok":true}', { status: 200 });
      }) as typeof fetch,
    });
    assert.equal(forcedCalls, 1);
  } finally {
    globalThis.fetch = prevFetch;
    botConfig.telegramAlertsEnabled = prevEnabled;
    botConfig.telegramBotToken = prevToken;
    botConfig.telegramChatId = prevChat;
  }
});

test('handleShortOptionExit records paper BUY-back order, stamps opening SELL order, and aligns brokerage', async () => {
  resetSharedState();
  const posId = 'POS_SHORT_SYNC_1';
  const openingSellOrder: any = {
    id: 'ORD_SELL_OPEN_1',
    orderId: 'PAP_OPEN_1',
    positionId: posId,
    symbol: 'NIFTY 25000 CE',
    instrumentKey: 'NSE_FO|NIFTY25000CE_SYNC',
    transactionType: 'SELL',
    type: 'SELL',
    orderType: 'MARKET',
    productType: 'INTRADAY',
    quantity: 75,
    buyPrice: 100,
    price: 100,
    executedPrice: 100,
    status: 'COMPLETE',
    mode: 'PAPER_TRADING',
  };
  paperOrders.push(openingSellOrder);

  const shortPos: any = {
    id: posId,
    symbol: 'NIFTY 25000 CE',
    instrumentKey: 'NSE_FO|NIFTY25000CE_SYNC',
    type: 'SELL',
    transactionType: 'SELL',
    isOption: true,
    buyPrice: 100,
    currentLTP: 40,
    quantity: 75,
    mode: 'PAPER_TRADING',
    productType: 'INTRADAY',
  };
  paperPositions.push(shortPos);

  const exited = await handleShortOptionExit(shortPos, {
    token: '',
    isEodSquareOff: false,
    isBtstHoldRecommended: false,
  });

  assert.equal(exited, true);
  assert.equal(paperPositions.length, 0);
  assert.equal(paperTradeHistory.length, 1);
  assert.equal(paperOrders.length, 2, 'closing BUY order must be added alongside opening SELL order');

  const closingOrder = paperOrders[0];
  assert.equal(closingOrder.transactionType, 'BUY');
  assert.equal(closingOrder.positionId, posId);
  assert.equal(closingOrder.buyPrice, 100);
  assert.equal(closingOrder.sellPrice, 40);
  assert.equal(closingOrder.netRealizedPnL, paperTradeHistory[0].netRealizedPnL);
  assert.equal(closingOrder.brokerageCharges, paperTradeHistory[0].brokerageCharges);

  assert.equal(openingSellOrder.sellPrice, 40);
  assert.equal(openingSellOrder.netRealizedPnL, paperTradeHistory[0].netRealizedPnL);
});

test('failed UPSTOX_LIVE exits never stamp recentClosedStrikes or false-success botLogs', async () => {
  resetSharedState();
  const prevMode = botConfig.mode;

  try {
    botConfig.mode = 'UPSTOX_LIVE';
    await withMockedOrderTransport(
      () => ({
        statusCode: 400,
        body: { status: 'error', errors: [{ message: 'Insufficient margin or order rejected' }] },
      }),
      async () => {
        const liveShortPos: any = {
          id: 'LIVE_SHORT_FAIL_1',
          symbol: 'NIFTY 25000 PE',
          instrumentKey: 'NSE_FO|LIVE_SHORT_FAIL',
          type: 'SELL',
          transactionType: 'SELL',
          isOption: true,
          buyPrice: 100,
          currentLTP: 40,
          quantity: 75,
          mode: 'UPSTOX_LIVE',
          productType: 'DELIVERY',
        };
        const shortOk = await handleShortOptionExit(liveShortPos, {
          token: 'valid-live-token-for-unit-test',
          isEodSquareOff: false,
          isBtstHoldRecommended: false,
        });
        assert.equal(shortOk, false);
        assert.equal(recentClosedStrikes['NSE_FO|LIVE_SHORT_FAIL'], undefined);
        assert.equal(botLogs.some((l) => l.type === 'SUCCESS'), false);

        botLogs.length = 0;
        const liveLongPos: any = {
          id: 'LIVE_LONG_FAIL_1',
          openedAtMs: Date.now() - 120_000,
          symbol: 'SENSEX 84500 CE',
          instrumentKey: 'BSE_FO|LIVE_LONG_FAIL',
          type: 'BUY',
          isOption: true,
          buyPrice: 300,
          currentLTP: 200,
          highestLTP: 300,
          quantity: 20,
          mode: 'UPSTOX_LIVE',
          productType: 'DELIVERY',
        };
        await monitorOptionPosition(liveLongPos, {
          token: 'valid-live-token-for-unit-test',
          isEodSquareOff: false,
          isBtstHoldRecommended: false,
          quoteObj: undefined,
          latestUnderlyingSig: undefined,
          activePositions: [liveLongPos],
        });
        assert.equal(recentClosedStrikes['BSE_FO|LIVE_LONG_FAIL'], undefined);
        assert.equal(
          botLogs.some((l) => String(l.message || '').includes('PROFIT LOCKED')),
          false,
        );
      },
    );
  } finally {
    botConfig.mode = prevMode;
  }
});

test('executeTopCandidates does not deduct live margin when executeLiveEntry order is rejected', async () => {
  resetSharedState();
  const prevMode = botConfig.mode;
  const prevTradeMode = botConfig.tradeMode;
  const prevMaxConcurrent = botConfig.maxConcurrentTrades;

  const placedInstruments: string[] = [];
  try {
    botConfig.mode = 'UPSTOX_LIVE';
    botConfig.tradeMode = 'OPTIONS_ONLY';
    botConfig.maxConcurrentTrades = 2;

    const makeCand = (idxSymbol: string, instKey: string, score: number): any => ({
      idx: { symbol: idxSymbol, instrumentKey: `NSE_INDEX|${idxSymbol}` },
      signal: { confidenceScore: 88, underlyingInstrumentKey: `NSE_INDEX|${idxSymbol}` },
      optionSymbol: `${idxSymbol} 25000 CE`,
      optInstrumentKey: instKey,
      optionPrice: 120,
      lotSize: 75,
      targetQuantity: 75,
      affordableLots: 1,
      totalTradeCost: 9000,
      totalTradeBrokerage: 65,
      entryRequiredCash: 9000,
      totalRequiredCashWithBrokerage: 9065,
      expectedNetProfit: 900,
      alphaOpportunityScore: score,
      execOrderType: 'MARKET',
      execTransactionType: 'BUY',
      effectiveStopLoss: 100,
      effectiveTarget1: 145,
      limitPriceWithSlippageGuard: 122,
      isEquityTrade: false,
      isOptionSellingEntry: false,
      isBullish: true,
    });

    await withMockedOrderTransport(
      (body) => {
        placedInstruments.push(body.instrument_token);
        return {
          statusCode: 400,
          body: { status: 'error', errors: [{ message: 'Order rejected' }] },
        };
      },
      async () => {
        await executeTopCandidates({
          token: 'valid-live-token-for-unit-test',
          marketAlphaCandidates: [
            makeCand('NIFTY', 'NSE_FO|CAND1', 92),
            makeCand('BANKNIFTY', 'NSE_FO|CAND2', 85),
          ],
          activePositions: [],
          maxAllowedConcurrent: 2,
          isDailyTradeLimitReached: false,
          isInPostExitCooldown: false,
          isTradingDay: true,
          isTradingHours: true,
          liveAvailableMargin: 10000,
        });
      },
    );

    assert.deepEqual(placedInstruments, ['NSE_FO|CAND1']);
    assert.equal(
      botLogs.some((l) => String(l.message || '').includes('[LIVE CAPITAL GUARD]')),
      false,
      'CAND2 must not be blocked by capital guard after CAND1 rejection',
    );
  } finally {
    botConfig.mode = prevMode;
    botConfig.tradeMode = prevTradeMode;
    botConfig.maxConcurrentTrades = prevMaxConcurrent;
  }
});

test('sanitizeLoadedState keeps legitimate ₹100 option positions and matches orders within same mode only', () => {
  resetSharedState();
  paperPositions.push({
    id: 'POS_100_REAL',
    symbol: 'NIFTY 25000 CE',
    instrumentKey: 'NSE_FO|NIFTY100REAL',
    quantity: 75,
    buyPrice: 100,
    currentLTP: 100,
    mode: 'PAPER_TRADING',
    isOption: true,
  });

  paperTradeHistory.push({
    id: 'HIST_LIVE_1',
    symbol: 'NIFTY 25000 CE',
    instrumentKey: 'NSE_FO|NIFTY25000CE',
    quantity: 75,
    buyPrice: 100,
    sellPrice: 130,
    realizedPnL: 2250,
    closeTime: new Date().toISOString(),
    mode: 'UPSTOX_LIVE',
    type: 'BUY',
    isOption: true,
  });

  paperOrders.push({
    id: 'ORD_PAPER_1',
    positionId: 'POS_100_REAL',
    symbol: 'NIFTY 25000 CE',
    transactionType: 'BUY',
    quantity: 75,
    price: 100,
    executedPrice: 100,
    time: new Date().toISOString(),
    mode: 'PAPER_TRADING',
  });

  sanitizeLoadedState();

  assert.equal(paperPositions.length, 1, 'real ₹100 option position must not be deleted');
  assert.equal(paperOrders.length, 1, 'real ₹100 option order must not be deleted');
  assert.equal(
    paperOrders[0].positionId,
    'POS_100_REAL',
    'PAPER_TRADING order must not cross-match against UPSTOX_LIVE trade history',
  );
  assert.equal(paperOrders[0].sellPrice, undefined);
});
