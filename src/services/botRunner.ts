import { ATR } from 'technicalindicators';

import {
  getCandles,
  getMarketTimeframe,
  getTrades,
  getTradeFlowBaselineTracker
} from './exchange';

import {
  analyzeTradeFlow,
  type TradeFlowResult
} from './strategy';

import {
  applyEntryFilters
} from './entryFilters';

import type {
  Candle,
  LighterTrade
} from './lighterWs';

function calculateAtr(candles: Candle[]): number | null {
  // ВАЖНО: это 15m ATR только для SL/TP.
  // Не менять на 1m.
  if (candles.length < 15) {
    return null;
  }

  const atrValues = ATR.calculate({
    period: 14,
    high: candles.map(candle => candle.high),
    low: candles.map(candle => candle.low),
    close: candles.map(candle => candle.close)
  });

  const atr = atrValues[atrValues.length - 1];

  return Number.isFinite(atr) && atr > 0
    ? atr
    : null;
}

/**
 * Анализирует текущий rolling-буфер сделок.
 * Вызывать из обработчика новой WebSocket-сделки.
 *
 * 15m ATR используется только для SL/TP.
 * 1m-фильтры применяются внутри applyEntryFilters().
 */
export function runTradeFlowOnce(
  symbol: string,
  now = Date.now()
): TradeFlowResult {
  const trades: LighterTrade[] = getTrades(symbol);
  const timeframe = getMarketTimeframe(symbol) ?? '15m';
  const candles: Candle[] =
    getCandles(symbol, timeframe, 250);

  // Это по-прежнему 15m ATR для SL/TP.
  const atr = calculateAtr(candles);

  const baselineTracker =
    getTradeFlowBaselineTracker(symbol);

  const result = analyzeTradeFlow(symbol, trades, {
    now,
    atr,
    baselineTracker
  });

  // 1m-индикаторы и SHORT/LONG-фильтры.
  return applyEntryFilters(result);
}

/**
 * Совместимость со старым route /bot.
 * Вход по-прежнему анализируется по потоку сделок.
 */
export function runBotOnce(
  symbol = 'BTC/USDT',
  _timeframe = '15m'
): TradeFlowResult {
  return runTradeFlowOnce(symbol);
}
