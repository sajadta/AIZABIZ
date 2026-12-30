import { useCallback } from 'react';
import type {
  BotLog,
  ExecutionMode,
  Holding,
  Order,
  OrderTransactionType,
  OrderType,
  Position,
  ProductType,
  StockQuote,
} from '../types';
import { soundEngine } from '../utils/audioAlerts';
import { apiFetch } from '../utils/terminalAuth';
import { formatIstTime } from '../utils/istTime';

export interface OrderDraft {
  symbol: string;
  instrumentKey?: string;
  transactionType: OrderTransactionType;
  orderType: OrderType;
  productType: ProductType;
  quantity: number;
  price: number;
  triggerPrice?: number;
  stopLoss?: number;
  target?: number;
}

interface UseOrderPlacementParams {
  mode: ExecutionMode;
  accessToken: string;
  quotes: StockQuote[];
  holdings: Holding[];
  positions: Position[];
  soundEnabled: boolean;
  setOrders: React.Dispatch<React.SetStateAction<Order[]>>;
  setPositions: React.Dispatch<React.SetStateAction<Position[]>>;
  setBotLogs: React.Dispatch<React.SetStateAction<BotLog[]>>;
  setIsOrderModalOpen: React.Dispatch<React.SetStateAction<boolean>>;
  squareOffPosition: (positionId: string) => void;
  fetchHoldings: () => void | Promise<void>;
  fetchLivePositions: () => void | Promise<void>;
}

const resolveInstrumentKey = (
  orderData: OrderDraft,
  holdings: Holding[],
  quotes: StockQuote[],
): string => {
  const matchedHolding = holdings.find((h) => h.symbol === orderData.symbol);
  const matchedQuote = quotes.find((q) => q.symbol === orderData.symbol);
  const isOption = /\b(CE|PE)\b/i.test(orderData.symbol);
  return (
    orderData.instrumentKey ||
    matchedHolding?.instrumentKey ||
    matchedQuote?.instrumentKey ||
    (isOption ? `NSE_FO|${orderData.symbol}` : `NSE_EQ|${orderData.symbol}`)
  );
};

export const useOrderPlacement = ({
  mode,
  accessToken,
  quotes,
  holdings,
  positions,
  soundEnabled,
  setOrders,
  setPositions,
  setBotLogs,
  setIsOrderModalOpen,
  squareOffPosition,
  fetchHoldings,
  fetchLivePositions,
}: UseOrderPlacementParams) => {
  const handlePlaceOrder = useCallback(
    async (
      orderData: OrderDraft,
    ): Promise<{ success: boolean; error?: string }> => {
      const executedPrice = orderData.price;
      if (executedPrice <= 0 && mode === 'PAPER_TRADING') {
        return { success: false, error: 'Order price must be greater than ₹0.' };
      }

      const resolvedInstrumentKey = resolveInstrumentKey(orderData, holdings, quotes);
      let serverHandled = false;

      try {
        const orderHeaders: Record<string, string> = { 'Content-Type': 'application/json' };
        if (accessToken) orderHeaders['Authorization'] = `Bearer ${accessToken}`;

        const res = await apiFetch('/api/trading/order', {
          method: 'POST',
          headers: orderHeaders,
          body: JSON.stringify({
            mode,
            symbol: orderData.symbol,
            instrumentKey: resolvedInstrumentKey,
            productType: orderData.productType,
            orderType: orderData.orderType,
            initialType: orderData.transactionType,
            quantity: orderData.quantity,
            price: mode === 'UPSTOX_LIVE' && orderData.orderType === 'MARKET' ? 0 : executedPrice,
            triggerPrice: orderData.triggerPrice || 0,
            stopLoss: orderData.stopLoss,
            target: orderData.target,
          }),
        });
        const data = await res.json();
        if (!res.ok || !data.success) {
          const errMsg = data.error || 'Order rejected';
          setBotLogs((prev) => [
            {
              id: Date.now().toString(),
              timestamp: formatIstTime(),
              message: `[ORDER ERROR] ${errMsg}`,
              type: 'ERROR',
            },
            ...prev.slice(0, 199),
          ]);
          return { success: false, error: errMsg };
        }
        serverHandled = true;
        if (mode === 'UPSTOX_LIVE') {
          await fetchHoldings();
        }
        await fetchLivePositions();
      } catch (err: unknown) {
        if (mode === 'UPSTOX_LIVE') {
          return {
            success: false,
            error: err instanceof Error ? err.message : 'Network error while placing live order',
          };
        }
      }

      if (serverHandled) {
        if (soundEnabled) {
          soundEngine.play('ORDER_FILLED');
        }
        setIsOrderModalOpen(false);
        return { success: true };
      }

      const newOrder: Order = {
        id: `ord_${Date.now()}`,
        orderId: `UP_${Date.now().toString().slice(-6)}`,
        symbol: orderData.symbol,
        instrumentKey: resolvedInstrumentKey,
        transactionType: orderData.transactionType,
        orderType: orderData.orderType,
        productType: orderData.productType,
        quantity: orderData.quantity,
        price: orderData.price,
        executedPrice,
        status: 'COMPLETE',
        timestamp: formatIstTime(),
        mode,
      };
      setOrders((prev) => [newOrder, ...prev]);

      if (orderData.transactionType === 'SELL') {
        const existing = positions.find(
          (p) => p.symbol === orderData.symbol && (p.type || 'BUY') !== 'SELL',
        );
        if (existing) {
          squareOffPosition(existing.id);
          setIsOrderModalOpen(false);
          return { success: true };
        }
      }

      const newPos: Position = {
        id: `pos_${Date.now()}`,
        symbol: orderData.symbol,
        instrumentKey: resolvedInstrumentKey,
        productType: orderData.productType,
        type: orderData.transactionType,
        quantity: orderData.quantity,
        buyPrice: executedPrice,
        currentLTP: executedPrice,
        pnl: 0,
        pnlPercent: 0,
        stopLoss: orderData.stopLoss,
        target: orderData.target,
        mode,
        openedAt: formatIstTime(),
        openedAtMs: Date.now(),
      };
      setPositions((prev) => [newPos, ...prev]);

      if (soundEnabled) {
        soundEngine.play('ORDER_FILLED');
      }
      setIsOrderModalOpen(false);
      return { success: true };
    },
    [
      mode,
      accessToken,
      quotes,
      holdings,
      positions,
      soundEnabled,
      setOrders,
      setPositions,
      setBotLogs,
      setIsOrderModalOpen,
      squareOffPosition,
      fetchHoldings,
      fetchLivePositions,
    ],
  );

  return { handlePlaceOrder };
};
