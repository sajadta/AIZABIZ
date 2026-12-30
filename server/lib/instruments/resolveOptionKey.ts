// Resolves human-readable option symbols (e.g. "NIFTY 25400 CE", "SENSEX 82500 PE")
// into real Upstox numeric F&O instrument_keys via cached /v2/option/contract data.
import { resilientFetchJson } from '../http';
import { getTodayIstDateString } from '../history/timeUtils';
import { getUnderlyingOptionInstrumentKey } from './instrumentKeys';

export interface ParsedOptionSymbol {
  underlyingKey: string;
  strikePrice: number;
  optionType: 'CE' | 'PE';
}

export interface UpstoxOptionContract {
  instrument_key?: string;
  trading_symbol?: string;
  strike_price?: number | string;
  instrument_type?: string;
  expiry?: string;
}

const contractListCache: Record<
  string,
  { timestamp: number; contracts: UpstoxOptionContract[] }
> = {};
const resolvedKeyCache: Record<string, { timestamp: number; key: string }> = {};

export function isNumericOptionInstrumentKey(key?: string | null): boolean {
  return /^(?:NSE_FO|BSE_FO)\|\d+$/.test(String(key || '').trim());
}

export function parseOptionSymbolParts(symbol: string): ParsedOptionSymbol | null {
  const upper = String(symbol || '').toUpperCase().trim();
  const match = upper.match(/(\d+(?:\.\d+)?)\s*(CE|PE|CALL|PUT)\b/);
  if (!match) return null;
  const strikePrice = Number(match[1]);
  if (!Number.isFinite(strikePrice) || strikePrice <= 0) return null;
  const rawType = match[2];
  const optionType: 'CE' | 'PE' = rawType === 'PE' || rawType === 'PUT' ? 'PE' : 'CE';
  const underlyingKey = getUnderlyingOptionInstrumentKey(upper);
  if (!underlyingKey || !underlyingKey.includes('INDEX|')) return null;
  return { underlyingKey, strikePrice, optionType };
}

export function matchOptionContractObjectFromList(
  contracts: UpstoxOptionContract[],
  strikePrice: number,
  optionType: 'CE' | 'PE',
  todayIstStr: string = getTodayIstDateString(),
): UpstoxOptionContract | null {
  if (!Array.isArray(contracts) || contracts.length === 0) return null;
  const candidates = contracts.filter((c) => {
    const cKey = String(c?.instrument_key || '').trim();
    const cType = String(c?.instrument_type || '').toUpperCase();
    const cStrike = Number(c?.strike_price || 0);
    return (
      cKey.length > 0 &&
      cType === optionType &&
      Math.abs(cStrike - strikePrice) < 0.01
    );
  });
  if (candidates.length === 0) return null;

  const upcoming = candidates
    .filter((c) => String(c.expiry || '').slice(0, 10) >= todayIstStr)
    .sort((a, b) =>
      String(a.expiry || '').localeCompare(String(b.expiry || '')),
    );
  return upcoming[0] || candidates[0] || null;
}

export function matchOptionContractFromList(
  contracts: UpstoxOptionContract[],
  strikePrice: number,
  optionType: 'CE' | 'PE',
  todayIstStr: string = getTodayIstDateString(),
): string | null {
  const picked = matchOptionContractObjectFromList(contracts, strikePrice, optionType, todayIstStr);
  return picked?.instrument_key ? String(picked.instrument_key).trim() : null;
}

export interface ResolvedOptionMetadata {
  instrumentKey: string;
  expiryDate?: string;
  underlyingInstrumentKey: string;
}

export async function resolveRealOptionContractMetadata(
  symbol: string,
  token: string,
  existingKey?: string,
): Promise<ResolvedOptionMetadata | null> {
  const parsed = parseOptionSymbolParts(symbol);
  if (!parsed) return null;
  const existingValid = isNumericOptionInstrumentKey(existingKey) ? String(existingKey).trim() : '';

  if (!token) {
    return existingValid
      ? { instrumentKey: existingValid, underlyingInstrumentKey: parsed.underlyingKey }
      : null;
  }

  let contracts: UpstoxOptionContract[] = [];
  const cachedList = contractListCache[parsed.underlyingKey];
  if (cachedList && Date.now() - cachedList.timestamp < 10 * 60 * 1000) {
    contracts = cachedList.contracts;
  } else {
    try {
      const json: any = await resilientFetchJson(
        `https://api.upstox.com/v2/option/contract?instrument_key=${encodeURIComponent(parsed.underlyingKey)}`,
        {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/json',
            'Api-Version': '2.0',
          },
        },
        1,
        4500,
      );
      if (Array.isArray(json?.data) && json.data.length > 0) {
        contracts = json.data;
        contractListCache[parsed.underlyingKey] = {
          timestamp: Date.now(),
          contracts,
        };
      }
    } catch {
      // Ignore transient lookup error
    }
  }

  const byKey = existingValid
    ? contracts.find((c) => String(c?.instrument_key || '').trim() === existingValid)
    : undefined;
  const picked =
    byKey || matchOptionContractObjectFromList(contracts, parsed.strikePrice, parsed.optionType);
  const resolvedKey = existingValid || (picked?.instrument_key ? String(picked.instrument_key).trim() : '');
  if (!resolvedKey) return null;

  const expiryDate = picked?.expiry ? String(picked.expiry).slice(0, 10) : undefined;
  return {
    instrumentKey: resolvedKey,
    expiryDate,
    underlyingInstrumentKey: parsed.underlyingKey,
  };
}

export async function resolveRealOptionInstrumentKey(
  symbol: string,
  token: string,
  existingKey?: string,
): Promise<string | null> {
  if (isNumericOptionInstrumentKey(existingKey)) {
    return String(existingKey).trim();
  }
  const parsed = parseOptionSymbolParts(symbol);
  if (!parsed || !token) return null;

  const cacheId = `${parsed.underlyingKey}|${parsed.strikePrice}|${parsed.optionType}`;
  const cachedKey = resolvedKeyCache[cacheId];
  if (cachedKey && Date.now() - cachedKey.timestamp < 10 * 60 * 1000) {
    return cachedKey.key;
  }

  const meta = await resolveRealOptionContractMetadata(symbol, token, existingKey);
  if (meta?.instrumentKey) {
    resolvedKeyCache[cacheId] = { timestamp: Date.now(), key: meta.instrumentKey };
    return meta.instrumentKey;
  }
  return null;
}
