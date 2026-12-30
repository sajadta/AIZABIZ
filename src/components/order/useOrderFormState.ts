import { useState, useEffect } from 'react';
import type { OrderTransactionType, OrderType, ProductType } from '../../types';
import {
  calculateTradeCharges,
  calculateAffordableLotsWithBrokerage,
} from '../../utils/indicators';
import type { OrderModalProps } from './orderTypes';
import {
  getDefaultProductTypeForOrder,
  getOrientedOrderBrackets,
  isSpotIndexInstrument,
  validateManualOrderDraft,
} from './orderRules';
import { apiFetch } from '../../utils/terminalAuth';

type OrderFormParams = Pick<
  OrderModalProps,
  | 'isOpen'
  | 'onClose'
  | 'symbol'
  | 'instrumentKey'
  | 'defaultPrice'
  | 'initialType'
  | 'defaultQuantity'
  | 'defaultLotSize'
  | 'defaultProductType'
  | 'heldQuantity'
  | 'defaultStopLoss'
  | 'defaultTarget'
  | 'availableMargin'
  | 'accessToken'
  | 'mode'
  | 'language'
  | 'onPlaceOrder'
>;

export const useOrderFormState = ({
  isOpen,
  onClose,
  symbol,
  instrumentKey,
  defaultPrice,
  initialType,
  defaultQuantity,
  defaultLotSize,
  defaultProductType,
  heldQuantity,
  defaultStopLoss,
  defaultTarget,
  availableMargin = 0,
  accessToken = '',
  mode,
  language,
  onPlaceOrder,
}: OrderFormParams) => {
  // Detect whether this instrument is an Option / F&O contract (uses Lots) or an Equity Stock (uses Shares Qty)
  const symUpper = (symbol || '').toUpperCase();
  const isSpotIndex = isSpotIndexInstrument(symbol, instrumentKey);
  const isOptionOrFo =
    /\b(CE|PE|CALL|PUT|FUT)\b/.test(symUpper) ||
    symUpper.includes('NIFTY') ||
    symUpper.includes('BANKNIFTY') ||
    symUpper.includes('FINNIFTY') ||
    symUpper.includes('MIDCP') ||
    symUpper.includes('SENSEX') ||
    symUpper.includes('BANKEX') ||
    (instrumentKey || '').includes('FO') ||
    (instrumentKey || '').includes('INDEX');

  const initialTx: OrderTransactionType = initialType || 'BUY';
  const [transactionType, setTransactionTypeState] = useState<OrderTransactionType>(initialTx);
  const [orderType, setOrderType] = useState<OrderType>('MARKET');
  const [productType, setProductType] = useState<ProductType>(() =>
    getDefaultProductTypeForOrder({
      isOptionOrFo,
      transactionType: initialTx,
      heldQuantity,
      defaultProductType,
    }),
  );
  const [lotSize, setLotSize] = useState<number>(
    defaultLotSize && defaultLotSize > 1 ? defaultLotSize : 1,
  );
  const [lotSource, setLotSource] = useState<string>('');
  const [quantity, setQuantity] = useState<number>(defaultQuantity || defaultLotSize || 1);
  const [isLoadingLot, setIsLoadingLot] = useState<boolean>(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);

  useEffect(() => {
    if (!isOpen) return;
    if (!isOptionOrFo) {
      // Equity / Delivery Stock: 1 Share unit (never Lots!)
      setLotSize(1);
      setLotSource('EQUITY_SHARES');
      setQuantity(defaultQuantity && defaultQuantity > 0 ? defaultQuantity : 1);
      setIsLoadingLot(false);
      return;
    }

    if (defaultLotSize && defaultLotSize > 1) {
      setLotSize(defaultLotSize);
      setLotSource('UPSTOX_LIVE');
      setQuantity(defaultQuantity && defaultQuantity > 0 ? defaultQuantity : defaultLotSize);
    }

    const fetchInstrumentDetails = async () => {
      setIsLoadingLot(true);
      try {
        const headers: Record<string, string> = {};
        if (accessToken && accessToken.length > 30) {
          headers['Authorization'] = `Bearer ${accessToken}`;
        }

        const qs = new URLSearchParams({ symbol });
        if (instrumentKey) qs.set('instrumentKey', instrumentKey);
        const res = await apiFetch(`/api/instrument/details?${qs.toString()}`, { headers });
        if (res.ok) {
          const data = await res.json();
          const fetchedLot = Number(data.lotSize) || defaultLotSize || 1;
          setLotSize(fetchedLot);
          setLotSource(data.source || 'UPSTOX_LIVE');
          setQuantity(defaultQuantity && defaultQuantity > 0 ? defaultQuantity : fetchedLot);
        }
      } catch {
        const fallbackLot = defaultLotSize || 1;
        setLotSize(fallbackLot);
        setQuantity(defaultQuantity || fallbackLot);
      } finally {
        setIsLoadingLot(false);
      }
    };
    fetchInstrumentDetails();
  }, [symbol, instrumentKey, isOpen, isOptionOrFo, defaultQuantity, defaultLotSize, accessToken]);

  const [price, setPrice] = useState<number>(defaultPrice || 0);
  const [triggerPrice, setTriggerPrice] = useState<number>(
    Number(((defaultPrice || 0) * 0.99).toFixed(2)),
  );
  const initialBrackets = getOrientedOrderBrackets({
    transactionType: initialTx,
    isOptionOrFo,
    price: defaultPrice || 0,
  });
  const [stopLoss, setStopLoss] = useState<number>(initialBrackets.stopLoss);
  const [target, setTarget] = useState<number>(initialBrackets.target);
  const [isAmo] = useState<boolean>(false);
  const [liveUpstoxCharges, setLiveUpstoxCharges] = useState<{
    total: number;
    brokerage: number;
    source: string;
    isLiveUpstox: boolean;
  } | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    const nextTx: OrderTransactionType = initialType || 'BUY';
    const nextBrackets = getOrientedOrderBrackets({
      transactionType: nextTx,
      isOptionOrFo,
      price: defaultPrice || 0,
    });
    setPrice(defaultPrice || 0);
    setTriggerPrice(
      Number(((defaultPrice || 0) * (nextTx === 'SELL' ? 1.01 : 0.99)).toFixed(2)),
    );
    setStopLoss(defaultStopLoss !== undefined ? defaultStopLoss : nextBrackets.stopLoss);
    setTarget(defaultTarget !== undefined ? defaultTarget : nextBrackets.target);
    setTransactionTypeState(nextTx);
    setProductType(
      getDefaultProductTypeForOrder({
        isOptionOrFo,
        transactionType: nextTx,
        heldQuantity,
        defaultProductType,
      }),
    );
    setSubmitError(null);
    setIsSubmitting(false);
  }, [
    isOpen,
    defaultPrice,
    initialType,
    defaultProductType,
    heldQuantity,
    defaultStopLoss,
    defaultTarget,
    isOptionOrFo,
  ]);

  const setTransactionType = (nextTx: OrderTransactionType) => {
    setTransactionTypeState(nextTx);
    setSubmitError(null);
    const refPx = orderType === 'MARKET' ? defaultPrice || price || 0 : price || defaultPrice || 0;
    const oriented = getOrientedOrderBrackets({
      transactionType: nextTx,
      isOptionOrFo,
      price: refPx,
    });
    setStopLoss(oriented.stopLoss);
    setTarget(oriented.target);
    setTriggerPrice(Number((refPx * (nextTx === 'SELL' ? 1.01 : 0.99)).toFixed(2)));
    if (!isOptionOrFo && nextTx === 'SELL' && !(heldQuantity && heldQuantity > 0)) {
      setProductType('INTRADAY');
    } else if (!isOptionOrFo && nextTx === 'BUY' && !defaultProductType) {
      setProductType('DELIVERY');
    }
  };

  const effectivePrice =
    orderType === 'MARKET' ? defaultPrice || price || 0 : price || defaultPrice || 0;

  useEffect(() => {
    if (!isOpen) return;
    const fetchLiveBrokerage = async () => {
      try {
        const qs = new URLSearchParams({
          instrumentToken: instrumentKey || symbol,
          quantity: String(quantity),
          price: String(effectivePrice),
          product: productType,
          transactionType: transactionType,
          roundTrip: 'true',
        });
        const headers: Record<string, string> = {};
        if (accessToken && accessToken.length > 30) {
          headers['Authorization'] = `Bearer ${accessToken}`;
        }
        const res = await apiFetch(`/api/market/brokerage?${qs.toString()}`, { headers });
        if (res.ok) {
          const json = await res.json();
          if (json?.data?.charges) {
            setLiveUpstoxCharges({
              total: Number(json.data.charges.total || 0),
              brokerage: Number(json.data.charges.brokerage || 0),
              source: json.data.source || json.source || 'UPSTOX_LIVE_API',
              isLiveUpstox: Boolean(json.isLiveUpstox),
            });
          }
        }
      } catch {
        /* ignored */
      }
    };
    fetchLiveBrokerage();
  }, [
    isOpen,
    symbol,
    instrumentKey,
    quantity,
    price,
    defaultPrice,
    orderType,
    productType,
    transactionType,
    effectivePrice,
    accessToken,
  ]);

  const currentOrderCharges = calculateTradeCharges(effectivePrice, quantity, isOptionOrFo, target);
  const baseMargin = Number(
    (effectivePrice * quantity * (productType === 'INTRADAY' && !isOptionOrFo ? 0.2 : 1)).toFixed(
      2,
    ),
  );
  const estimatedBrokerageAndTaxes =
    liveUpstoxCharges?.total && liveUpstoxCharges.total > 0
      ? liveUpstoxCharges.total
      : currentOrderCharges.roundTripCharges;
  const estimatedMargin = Number((baseMargin + estimatedBrokerageAndTaxes).toFixed(2));

  // Strict Balance Protection for both UPSTOX_LIVE and PAPER_TRADING
  const lotStep = isOptionOrFo ? lotSize || 1 : 1;
  const effectiveAvailableBalance = Number(availableMargin || 0);
  const lotAffordability = calculateAffordableLotsWithBrokerage(
    effectivePrice,
    lotStep,
    effectiveAvailableBalance,
    isOptionOrFo,
    50,
  );
  const maxAffordableLots = lotAffordability.affordableLots;
  const isInsufficientMargin =
    transactionType === 'BUY' && estimatedMargin > effectiveAvailableBalance;

  const orderDraftValidation = validateManualOrderDraft({
    symbol,
    effectivePrice,
    isSpotIndex,
    isOptionOrFo,
    transactionType,
    productType,
    heldQuantity,
    mode,
    estimatedMargin,
    effectiveAvailableBalance,
    language,
  });
  const isOrderBlocked = orderDraftValidation.blocked;
  const orderBlockedReason = orderDraftValidation.reason;
  const orderWarning = orderDraftValidation.warning;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isOrderBlocked || isSubmitting) return;
    setSubmitError(null);
    setIsSubmitting(true);
    try {
      const result = await onPlaceOrder({
        symbol,
        instrumentKey,
        transactionType,
        orderType,
        productType,
        quantity,
        price: orderType === 'MARKET' ? defaultPrice : price,
        triggerPrice: orderType.includes('SL') ? triggerPrice : undefined,
        stopLoss,
        target,
        is_amo: isAmo,
      });
      if (result && result.success === false) {
        setSubmitError(result.error || 'Order failed');
        return;
      }
      onClose();
    } finally {
      setIsSubmitting(false);
    }
  };

  return {
    isOptionOrFo,
    isSpotIndex,
    transactionType,
    setTransactionType,
    orderType,
    setOrderType,
    productType,
    setProductType,
    quantity,
    setQuantity,
    lotStep,
    isLoadingLot,
    lotSource,
    price,
    setPrice,
    triggerPrice,
    setTriggerPrice,
    stopLoss,
    setStopLoss,
    target,
    setTarget,
    liveUpstoxCharges,
    baseMargin,
    estimatedBrokerageAndTaxes,
    estimatedMargin,
    effectiveAvailableBalance,
    maxAffordableLots,
    isInsufficientMargin,
    isOrderBlocked,
    orderBlockedReason,
    orderWarning,
    submitError,
    isSubmitting,
    handleSubmit,
  };
};
