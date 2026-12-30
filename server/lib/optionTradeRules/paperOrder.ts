// Validation of paper-trade order inputs before execution.
export interface PaperOrderValidationInput {
  symbol: string;
  resolvedKey: string;
  price: number;
  txType?: string;
  quantity?: number;
  isClosing?: boolean;
  roundTripCharges?: number;
  liveQuoteLtp?: number;
}

export interface PaperOrderValidationResult {
  valid: boolean;
  isOption: boolean;
  error?: string;
}

export function isCorruptedDoubleOptionSymbol(symbol: string): boolean {
  const matches = String(symbol || '')
    .toUpperCase()
    .match(/(?:\b|\d)(CE|PE)\b/gi);
  return Boolean(matches && matches.length > 1);
}

/**
 * Validates paper trade orders:
 * - Rejects zero or non-finite order prices.
 * - Rejects corrupted multi-strike symbols (e.g. "NIFTY 25400 CE 23500 CE").
 * - Blocks dummy ₹100 fallback option orders that lack a verified numeric Upstox option key
 *   or diverge materially from the live Upstox option quote.
 * - Blocks opening option SHORT SELL orders whose total premium cannot cover brokerage.
 */
export function validatePaperOrderInput(
  input: PaperOrderValidationInput,
): PaperOrderValidationResult {
  const symbol = String(input.symbol || '');
  const resolvedKey = String(input.resolvedKey || '');
  const price = Number(input.price);
  const txType = String(input.txType || 'BUY').toUpperCase();
  const qty = Number(input.quantity || 0);
  const isClosing = Boolean(input.isClosing);
  const roundTripCharges = Number(input.roundTripCharges || 0);
  const liveQuoteLtp = Number(input.liveQuoteLtp || 0);
  const isOption = /\b(CE|PE)\b/i.test(symbol) || /(CE|PE)$/i.test(resolvedKey);

  if (!Number.isFinite(price) || price <= 0) {
    return {
      valid: false,
      isOption,
      error: 'Order price must be greater than ₹0.',
    };
  }

  if (isCorruptedDoubleOptionSymbol(symbol)) {
    return {
      valid: false,
      isOption: true,
      error: `Invalid multi-strike option symbol "${symbol}". Select a single CE or PE strike from the Option Chain.`,
    };
  }

  if (isOption && price === 100 && !resolvedKey.match(/^(NSE_FO|BSE_FO)\|\d+/)) {
    return {
      valid: false,
      isOption,
      error: 'Blocked dummy ₹100 option order without real Upstox option chain contract.',
    };
  }

  if (
    isOption &&
    !isClosing &&
    price === 100 &&
    liveQuoteLtp > 0 &&
    Math.abs(liveQuoteLtp - 100) / liveQuoteLtp > 0.08
  ) {
    return {
      valid: false,
      isOption,
      error: `Blocked stale ₹100 fallback order price — live quote for ${symbol} is ₹${liveQuoteLtp.toFixed(2)}.`,
    };
  }

  if (isOption && txType === 'SELL' && !isClosing) {
    if (price <= 2) {
      return {
        valid: false,
        isOption,
        error: `Blocked option short-sell at ₹${price.toFixed(2)} — premium is too low to cover brokerage & taxes.`,
      };
    }
    if (qty > 0 && roundTripCharges > 0 && price * qty <= roundTripCharges * 1.1) {
      return {
        valid: false,
        isOption,
        error: `Blocked option short-sell on ${symbol} — max premium ₹${(price * qty).toFixed(2)} cannot exceed brokerage charges (₹${roundTripCharges.toFixed(2)}).`,
      };
    }
  }

  return { valid: true, isOption };
}
