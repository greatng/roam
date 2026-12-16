import { currencyDigits } from "./money";

export function formatMinor(
  amount: bigint | number | string,
  currency: string,
  locale: string,
) {
  const value = BigInt(amount);
  let digits = 2;
  try {
    digits =
      new Intl.NumberFormat(locale, {
        style: "currency",
        currency,
      }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    /* Currency metadata fallback. */
  }
  const scale = 10n ** BigInt(digits);
  const abs = value < 0n ? -value : value;
  const major = abs / scale;
  const fraction = digits
    ? `.${String(abs % scale).padStart(digits, "0")}`
    : "";
  const formatted = new Intl.NumberFormat(locale).format(major);
  return `${value < 0n ? "−" : ""}${formatted}${fraction} ${currency}`;
}
export function minorToMajorInput(
  amount: bigint | number | string,
  currency: string,
  locale: string,
) {
  const digits = currencyDigits(currency, locale);
  const value = BigInt(amount);
  const scale = 10n ** BigInt(digits);
  const whole = value / scale;
  if (!digits) return whole.toString();
  return `${whole}.${(value % scale).toString().padStart(digits, "0")}`;
}
