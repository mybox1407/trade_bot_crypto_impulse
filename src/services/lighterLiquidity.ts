import { mkdirSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';

import { FIXED_SYMBOLS } from '../config/constants';

const LIGHTER_API_URL =
  process.env.LIGHTER_API_URL ??
  'https://mainnet.zklighter.elliot.ai';

export interface LighterMarket {
  symbol: string;
  marketId: number;
  priceDecimals: number;
  sizeDecimals: number;
  minBaseAmount: number;
  minQuoteAmount: number;
  dailyQuoteTokenVolume: number;
  dailyTradesCount: number;
  openInterest: number;
}

interface ApiMarketConfig {
  force_reduce_only?: boolean;
  trading_hours?: string;
  hidden?: boolean;
}

interface ApiMarket {
  symbol: string;
  market_id: number;
  market_type: string;
  status: string;
  price_decimals: number;
  size_decimals: number;
  min_base_amount: string | number;
  min_quote_amount: string | number;
  daily_quote_token_volume: string | number;
  daily_trades_count: string | number;
  open_interest: string | number;
  market_config?: ApiMarketConfig;
}

interface ApiResponse {
  code: number;
  message?: string;
  order_book_details?: ApiMarket[];
}

function toNumber(
  value: string | number | undefined
): number {
  const result = Number(value);

  return Number.isFinite(result)
    ? result
    : 0;
}

function isValidDecimals(
  value: number
): boolean {
  return (
    Number.isInteger(value) &&
    value >= 0
  );
}

function isEligibleMarket(
  market: ApiMarket
): boolean {
  if (
    market.market_type !== 'perp' ||
    market.status !== 'active'
  ) {
    return false;
  }

  if (
    market.market_config?.hidden === true
  ) {
    return false;
  }

  if (
    market.market_config?.force_reduce_only === true
  ) {
    return false;
  }

  return true;
}

function normalizeBaseSymbol(
  symbol: string
): string {
  return symbol
    .trim()
    .toUpperCase()
    .replace(/\/USDT$/, '');
}

export function normalizeSymbol(
  symbol: string
): string {
  const value = symbol.trim().toUpperCase();

  return value.endsWith('/USDT')
    ? value
    : `${value}/USDT`;
}

export function toTradingPair(
  market: LighterMarket
): string {
  return normalizeSymbol(market.symbol);
}

export function validateOrderSize(
  market: LighterMarket,
  quantity: number,
  price: number
): {
  ok: true;
  quantity: number;
} | {
  ok: false;
  reason: string;
} {
  if (
    !Number.isFinite(quantity) ||
    quantity <= 0
  ) {
    return {
      ok: false,
      reason: 'Invalid quantity'
    };
  }

  if (
    !Number.isFinite(price) ||
    price <= 0
  ) {
    return {
      ok: false,
      reason: 'Invalid price'
    };
  }

  if (
    !isValidDecimals(market.sizeDecimals)
  ) {
    return {
      ok: false,
      reason:
        `Invalid size decimals: ` +
        `${market.sizeDecimals}`
    };
  }

  if (
    !isValidDecimals(market.priceDecimals)
  ) {
    return {
      ok: false,
      reason:
        `Invalid price decimals: ` +
        `${market.priceDecimals}`
    };
  }

  const sizeFactor =
    10 ** market.sizeDecimals;

  const roundedQuantity =
    Math.floor(quantity * sizeFactor) /
    sizeFactor;

  if (
    !Number.isFinite(roundedQuantity) ||
    roundedQuantity <= 0
  ) {
    return {
      ok: false,
      reason:
        `Quantity becomes zero after rounding ` +
        `with sizeDecimals=${market.sizeDecimals}`
    };
  }

  if (
    roundedQuantity < market.minBaseAmount
  ) {
    return {
      ok: false,
      reason:
        `Rounded quantity ` +
        `${roundedQuantity.toFixed(8)} ` +
        `is below min_base_amount ` +
        `${market.minBaseAmount}`
    };
  }

  const roundedPrice =
    Math.floor(price * 10 ** market.priceDecimals) /
    10 ** market.priceDecimals;

  if (
    !Number.isFinite(roundedPrice) ||
    roundedPrice <= 0
  ) {
    return {
      ok: false,
      reason:
        `Price becomes zero after rounding ` +
        `with priceDecimals=${market.priceDecimals}`
    };
  }

  const roundedQuote =
    roundedQuantity * roundedPrice;

  if (
    roundedQuote < market.minQuoteAmount
  ) {
    return {
      ok: false,
      reason:
        `Rounded quote ` +
        `${roundedQuote.toFixed(4)} ` +
        `is below min_quote_amount ` +
        `${market.minQuoteAmount}`
    };
  }

  return {
    ok: true,
    quantity: roundedQuantity
  };
}

export async function fetchLighterMarketsBySymbols(
  symbols: readonly string[],
  options?: {
    allowMissing?: boolean;
  }
): Promise<LighterMarket[]> {
  if (symbols.length === 0) {
    throw new Error(
      'Fixed symbols list is empty'
    );
  }

  const response = await fetch(
    `${LIGHTER_API_URL}/api/v1/orderBookDetails`
  );

  const body = await response.text();

  if (!response.ok) {
    throw new Error(
      `Lighter markets HTTP ` +
      `${response.status}: ${body}`
    );
  }

  let data: ApiResponse;

  try {
    data = JSON.parse(body) as ApiResponse;
  } catch {
    throw new Error(
      `Invalid JSON from Lighter markets endpoint: ` +
      `${body.slice(0, 300)}`
    );
  }

  if (data.code !== 200) {
    throw new Error(
      `Lighter markets API error ` +
      `${data.code}: ` +
      `${data.message ?? 'unknown error'}`
    );
  }

  const allMarkets =
    data.order_book_details ?? [];

  const eligibleMarkets =
    allMarkets.filter(isEligibleMarket);

  const markets = eligibleMarkets
    .map(market => ({
      symbol: market.symbol.trim().toUpperCase(),
      marketId: market.market_id,
      priceDecimals: market.price_decimals,
      sizeDecimals: market.size_decimals,
      minBaseAmount: toNumber(
        market.min_base_amount
      ),
      minQuoteAmount: toNumber(
        market.min_quote_amount
      ),
      dailyQuoteTokenVolume: toNumber(
        market.daily_quote_token_volume
      ),
      dailyTradesCount: toNumber(
        market.daily_trades_count
      ),
      openInterest: toNumber(
        market.open_interest
      )
    }))
    .filter(market => {
      if (
        !Number.isInteger(market.marketId) ||
        market.marketId < 0
      ) {
        console.warn(
          `[${new Date().toISOString()}] ` +
            `Skipping market ${market.symbol} ` +
            `with invalid marketId: ` +
            `${market.marketId}`
        );

        return false;
      }

      if (
        market.symbol.length === 0
      ) {
        console.warn(
          `[${new Date().toISOString()}] ` +
            `Skipping market with empty symbol`
        );

        return false;
      }

      if (
        !isValidDecimals(
          market.priceDecimals
        ) ||
        !isValidDecimals(
          market.sizeDecimals
        )
      ) {
        console.warn(
          `[${new Date().toISOString()}] ` +
            `Skipping market ${market.symbol} ` +
            `with invalid decimals: ` +
            `priceDecimals=${market.priceDecimals}, ` +
            `sizeDecimals=${market.sizeDecimals}`
        );

        return false;
      }

      if (
        !Number.isFinite(market.minBaseAmount) ||
        market.minBaseAmount <= 0 ||
        !Number.isFinite(market.minQuoteAmount) ||
        market.minQuoteAmount <= 0
      ) {
        console.warn(
          `[${new Date().toISOString()}] ` +
            `Skipping market ${market.symbol} ` +
            `with invalid min amounts: ` +
            `minBaseAmount=${market.minBaseAmount}, ` +
            `minQuoteAmount=${market.minQuoteAmount}`
        );

        return false;
      }

      if (
        !Number.isFinite(
          market.dailyQuoteTokenVolume
        ) ||
        market.dailyQuoteTokenVolume < 0 ||
        !Number.isFinite(
          market.dailyTradesCount
        ) ||
        market.dailyTradesCount < 0 ||
        !Number.isFinite(
          market.openInterest
        ) ||
        market.openInterest < 0
      ) {
        console.warn(
          `[${new Date().toISOString()}] ` +
            `Skipping market ${market.symbol} ` +
            `with invalid market statistics`
        );

        return false;
      }

      return true;
    });

  const bySymbol =
    new Map<string, LighterMarket>();

  for (const market of markets) {
    const key = normalizeBaseSymbol(
      market.symbol
    );

    bySymbol.set(key, market);
    bySymbol.set(market.symbol, market);
  }

  const missing: string[] = [];
  const selected: LighterMarket[] = [];

  for (const input of symbols) {
    const key = normalizeBaseSymbol(input);
    const market = bySymbol.get(key);

    if (!market) {
      missing.push(input);
      continue;
    }

    selected.push(market);
  }

  if (missing.length > 0) {
    if (!options?.allowMissing) {
      throw new Error(
        `Fixed markets not found on Lighter: ` +
          `${missing.join(', ')}`
      );
    }

    console.warn(
      `[${new Date().toISOString()}] ` +
        `Reference markets missing on Lighter: ` +
        `${missing.join(', ')}`
    );
  }

  console.log(
    `[${new Date().toISOString()}] ` +
      `Lighter markets: ` +
      `total=${allMarkets.length}, ` +
      `eligible=${eligibleMarkets.length}, ` +
      `selected=${selected.length}`
  );

  console.table(
    selected.map((market, index) => ({
      index: index + 1,
      symbol: market.symbol,
      marketId: market.marketId,
      volume24h:
        market.dailyQuoteTokenVolume,
      trades24h:
        market.dailyTradesCount,
      openInterest:
        market.openInterest
    }))
  );

  console.log(
    `[${new Date().toISOString()}] Market decimals details:`
  );

  for (const market of selected) {
    console.log(
      `[${new Date().toISOString()}] ` +
        `Market ${market.symbol} ` +
        `marketId=${market.marketId} ` +
        `priceDecimals=${market.priceDecimals} ` +
        `sizeDecimals=${market.sizeDecimals} ` +
        `minBaseAmount=${market.minBaseAmount} ` +
        `minQuoteAmount=${market.minQuoteAmount}`
    );
  }

  return selected;
}

export async function fetchFixedLighterMarkets(): Promise<LighterMarket[]> {
  return fetchLighterMarketsBySymbols(FIXED_SYMBOLS);
}

export async function saveMarketsSnapshot(
  markets: LighterMarket[]
): Promise<void> {
  mkdirSync('runtime', {
    recursive: true
  });

  const snapshot = {
    updatedAt: new Date().toISOString(),
    markets
  };

  await writeFile(
    'runtime/lighter-fixed-markets.json',
    JSON.stringify(snapshot, null, 2),
    'utf8'
  );
}
