import type { ExecutionMode, Language, OrderTransactionType, ProductType } from '../../types';

const OPTION_OR_FUT_TOKEN_RE = /\b(CE|PE|CALL|PUT|FUT)\b|\d\s*(CE|PE)$/i;
const SPOT_INDEX_NAME_RE =
  /^(NIFTY\s*50|NIFTY|BANKNIFTY|NIFTY\s*BANK|FINNIFTY|NIFTY\s*FIN\s*SERVICE|MIDCPNIFTY|NIFTY\s*MID\s*SELECT|SENSEX|BANKEX|INDIA\s*VIX|US500|SPX|S&P\s*500)$/i;

export function isSpotIndexInstrument(symbol?: string, instrumentKey?: string): boolean {
  const sym = String(symbol || '').trim();
  const key = String(instrumentKey || '').trim().toUpperCase();

  if (OPTION_OR_FUT_TOKEN_RE.test(sym) || OPTION_OR_FUT_TOKEN_RE.test(key)) {
    return false;
  }
  if (key.startsWith('NSE_FO|') || key.startsWith('BSE_FO|') || key.startsWith('MCX_FO|')) {
    return false;
  }
  if (key.startsWith('NSE_INDEX|') || key.startsWith('BSE_INDEX|') || key.startsWith('GLOBAL_INDEX|')) {
    return true;
  }
  return SPOT_INDEX_NAME_RE.test(sym);
}

export function getDefaultProductTypeForOrder(params: {
  isOptionOrFo: boolean;
  transactionType: OrderTransactionType;
  heldQuantity?: number;
  defaultProductType?: ProductType;
}): ProductType {
  const { isOptionOrFo, transactionType, heldQuantity, defaultProductType } = params;
  if (defaultProductType) return defaultProductType;
  if (heldQuantity && heldQuantity > 0) return 'DELIVERY';
  if (isOptionOrFo) return 'INTRADAY';
  if (transactionType === 'SELL') return 'INTRADAY';
  return 'DELIVERY';
}

export function getOrientedOrderBrackets(params: {
  transactionType: OrderTransactionType;
  isOptionOrFo: boolean;
  price: number;
}): { stopLoss: number; target: number } {
  const px = Math.max(0, Number(params.price || 0));
  if (params.transactionType === 'SELL') {
    const slRatio = params.isOptionOrFo ? 1.15 : 1.05;
    const tgtRatio = params.isOptionOrFo ? 0.55 : 0.9;
    return {
      stopLoss: Number((px * slRatio).toFixed(2)),
      target: Number((px * tgtRatio).toFixed(2)),
    };
  }
  const slRatio = params.isOptionOrFo ? 0.85 : 0.95;
  const tgtRatio = params.isOptionOrFo ? 1.35 : 1.1;
  return {
    stopLoss: Number((px * slRatio).toFixed(2)),
    target: Number((px * tgtRatio).toFixed(2)),
  };
}

export function validateManualOrderDraft(params: {
  symbol?: string;
  effectivePrice?: number;
  isSpotIndex: boolean;
  isOptionOrFo: boolean;
  transactionType: OrderTransactionType;
  productType: ProductType;
  heldQuantity?: number;
  mode: ExecutionMode | string;
  estimatedMargin: number;
  effectiveAvailableBalance: number;
  language: Language;
}): { blocked: boolean; reason?: string; warning?: string } {
  const {
    symbol = '',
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
  } = params;

  const optionTokens = String(symbol).toUpperCase().match(/(?:\b|\d)(CE|PE)\b/gi);
  if (optionTokens && optionTokens.length > 1) {
    return {
      blocked: true,
      reason:
        language === 'ml'
          ? `തെറ്റായ സ്ട്രൈക്ക് പേര് (${symbol}). ദയവായി ഒരു CE അല്ലെങ്കിൽ PE സ്ട്രൈക്ക് മാത്രം തിരഞ്ഞെടുക്കുക.`
          : `Invalid multi-strike option symbol (${symbol}). Select a single CE or PE strike.`,
    };
  }

  if (effectivePrice !== undefined && (!Number.isFinite(effectivePrice) || effectivePrice <= 0)) {
    return {
      blocked: true,
      reason:
        language === 'ml'
          ? 'ലൈവ് വില (LTP) ലഭ്യമല്ല (₹0.00). വില ലോഡ് ചെയ്ത ശേഷം അല്ലെങ്കിൽ Limit വില നൽകി ശ്രമിക്കുക.'
          : 'Live price unavailable (₹0.00). Wait for live quote or switch to LIMIT order with a valid price.',
    };
  }

  if (isSpotIndex) {
    return {
      blocked: true,
      reason:
        language === 'ml'
          ? 'Spot Index നേരിട്ട് Buy അല്ലെങ്കിൽ Short Sell ചെയ്യാൻ കഴിയില്ല. Option Chain-ൽ നിന്നും CE/PE സ്ട്രൈക്ക് തിരഞ്ഞെടുക്കുക.'
          : 'Spot Index cannot be traded or short-sold directly. Select a CE/PE strike from the Option Chain.',
    };
  }

  if (
    !isOptionOrFo &&
    transactionType === 'SELL' &&
    productType === 'DELIVERY' &&
    !(heldQuantity && heldQuantity > 0)
  ) {
    return {
      blocked: true,
      reason:
        language === 'ml'
          ? 'ഓഹരികൾ കൈവശമില്ലാതെ Delivery (CNC) മോഡിൽ Short Sell അനുവദിക്കില്ല. Short Sell ചെയ്യാൻ Intraday (MIS) തിരഞ്ഞെടുക്കുക.'
          : 'Equity short selling without Demat holdings is not allowed in Delivery (CNC). Switch to Intraday (MIS).',
    };
  }

  if (transactionType === 'BUY' && estimatedMargin > effectiveAvailableBalance) {
    return {
      blocked: true,
      reason:
        language === 'ml'
          ? `അക്കൗണ്ടിൽ മതിയായ ബാലൻസ് ഇല്ല! ഈ ട്രേഡിന് ബ്രോക്കറേജ് ഉൾപ്പെടെ ₹${estimatedMargin.toLocaleString('en-IN')} വേണം. ലഭ്യമായ ബാലൻസ്: ₹${Number(effectiveAvailableBalance || 0).toLocaleString('en-IN')}.`
          : `Insufficient balance! This trade requires ₹${estimatedMargin.toLocaleString('en-IN')} incl. brokerage, but available balance is only ₹${Number(effectiveAvailableBalance || 0).toLocaleString('en-IN')}.`,
    };
  }

  if (isOptionOrFo && transactionType === 'SELL' && !(heldQuantity && heldQuantity > 0)) {
    const warning =
      mode === 'UPSTOX_LIVE' && effectiveAvailableBalance < 110000
        ? language === 'ml'
          ? 'Live Option Short Selling-ന് എക്സ്ചേഞ്ച് ~₹1.1L–₹1.4L+ SPAN മാർജിൻ ആവശ്യമാണ് (ബാലൻസ് കുറവാണെങ്കിൽ Upstox ഓർഡർ നിരസിക്കാം).'
          : 'Live Option Short Selling requires ~₹1.1L–₹1.4L+ exchange SPAN margin per lot (unless closing or hedged).'
        : language === 'ml'
          ? 'Option Short Selling: പ്രീമിയം കുറയുമ്പോൾ ലാഭം ലഭിക്കും (വില കൂടിയാൽ നഷ്ടം — Stop-Loss നിർബന്ധമായും ശ്രദ്ധിക്കുക).'
          : 'Option Short Selling: Profits from premium decay; Stop-Loss is placed above entry price.';
    return { blocked: false, warning };
  }

  return { blocked: false };
}
