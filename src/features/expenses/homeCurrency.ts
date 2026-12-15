import { currencyDigits } from "./money";

export type HomeCurrency = { currency: string; rate: string };

const currencies = Intl.supportedValuesOf?.("currency") ?? [
  "AUD",
  "CAD",
  "CHF",
  "CNY",
  "EUR",
  "GBP",
  "HKD",
  "IDR",
  "INR",
  "JPY",
  "KRW",
  "MYR",
  "NZD",
  "PHP",
  "SGD",
  "THB",
  "TWD",
  "USD",
  "VND",
];

export function parseHomeCurrency(
  currency: string,
  rate: string,
  primary: string,
): HomeCurrency {
  if (
    currency === primary ||
    !currencies.includes(currency) ||
    typeof rate !== "string" ||
    !/^\d{1,12}(?:\.\d{1,12})?$/.test(rate) ||
    Number(rate) <= 0
  )
    throw new Error("Invalid home currency or exchange rate");
  return { currency, rate };
}

export function readHomeCurrency(key: string, primary: string) {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "null");
    return saved?.primary === primary
      ? parseHomeCurrency(saved.currency, saved.rate, primary)
      : null;
  } catch {
    return null;
  }
}

export function convertMinor(
  amount: bigint | number | string,
  primary: string,
  home: HomeCurrency,
) {
  const [whole, fraction = ""] = home.rate.split(".");
  const numerator =
    BigInt(amount) *
    BigInt(whole + fraction) *
    10n ** BigInt(currencyDigits(home.currency, "en"));
  const denominator =
    10n ** BigInt(fraction.length + currencyDigits(primary, "en"));
  const magnitude = numerator < 0n ? -numerator : numerator;
  const rounded = (magnitude + denominator / 2n) / denominator;
  return numerator < 0n ? -rounded : rounded;
}

export function homeCurrencyOptions(primary: string) {
  return currencies.filter((currency) => currency !== primary);
}
