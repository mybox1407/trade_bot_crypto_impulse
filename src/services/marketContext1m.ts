import {
  BASKET_SYMBOLS,
  FIXED_SYMBOLS
} from '../config/constants';

import {
  fetchLighterMarketsBySymbols,
  type LighterMarket
} from './lighterLiquidity';

import type { Candle } from './lighterWs';

const LIGHTER_API_URL =
  process.env.LIGHTER_API_URL ??
  'https://mainnet.zklighter.elliot.ai';

const ONE_MINUTE_SECONDS = 60;
const ONE_HOUR_SECONDS = 3_600;

const MAX_1M_CANDLES = 2_200;
const FETCH_CHUNK_SIZE = 500;
const MAX_FETCH_PAGES = 6;
const REQUEST_DELAY_MS = 250;
const REFRESH_DELAY_MS = 100;
const MAX_429_RETRIES = 5;
const REFRESH_INTERVAL_MS = 60_000;

const ADX_PERIOD = 10;
const ATR_PERIOD = 14;

export interface ReferenceFeatures {
  atrPct: number | null;
  minusDi: number | null;
  adx: number | null;
  er24: number | null;
  up12: number | null;
  close: number | null;
}

interface HourBar {
  bucket: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

const candlesBySymbol =
  new Map<string, Candle[]>();

const featureCache =
  new Map<string, { hourKey: number; value: ReferenceFeatures }>();

let basketCache:
  | { hourKey: number; value: number | null }
  | null = null;

let referenceMarkets: LighterMarket[] = [];
let refreshTimer: NodeJS.Timeout | null = null;
let started = false;

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function normalizeKey(symbol: string): string {
  return symbol.trim().toUpperCase().replace(/\/USDT$/, '');
}

function normalizeTime(value: number): number {
  return value > 10_000_000_000
    ? Math.floor(value / 1_000)
    : Math.floor(value);
}

function normalizeCandle(raw: {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}): Candle {
  return {
    time: normalizeTime(Number(raw.t)),
    open: Number(raw.o),
    high: Number(raw.h),
    low: Number(raw.l),
    close: Number(raw.c),
    volume: Number(raw.v)
  };
}

async function fetch1mCandles(
  marketId: number,
  countBack: number,
  endTimestamp?: number
): Promise<Candle[]> {
  const end =
    endTimestamp ?? Math.floor(Date.now() / 1_000);
  const startTimestamp =
    end - countBack * ONE_MINUTE_SECONDS;

  const params = new URLSearchParams({
    market_id: String(marketId),
    resolution: '1m',
    start_timestamp: String(startTimestamp),
    end_timestamp: String(end),
    count_back: String(countBack)
  });

  const url =
    `${LIGHTER_API_URL}/api/v1/candles?${params.toString()}`;

  for (let attempt = 1; attempt <= MAX_429_RETRIES; attempt += 1) {
    const response = await fetch(url);
    const body = await response.text();

    if (response.status === 429 && attempt < MAX_429_RETRIES) {
      await sleep(1_500 * attempt);
      continue;
    }

    if (!response.ok) {
      throw new Error(
        `Lighter 1m candles HTTP ${response.status}: ${body}`
      );
    }

    const data = JSON.parse(body) as {
      code: number;
      message?: string;
      c?: Array<{
        t: number;
        o: number;
        h: number;
        l: number;
        c: number;
        v: number;
      }>;
    };

    if (data.code !== 200) {
      throw new Error(
        `Lighter 1m candles API error ${data.code}: ` +
          `${data.message ?? 'unknown error'}`
      );
    }

    return (data.c ?? [])
      .map(normalizeCandle)
      .filter(candle =>
        Number.isFinite(candle.time) &&
        Number.isFinite(candle.open) &&
        Number.isFinite(candle.high) &&
        Number.isFinite(candle.low) &&
        Number.isFinite(candle.close) &&
        Number.isFinite(candle.volume)
      )
      .sort((a, b) => a.time - b.time);
  }

  throw new Error(
    `Lighter 1m candles HTTP 429 after ${MAX_429_RETRIES} retries`
  );
}

async function loadSymbolCandles(
  market: LighterMarket,
  full: boolean
): Promise<void> {
  const key = normalizeKey(market.symbol);

  if (full) {
    const merged = new Map<number, Candle>();
    let endTimestamp = Math.floor(Date.now() / 1_000);

    for (let page = 0; page < MAX_FETCH_PAGES; page += 1) {
      if (page > 0) {
        await sleep(REQUEST_DELAY_MS);
      }

      const incoming = await fetch1mCandles(
        market.marketId,
        FETCH_CHUNK_SIZE,
        endTimestamp
      );

      if (incoming.length === 0) {
        break;
      }

      const beforeSize = merged.size;

      for (const candle of incoming) {
        merged.set(candle.time, candle);
      }

      if (
        merged.size >= MAX_1M_CANDLES ||
        merged.size === beforeSize
      ) {
        break;
      }

      const oldestTime = incoming[0].time;
      const nextEnd = oldestTime - ONE_MINUTE_SECONDS;

      if (nextEnd >= endTimestamp) {
        break;
      }

      endTimestamp = nextEnd;
    }

    const result = Array.from(merged.values())
      .sort((a, b) => a.time - b.time)
      .slice(-MAX_1M_CANDLES);

    candlesBySymbol.set(key, result);
    return;
  }

  const incoming = await fetch1mCandles(
    market.marketId,
    10
  );

  const existing = candlesBySymbol.get(key) ?? [];
  const merged = new Map<number, Candle>();

  for (const candle of existing) {
    merged.set(candle.time, candle);
  }

  for (const candle of incoming) {
    merged.set(candle.time, candle);
  }

  const result = Array.from(merged.values())
    .sort((a, b) => a.time - b.time)
    .slice(-MAX_1M_CANDLES);

  candlesBySymbol.set(key, result);
}

async function refreshReferenceCandles(): Promise<void> {
  for (const market of referenceMarkets) {
    try {
      await loadSymbolCandles(market, false);
    } catch (error) {
      console.error(
        `[${new Date().toISOString()}] ` +
          `Failed to refresh 1m candles for ${market.symbol}:`,
        error
      );
    }

    await sleep(REFRESH_DELAY_MS);
  }
}

export async function startReferenceCandles(): Promise<void> {
  if (started) {
    return;
  }

  started = true;

  try {
    const fixedMarkets =
      await fetchLighterMarketsBySymbols(
        FIXED_SYMBOLS
      );

    const basketMarkets =
      await fetchLighterMarketsBySymbols(
        BASKET_SYMBOLS,
        { allowMissing: true }
      );

    const byMarketId =
      new Map<number, LighterMarket>();

    for (const market of [
      ...fixedMarkets,
      ...basketMarkets
    ]) {
      byMarketId.set(market.marketId, market);
    }

    referenceMarkets =
      Array.from(byMarketId.values());

    for (const market of referenceMarkets) {
      await loadSymbolCandles(market, true);
      await sleep(REQUEST_DELAY_MS);
    }

    const loaded = referenceMarkets.map(market => {
      const key = normalizeKey(market.symbol);
      const candles = candlesBySymbol.get(key) ?? [];
      const hours = aggregateCompletedHours(candles);

      return {
        symbol: market.symbol,
        marketId: market.marketId,
        candles: candles.length,
        hours: hours.length,
        first: candles[0]?.time
          ? new Date(
              candles[0].time * 1_000
            ).toISOString()
          : null,
        last: candles[candles.length - 1]?.time
          ? new Date(
              candles[candles.length - 1].time * 1_000
            ).toISOString()
          : null
      };
    });

    console.table(loaded);

    const loadedSymbols = new Set(
      loaded.map(item => normalizeKey(item.symbol))
    );

    const missingBasketSymbols = BASKET_SYMBOLS
      .map(normalizeKey)
      .filter(symbol => !loadedSymbols.has(symbol));

    if (missingBasketSymbols.length > 0) {
      throw new Error(
        `Basket symbols missing from Lighter markets: ` +
          `${missingBasketSymbols.join(', ')}`
      );
    }

    const basketDiagnostics = BASKET_SYMBOLS.map(symbol => {
      const key = normalizeKey(symbol);
      const candles = candlesBySymbol.get(key) ?? [];
      const hours = aggregateCompletedHours(candles);
      const features = getReferenceFeatures(symbol);

      return {
        symbol,
        candles: candles.length,
        hours: hours.length,
        up12: features?.up12 ?? null,
        atrPct: features?.atrPct ?? null,
        minusDi: features?.minusDi ?? null,
        er24: features?.er24 ?? null
      };
    });

    console.table(basketDiagnostics);

    const basketMissingFeatures = basketDiagnostics
      .filter(item =>
        item.up12 == null ||
        item.atrPct == null ||
        item.minusDi == null
      )
      .map(item => item.symbol);

    if (basketMissingFeatures.length > 0) {
      throw new Error(
        `Basket symbols missing features: ` +
          `${basketMissingFeatures.join(', ')}`
      );
    }

    if (loaded.every(item => item.candles === 0)) {
      throw new Error(
        '1m reference candles loaded zero candles'
      );
    }

    console.log(
      `[${new Date().toISOString()}] ` +
        `1m initial indicators: ` +
        `btcEr24h=${getBtcEfficiencyRatio24h()}, ` +
        `basketUp12h=${getBasketUp12h()}`
    );

    refreshTimer = setInterval(() => {
      void refreshReferenceCandles().catch(error => {
        console.error(
          `[${new Date().toISOString()}] ` +
            `Failed to refresh 1m reference candles:`,
          error
        );
      });
    }, REFRESH_INTERVAL_MS);

    console.log(
      `[${new Date().toISOString()}] ` +
        `1m reference candles started: ` +
        `${referenceMarkets.length} symbols`
    );
  } catch (error) {
    started = false;
    throw error;
  }
}

export function stopReferenceCandles(): void {
  if (refreshTimer) {
    clearInterval(refreshTimer);
    refreshTimer = null;
  }

  started = false;
}

function aggregateCompletedHours(
  candles: Candle[]
): HourBar[] {
  const groups = new Map<number, Candle[]>();

  for (const candle of candles) {
    const bucket =
      Math.floor(candle.time / ONE_HOUR_SECONDS) *
      ONE_HOUR_SECONDS;

    const group = groups.get(bucket);

    if (group) {
      group.push(candle);
    } else {
      groups.set(bucket, [candle]);
    }
  }

  const bars: HourBar[] = [];

  for (const [bucket, items] of Array.from(groups.entries())
    .sort((a, b) => a[0] - b[0])) {
    if (items.length !== 60) {
      continue;
    }

    items.sort((a, b) => a.time - b.time);

    if (
      items[0].time !== bucket ||
      items[59].time !== bucket + 59 * ONE_MINUTE_SECONDS
    ) {
      continue;
    }

    const high = Math.max(...items.map(item => item.high));
    const low = Math.min(...items.map(item => item.low));

    bars.push({
      bucket,
      open: items[0].open,
      high,
      low,
      close: items[59].close,
      volume: items.reduce((sum, item) => sum + item.volume, 0)
    });
  }

  return bars;
}

function wilderSmooth(
  values: number[],
  period: number
): number[] {
  const result = new Array<number>(values.length).fill(NaN);

  if (values.length < period) {
    return result;
  }

  let sum = 0;

  for (let i = 0; i < period; i += 1) {
    sum += values[i];
  }

  result[period - 1] = sum / period;

  for (let i = period; i < values.length; i += 1) {
    result[i] =
      result[i - 1] * (1 - 1 / period) +
      values[i] / period;
  }

  return result;
}

function calculateAdx(
  bars: HourBar[]
): { adx: number | null; minusDi: number | null } {
  if (bars.length < ADX_PERIOD * 2 + 1) {
    return { adx: null, minusDi: null };
  }

  const tr: number[] = [];
  const plusDm: number[] = [];
  const minusDm: number[] = [];

  for (let i = 0; i < bars.length; i += 1) {
    const bar = bars[i];

    if (i === 0) {
      tr.push(bar.high - bar.low);
      plusDm.push(0);
      minusDm.push(0);
      continue;
    }

    const previous = bars[i - 1];
    const upMove = bar.high - previous.high;
    const downMove = previous.low - bar.low;

    plusDm.push(
      upMove > downMove && upMove > 0 ? upMove : 0
    );

    minusDm.push(
      downMove > upMove && downMove > 0 ? downMove : 0
    );

    tr.push(
      Math.max(
        bar.high - bar.low,
        Math.abs(bar.high - previous.close),
        Math.abs(bar.low - previous.close)
      )
    );
  }

  const atr = wilderSmooth(tr, ADX_PERIOD);
  const plus = wilderSmooth(plusDm, ADX_PERIOD);
  const minus = wilderSmooth(minusDm, ADX_PERIOD);

  const dxValues: number[] = [];
  let lastMinusDi: number | null = null;

  for (let i = ADX_PERIOD - 1; i < bars.length; i += 1) {
    if (
      !Number.isFinite(atr[i]) ||
      atr[i] <= 0 ||
      !Number.isFinite(plus[i]) ||
      !Number.isFinite(minus[i])
    ) {
      dxValues.push(NaN);
      continue;
    }

    const pdi = (plus[i] / atr[i]) * 100;
    const mdi = (minus[i] / atr[i]) * 100;
    const sum = pdi + mdi;

    lastMinusDi = mdi;
    dxValues.push(
      sum > 0 ? (Math.abs(pdi - mdi) / sum) * 100 : 0
    );
  }

  const adxValues = wilderSmooth(dxValues, ADX_PERIOD);
  let lastAdx: number | null = null;

  for (const value of adxValues) {
    if (Number.isFinite(value)) {
      lastAdx = value;
    }
  }

  return {
    adx: lastAdx,
    minusDi: lastMinusDi
  };
}

function calculateAtrPct(
  bars: HourBar[]
): number | null {
  if (bars.length < ATR_PERIOD + 1) {
    return null;
  }

  const trueRanges: number[] = [];

  for (let i = 1; i < bars.length; i += 1) {
    const bar = bars[i];
    const previous = bars[i - 1];

    trueRanges.push(
      Math.max(
        bar.high - bar.low,
        Math.abs(bar.high - previous.close),
        Math.abs(bar.low - previous.close)
      )
    );
  }

  const last = trueRanges.slice(-ATR_PERIOD);
  const atr =
    last.reduce((sum, value) => sum + value, 0) /
    last.length;

  const close = bars[bars.length - 1].close;

  if (
    !Number.isFinite(atr) ||
    atr <= 0 ||
    !Number.isFinite(close) ||
    close <= 0
  ) {
    return null;
  }

  return (atr / close) * 100;
}

function calculateEfficiencyRatio24(
  bars: HourBar[]
): number | null {
  if (bars.length < 25) {
    return null;
  }

  const closes = bars
    .slice(-25)
    .map(bar => bar.close);

  const netMove = Math.abs(
    closes[closes.length - 1] - closes[0]
  );

  let path = 0;

  for (let i = 1; i < closes.length; i += 1) {
    path += Math.abs(closes[i] - closes[i - 1]);
  }

  if (path <= 0) {
    return 0;
  }

  return netMove / path;
}

function calculateUp12(
  bars: HourBar[]
): number | null {
  if (bars.length < 13) {
    return null;
  }

  const current = bars[bars.length - 1].close;
  const previous = bars[bars.length - 13].close;

  return current > previous ? 1 : 0;
}

function currentCompletedHourKey(): number {
  const now = Math.floor(Date.now() / 1_000);

  return (
    Math.floor(now / ONE_HOUR_SECONDS) *
      ONE_HOUR_SECONDS -
    ONE_HOUR_SECONDS
  );
}

export function getReferenceFeatures(
  symbol: string
): ReferenceFeatures | null {
  const key = normalizeKey(symbol);
  const hourKey = currentCompletedHourKey();

  const cached = featureCache.get(key);

  if (cached && cached.hourKey === hourKey) {
    return cached.value;
  }

  const candles = candlesBySymbol.get(key);

  if (!candles || candles.length === 0) {
    return null;
  }

  const bars = aggregateCompletedHours(candles);

  if (bars.length === 0) {
    return null;
  }

  const adx = calculateAdx(bars);
  const value: ReferenceFeatures = {
    atrPct: calculateAtrPct(bars),
    minusDi: adx.minusDi,
    adx: adx.adx,
    er24: calculateEfficiencyRatio24(bars),
    up12: calculateUp12(bars),
    close: bars[bars.length - 1].close
  };

  featureCache.set(key, { hourKey, value });

  return value;
}

export function getBtcEfficiencyRatio24h(): number | null {
  return getReferenceFeatures('BTC')?.er24 ?? null;
}

export function getBasketUp12h(): number | null {
  const hourKey = currentCompletedHourKey();

  if (basketCache && basketCache.hourKey === hourKey) {
    return basketCache.value;
  }

  const values: number[] = [];
  const missing: string[] = [];

  for (const symbol of BASKET_SYMBOLS) {
    const value = getReferenceFeatures(symbol)?.up12;

    if (value == null || !Number.isFinite(value)) {
      missing.push(symbol);
      continue;
    }

    values.push(value);
  }

  if (missing.length > 0) {
    throw new Error(
      `basketUp12h missing up12 for: ${missing.join(', ')}`
    );
  }

  const result =
    values.reduce((sum, value) => sum + value, 0) /
    values.length;

  basketCache = {
    hourKey,
    value: Number.isFinite(result) ? result : null
  };

  return basketCache.value;
}
