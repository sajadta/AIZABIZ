// Bot tick position phase: delegates each active position to the option or equity
// exit engine (trailing stops, peak-lock, theta-decay exits, live square-off).
import { botSignals, getLastTradeExitTime, getCachedUpstoxLiveMargin } from '../../state';
import { getUnderlyingOptionInstrumentKey, shouldHoldOvernightBTST } from '../../lib/instruments';
import { handleShortOptionExit, isShortOptionPosition } from './positionMonitor/shortOptionExit';
import { monitorEquityPosition } from './positionMonitor/equityExit';
import { monitorOptionPosition } from './positionMonitor/optionExit';

export async function monitorActivePositions(ctx: {
  token: string;
  activePositions: any[];
  liveQuotesMap: any;
  isEodSquareOff: boolean;
}): Promise<void> {
  const { token, activePositions, liveQuotesMap, isEodSquareOff } = ctx;
  for (const pos of activePositions) {
    let quoteObj = liveQuotesMap[pos.instrumentKey];
    if (!quoteObj) {
      quoteObj = Object.values(liveQuotesMap).find(
        (q: any) => q && q.instrument_token === pos.instrumentKey,
      );
    }
    if (quoteObj && Number(quoteObj.last_price) > 0) {
      const openedAtMsNum = Number(pos.openedAtMs || 0);
      const quoteReceivedAtMs = Number(quoteObj._receivedAtMs || 0);
      const isStalePreEntryQuote =
        openedAtMsNum > 0 && quoteReceivedAtMs > 0 && quoteReceivedAtMs < openedAtMsNum;
      // Fix: Do not update currentLTP from a pre-entry stale quote OR an underlying index price spike (>50x buyPrice)
      if (isStalePreEntryQuote) {
        quoteObj = undefined;
      } else if (pos.isOption && quoteObj.last_price > pos.buyPrice * 50) {
        // Probably underlying index price instead of option premium
      } else {
        pos.currentLTP = Number(quoteObj.last_price);
        const isShortPos = pos.type === 'SELL' || pos.transactionType === 'SELL';
        pos.pnl = Number(
          (
            (isShortPos ? pos.buyPrice - pos.currentLTP : pos.currentLTP - pos.buyPrice) *
            pos.quantity
          ).toFixed(2),
        );
      }
    }

    const underlyingKeyForPos =
      pos.underlyingInstrumentKey || getUnderlyingOptionInstrumentKey(pos.symbol || '');
    const latestUnderlyingSig = botSignals.find(
      (s) =>
        s.underlyingInstrumentKey === underlyingKeyForPos ||
        getUnderlyingOptionInstrumentKey(s.symbol || '') === underlyingKeyForPos,
    );
    const isBtstHoldRecommended =
      pos.productType === 'DELIVERY' && shouldHoldOvernightBTST(pos, latestUnderlyingSig);
    pos.isBtstHoldRecommended = isBtstHoldRecommended;

    // Option-selling positions run their own theta-decay exit engine.
    if (isShortOptionPosition(pos)) {
      await handleShortOptionExit(pos, { token, isEodSquareOff, isBtstHoldRecommended });
      continue;
    }

    const isOptionSym = /(?:\b|\d)(CE|PE)(?:\b|$)/i.test(String(pos.symbol || ''));
    const isBuySide = (pos.type || pos.transactionType || 'BUY').toUpperCase() !== 'SELL';
    if ((isBuySide && isOptionSym) || pos.isOption) {
      await monitorOptionPosition(pos, {
        token,
        isEodSquareOff,
        isBtstHoldRecommended,
        quoteObj,
        latestUnderlyingSig,
        activePositions,
        liveQuotesMap,
      });
      continue;
    }

    // Dedicated Equity Stocks (Cash & Intraday) Position & Trailing Profit Lock Engine
    if (await monitorEquityPosition(pos, { token, isEodSquareOff })) {
      continue;
    }
  }
}
