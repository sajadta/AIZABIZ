// Paper-mode square-off bookkeeping: closes the position, mirrors it into trade
// history, and stamps the paired buy order so the Orders tab shows real P&L.
import {
  livePositionStateTracker,
  paperOrders,
  paperPositions,
  paperTradeHistory,
  recentClosedStrikes,
  setLastTradeExitTime,
} from '../../../../state';
import { savePostgresDb } from '../../../persistence';
import { recordClosedTradeToHistory } from '../../../tradeHistoryArchive';
import { formatIstTimeString } from '../../../../lib/history/timeUtils';

export interface ClosePaperOptionParams {
  pos: any;
  finalExecExitPrice: number;
  finalGrossPnL: number;
  finalBrokerage: number;
  finalNetPnL: number;
  sellReason: string;
}

export function closePaperOptionPosition(params: ClosePaperOptionParams): void {
  const { pos, finalExecExitPrice, finalGrossPnL, finalBrokerage, finalNetPnL, sellReason } =
    params;

  const closedPos = paperPositions.find((p) => p.id === pos.id);
  if (closedPos) {
    closedPos.currentLTP = finalExecExitPrice;
    closedPos.sellPrice = finalExecExitPrice;
    closedPos.highestLTP = Math.max(
      closedPos.highestLTP || closedPos.buyPrice,
      pos.highestLTP || closedPos.buyPrice,
      finalExecExitPrice,
    );
    closedPos.pnl = finalGrossPnL;
    closedPos.realizedPnL = finalGrossPnL;
    closedPos.brokerageCharges = finalBrokerage;
    closedPos.netRealizedPnL = finalNetPnL;
    closedPos.exitReason = sellReason;
    closedPos.closeTime = new Date().toISOString();
    if (!closedPos.openTime) {
      const openMs =
        Number(closedPos.openedAtMs || 0) ||
        (/^POS(\d{12,15})/.exec(String(closedPos.id || ''))
          ? Number(/^POS(\d{12,15})/.exec(String(closedPos.id || ''))![1])
          : 0);
      if (openMs > 946684800000) {
        closedPos.openTime = new Date(openMs).toISOString();
      }
    }
    closedPos.mode = 'PAPER_TRADING';
    setLastTradeExitTime(Date.now());
    if (closedPos.instrumentKey) {
      recentClosedStrikes[closedPos.instrumentKey] = {
        exitTime: Date.now(),
        highestLTP: closedPos.highestLTP,
        buyPrice: closedPos.buyPrice,
        sellPrice: finalExecExitPrice,
        netRealizedPnL: finalNetPnL,
      };
    }
    recordClosedTradeToHistory(paperTradeHistory, closedPos);
    paperOrders.unshift({
      id: 'ORD' + Date.now(),
      orderId: 'PAP_' + Date.now().toString().slice(-6),
      positionId: closedPos.id,
      symbol: closedPos.symbol,
      instrumentKey: closedPos.instrumentKey,
      transactionType: 'SELL',
      type: 'SELL',
      orderType: 'MARKET',
      productType: closedPos.productType || 'INTRADAY',
      quantity: closedPos.quantity,
      buyPrice: closedPos.buyPrice,
      sellPrice: finalExecExitPrice,
      price: finalExecExitPrice,
      executedPrice: finalExecExitPrice,
      realizedPnL: finalGrossPnL,
      brokerageCharges: finalBrokerage,
      netRealizedPnL: finalNetPnL,
      status: 'COMPLETE',
      timestamp: formatIstTimeString(),
      time: new Date().toISOString(),
      mode: 'PAPER_TRADING',
    });
    // Also stamp the corresponding BUY order with the closed trade's exit price and P&L so Orders tab NEVER shows ₹0.00!
    const matchingBuyOrder = paperOrders.find(
      (o) =>
        o.transactionType === 'BUY' &&
        (o.positionId === closedPos.id || (o.symbol === closedPos.symbol && !o.sellPrice)),
    );
    if (matchingBuyOrder) {
      matchingBuyOrder.sellPrice = finalExecExitPrice;
      matchingBuyOrder.realizedPnL = finalGrossPnL;
      matchingBuyOrder.brokerageCharges = finalBrokerage;
      matchingBuyOrder.netRealizedPnL = finalNetPnL;
    }
  }
  const prodCode = closedPos?.product || (closedPos?.productType === 'INTRADAY' ? 'I' : 'D');
  const trackerKey = pos.instrumentKey ? `${pos.instrumentKey}|${prodCode}` : '';
  if (trackerKey) delete livePositionStateTracker[trackerKey];
  if (pos.instrumentKey) delete livePositionStateTracker[pos.instrumentKey];
  if (pos.id) delete livePositionStateTracker[pos.id];
  paperPositions.splice(0, paperPositions.length, ...paperPositions.filter((p) => p.id !== pos.id));
  savePostgresDb().catch(() => {
    /* ignore */
  });
}
