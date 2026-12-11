// Торговый список: только эти 11 тикеров.
export const FIXED_SYMBOLS = [
  "AAVE", "BTC", "ETH", "GRAM", "HYPE", "LIT",
  "NEAR", "SOL", "VVV", "XRP", "ZEC"
] as const;

// Корзина только для basket_up_12h. По ней не торгуем.
export const BASKET_SYMBOLS = [
  "AAVE", "BTC", "ETH", "HYPE", "LIT",
  "NATGAS", "OPENAI", "NEAR", "SHEIN", "SOL",
  "SUI", "WLD", "XMR", "XRP", "ZEC"
] as const;
