import {
  getBasketUp12h,
  getBtcEfficiencyRatio24h,
  getReferenceFeatures
} from './marketContext1m';

import type {
  TradeFlowIndicators,
  TradeFlowResult
} from './strategy';

const SHORT_VM_MIN = 5.3;
const SHORT_GAP_MAX_SECONDS = 4_000;
const SHORT_BTC_ER_MIN = 0.1062;
const SHORT_BTC_ER_MAX = 0.40; // [+]
const SHORT_BASELINE_MAX = 4_146.2349;
const SHORT_MINUS_DI_MAX = 32.9308;
const SHORT_BUCKETS_MIN = 32;
const SHORT_STOP_PCT_MAX = 3.0;
const SHORT_LARGE_TRADE_SHARE_MIN = 0.65;
const SHORT_BASKET_UP_MIN = 0.25;
const SHORT_BASKET_UP_MAX = 0.80;

const LONG_ATR_PCT_MIN = 1.4;
const LONG_BASKET_UP_MIN = 0.0;
const LONG_BASKET_UP_MAX = 0.15;
const LONG_TRADES_MIN = 8;

// Трендовый лонг — независимая ветка
const LONG_TREND_BASKET_MIN = 0.90;
const LONG_TREND_ATR_MIN = 1.50;
const LONG_TREND_TRADES_MIN = 6;

// SL/TP трендового лонга — как у шорта (15m ATR)
const LONG_TREND_STOP_ATR_MULT = 3.0;
const LONG_TREND_TAKE_PROFIT_ATR_MULT = 2.5;

const lastReadySignalAt =
  new Map<string, number>();

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function blockedResult(
  result: TradeFlowResult,
  reason: string,
  indicators: TradeFlowIndicators
): TradeFlowResult {
  return {
    ...result,
    ready: false,
    buy: false,
    sell: false,
    side: 'none',
    takeProfitPrice: null,
    stopLossPrice: null,
    skipReason: `Entry filter blocked: ${reason}`,
    indicators
  };
}

export function applyEntryFilters(
  result: TradeFlowResult
): TradeFlowResult {
  if (!result.ready || result.side === 'none') {
    return result;
  }

  const symbolKey = result.symbol.trim().toUpperCase();
  const previousSignalAt =
    lastReadySignalAt.get(symbolKey);

  const gapSeconds =
    previousSignalAt == null
      ? null
      : (result.signalTime - previousSignalAt) / 1_000;

  lastReadySignalAt.set(symbolKey, result.signalTime);

  const features = getReferenceFeatures(result.symbol);
  const btcEr24h = getBtcEfficiencyRatio24h();
  const basketUp12h = getBasketUp12h();

  const atr14Pct = features?.atrPct ?? null;
  const regimeMinusDi = features?.minusDi ?? null;

  const enriched = {
    ...result.indicators,
    gapSeconds,
    atr14Pct,
    regimeMinusDi,
    btcEr24h,
    basketUp12h
  };

  const indicators = enriched as TradeFlowIndicators;

  if (result.side === 'short') {
    if (
      !isFiniteNumber(result.indicators.volumeMultiple) ||
      result.indicators.volumeMultiple < SHORT_VM_MIN
    ) {
      return blockedResult(
        result,
        `SHORT vm < ${SHORT_VM_MIN}`,
        indicators
      );
    }

    if (
      gapSeconds == null ||
      gapSeconds > SHORT_GAP_MAX_SECONDS
    ) {
      return blockedResult(
        result,
        `SHORT gap_seconds > ${SHORT_GAP_MAX_SECONDS} или нет истории сигнала`,
        indicators
      );
    }

    if (
      !isFiniteNumber(btcEr24h) ||
      btcEr24h < SHORT_BTC_ER_MIN
    ) {
      return blockedResult(
        result,
        `SHORT btc_er_24h < ${SHORT_BTC_ER_MIN}`,
        indicators
      );
    }

    // [+] верхняя граница ER: вместе с нижней даёт диапазон 0.1062–0.40
    if (
      !isFiniteNumber(btcEr24h) ||
      btcEr24h > SHORT_BTC_ER_MAX
    ) {
      return blockedResult(
        result,
        `SHORT btc_er_24h > ${SHORT_BTC_ER_MAX}`,
        indicators
      );
    }

    if (
      !isFiniteNumber(
        result.indicators.baselineVolumePerWindow
      ) ||
      result.indicators.baselineVolumePerWindow >
        SHORT_BASELINE_MAX
    ) {
      return blockedResult(
        result,
        `SHORT baseline > ${SHORT_BASELINE_MAX}`,
        indicators
      );
    }

    if (
      !isFiniteNumber(regimeMinusDi) ||
      regimeMinusDi > SHORT_MINUS_DI_MAX
    ) {
      return blockedResult(
        result,
        `SHORT regime_minus_di > ${SHORT_MINUS_DI_MAX}`,
        indicators
      );
    }

    if (
      !isFiniteNumber(
        result.indicators.baselineNonEmptyBuckets
      ) ||
      result.indicators.baselineNonEmptyBuckets <
        SHORT_BUCKETS_MIN
    ) {
      return blockedResult(
        result,
        `SHORT buckets < ${SHORT_BUCKETS_MIN}`,
        indicators
      );
    }

    const stopPct =
      result.stopLossPrice != null && result.price > 0
        ? (Math.abs(result.stopLossPrice - result.price) /
            result.price) *
          100
        : null;

    if (
      !isFiniteNumber(stopPct) ||
      stopPct > SHORT_STOP_PCT_MAX
    ) {
      return blockedResult(
        result,
        `SHORT stop_pct > ${SHORT_STOP_PCT_MAX}` +
          ` (${stopPct == null ? 'n/a' : stopPct.toFixed(2)}%)`,
        indicators
      );
    }

    if (
      !isFiniteNumber(result.indicators.largeTradeShare) ||
      result.indicators.largeTradeShare <
        SHORT_LARGE_TRADE_SHARE_MIN
    ) {
      return blockedResult(
        result,
        `SHORT large_trade_share < ${SHORT_LARGE_TRADE_SHARE_MIN}`,
        indicators
      );
    }

    if (
      !isFiniteNumber(basketUp12h) ||
      basketUp12h <= SHORT_BASKET_UP_MIN
    ) {
      return blockedResult(
        result,
        `SHORT basket_up_12h <= ${SHORT_BASKET_UP_MIN}` +
          ` (${basketUp12h == null ? 'n/a' : basketUp12h.toFixed(3)})`,
        indicators
      );
    }

    if (
      !isFiniteNumber(basketUp12h) ||
      basketUp12h >= SHORT_BASKET_UP_MAX
    ) {
      return blockedResult(
        result,
        `SHORT basket_up_12h >= ${SHORT_BASKET_UP_MAX}` +
          ` (${basketUp12h == null ? 'n/a' : basketUp12h.toFixed(3)})`,
        indicators
      );
    }
  }

  // Независимая ветка трендового лонга.
  // Срабатывает только при высоком basket и живом ATR,
  // старый лонг на дне не затрагивает.
  // SL/TP и потолок стопа — как у шорта (15m ATR).
  if (result.side === 'long') {
    const basketOk =
      isFiniteNumber(basketUp12h) &&
      basketUp12h >= LONG_TREND_BASKET_MIN;

    const atrOk =
      isFiniteNumber(atr14Pct) &&
      atr14Pct >= LONG_TREND_ATR_MIN;

    const tradesOk =
      isFiniteNumber(result.indicators.windowTradeCount) &&
      result.indicators.windowTradeCount >=
        LONG_TREND_TRADES_MIN;

    if (basketOk) {
      if (process.env.LONG_TREND_SHADOW === '1') {
        console.info(
          '[shadow_trend_long]',
          JSON.stringify({
            symbol: result.symbol,
            basketUp12h,
            atr14Pct,
            wtc: result.indicators.windowTradeCount,
            volumeMultiple:
              result.indicators.volumeMultiple ?? null,
            btcEr24h,
            entryPrice: result.price,
            signalTime: result.signalTime,
            passAtr: atrOk,
            passTrades: tradesOk
          })
        );

        return blockedResult(
          result,
          `LONG trend shadow basket=${basketUp12h?.toFixed(3)}` +
            ` atr=${atr14Pct == null ? 'n/a' : atr14Pct.toFixed(2)}` +
            ` wtc=${result.indicators.windowTradeCount ?? 'n/a'}`,
          indicators
        );
      }

      const atrAbs =
        result.stopLossPrice != null && result.price > 0
          ? result.price - result.stopLossPrice
          : null;

      const trendStopPct =
        isFiniteNumber(atrAbs) && result.price > 0
          ? ((atrAbs * LONG_TREND_STOP_ATR_MULT) /
              result.price) *
            100
          : null;

      if (
        atrOk &&
        tradesOk &&
        isFiniteNumber(atrAbs) &&
        atrAbs > 0 &&
        isFiniteNumber(trendStopPct) &&
        trendStopPct <= SHORT_STOP_PCT_MAX
      ) {
        return {
          ...result,
          stopLossPrice:
            result.price -
            atrAbs * LONG_TREND_STOP_ATR_MULT,
          takeProfitPrice:
            result.price +
            atrAbs * LONG_TREND_TAKE_PROFIT_ATR_MULT,
          indicators
        };
      }

      if (
        isFiniteNumber(trendStopPct) &&
        trendStopPct > SHORT_STOP_PCT_MAX
      ) {
        return blockedResult(
          result,
          `LONG trend stop_pct > ${SHORT_STOP_PCT_MAX}` +
            ` (${trendStopPct.toFixed(2)}%)`,
          indicators
        );
      }
    }
  }

  if (result.side === 'long') {
    if (
      !isFiniteNumber(atr14Pct) ||
      atr14Pct < LONG_ATR_PCT_MIN
    ) {
      return blockedResult(
        result,
        `LONG atr_14_pct < ${LONG_ATR_PCT_MIN}`,
        indicators
      );
    }

    if (
      !isFiniteNumber(basketUp12h) ||
      !(basketUp12h > LONG_BASKET_UP_MIN) ||
      basketUp12h > LONG_BASKET_UP_MAX
    ) {
      return blockedResult(
        result,
        `LONG basket_up_12h вне диапазона ` +
          `(${LONG_BASKET_UP_MIN}, ${LONG_BASKET_UP_MAX}]`,
        indicators
      );
    }

    if (
      !isFiniteNumber(
        result.indicators.windowTradeCount
      ) ||
      result.indicators.windowTradeCount <
        LONG_TRADES_MIN
    ) {
      return blockedResult(
        result,
        `LONG trades < ${LONG_TRADES_MIN}`,
        indicators
      );
    }
  }

  return {
    ...result,
    indicators
  };
}
