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

export function readHomeCurrency(key: string, primary: string) {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "null");
    return saved?.primary === primary &&
      homeCurrencyOptions(primary).includes(saved.currency)
      ? (saved.currency as string)
      : null;
  } catch {
    return null;
  }
}

export function homeCurrencyOptions(primary: string) {
  return currencies.filter((currency) => currency !== primary);
}
