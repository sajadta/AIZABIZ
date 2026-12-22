import { useEffect } from 'react';
import type { Order, Position } from '../types';
import { safeStorage } from '../utils/storage';

const ORDERS_KEY = 'aizabiz_persisted_orders_v3';
const TRADE_HISTORY_KEY = 'aizabiz_persisted_trade_history_v3';

const persistOrders = (key: string, value: Order[]) => {
  if (value.length > 0) {
    safeStorage.setJson(key, value);
  } else {
    safeStorage.removeItem(key);
  }
};

// Mirrors orders and permanent trade history into localStorage so a refresh keeps them.
export const usePersistedCollections = (orders: Order[], tradeHistory: Position[]) => {
  useEffect(() => {
    persistOrders(ORDERS_KEY, orders);
  }, [orders]);

  useEffect(() => {
    if (tradeHistory.length > 0) {
      safeStorage.setJson(TRADE_HISTORY_KEY, tradeHistory);
    }
  }, [tradeHistory]);
};
