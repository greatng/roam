export type ParticipantShare = { memberId: string; owedMinor: number };

export function currencyDigits(currency: string, locale: string) {
  try {
    return (
      new Intl.NumberFormat(locale, {
        style: "currency",
        currency,
      }).resolvedOptions().maximumFractionDigits ?? 2
    );
  } catch {
    return 2;
  }
}

/** Smallest positive major-unit amount, also the HTML number input step base. */
export function currencyIncrement(currency: string, locale: string) {
  const digits = currencyDigits(currency, locale);
  return digits === 0 ? "1" : `0.${"0".repeat(digits - 1)}1`;
}

/** Parse a plain decimal amount into exact minor units, within the safe split range. */
export function parseMajorAmount(
  value: string,
  currency: string,
  locale: string,
) {
  return parseDecimalUnits(value, currencyDigits(currency, locale));
}

export function parsePercentage(value: string) {
  return parseDecimalUnits(value, 2);
}

function parseDecimalUnits(value: string, digits: number) {
  if (!/^\d+(?:\.\d*)?$/.test(value)) throw new Error("Enter a valid amount.");
  const [whole, fraction = ""] = value.split(".");
  if (fraction.length > digits)
    throw new Error(`Use up to ${digits} decimal places.`);
  const amount =
    BigInt(whole) * 10n ** BigInt(digits) +
    BigInt((fraction + "0".repeat(digits)).slice(0, digits) || "0");
  if (amount > BigInt(Number.MAX_SAFE_INTEGER))
    throw new Error("Amount exceeds the supported limit.");
  return amount;
}

/** Divide minor currency units equally; earlier members receive the remainder. */
export function splitAmount(
  amountMinor: number,
  memberIds: string[],
): ParticipantShare[] {
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0)
    throw new Error("Amount must be a positive whole number of minor units");
  if (!memberIds.length || new Set(memberIds).size !== memberIds.length)
    throw new Error("Choose at least one distinct participant");
  const base = Math.floor(amountMinor / memberIds.length);
  let remainder = amountMinor % memberIds.length;
  return memberIds.map((memberId) => ({
    memberId,
    owedMinor: base + (remainder-- > 0 ? 1 : 0),
  }));
}

export function calculateBalances(
  members: { id: string }[],
  expenses: {
    paid_by_member_id: string;
    amount_minor: number | string;
    shares?: { trip_member_id: string; owed_minor: number | string }[];
  }[],
  settlements: {
    from_member_id: string;
    to_member_id: string;
    amount_minor: number | string;
    status: string;
  }[] = [],
) {
  const balances = new Map(members.map(({ id }) => [id, 0n]));
  for (const expense of expenses) {
    balances.set(
      expense.paid_by_member_id,
      (balances.get(expense.paid_by_member_id) ?? 0n) +
        BigInt(expense.amount_minor),
    );
    for (const share of expense.shares ?? [])
      balances.set(
        share.trip_member_id,
        (balances.get(share.trip_member_id) ?? 0n) - BigInt(share.owed_minor),
      );
  }
  for (const settlement of settlements.filter(
    (item) => item.status === "confirmed",
  )) {
    const amount = BigInt(settlement.amount_minor);
    balances.set(
      settlement.from_member_id,
      (balances.get(settlement.from_member_id) ?? 0n) + amount,
    );
    balances.set(
      settlement.to_member_id,
      (balances.get(settlement.to_member_id) ?? 0n) - amount,
    );
  }
  return balances;
}

/** Greedy deterministic settlement plan from net member balances. */
export function suggestSettlements(balances: Map<string, bigint>) {
  const creditors = [...balances]
    .filter(([, value]) => value > 0n)
    .sort(([a], [b]) => a.localeCompare(b));
  const debtors = [...balances]
    .filter(([, value]) => value < 0n)
    .map(([id, value]) => [id, -value] as [string, bigint])
    .sort(([a], [b]) => a.localeCompare(b));
  const result: { from: string; to: string; amountMinor: bigint }[] = [];
  let i = 0,
    j = 0;
  while (i < debtors.length && j < creditors.length) {
    const amountMinor =
      debtors[i][1] < creditors[j][1] ? debtors[i][1] : creditors[j][1];
    result.push({ from: debtors[i][0], to: creditors[j][0], amountMinor });
    debtors[i][1] -= amountMinor;
    creditors[j][1] -= amountMinor;
    if (!debtors[i][1]) i++;
    if (!creditors[j][1]) j++;
  }
  return result;
}

type StoredExpenseAmounts = {
  amount_minor: string | number;
  currency: string;
  home_amount_minor?: string | number | null;
  home_currency?: string | null;
};

/** The ledger stores the split amount first and the other entered amount alongside it. */
export function enteredExpenseAmounts(
  expense: StoredExpenseAmounts,
  primary: string,
) {
  const paired =
    expense.home_currency && expense.home_amount_minor != null
      ? {
          currency: expense.home_currency,
          amountMinor: expense.home_amount_minor,
        }
      : null;
  const split = {
    currency: expense.currency,
    amountMinor: expense.amount_minor,
  };
  return expense.currency === primary
    ? { primary: split, additional: paired }
    : { primary: paired, additional: split };
}

/** Additional currency units per one unit of the primary currency. */
export function expenseExchangeRate(
  amounts: ReturnType<typeof enteredExpenseAmounts>,
) {
  const { primary, additional } = amounts;
  if (!primary || !additional) return null;
  const primaryAmount = Number(primary.amountMinor);
  const additionalAmount = Number(additional.amountMinor);
  if (
    primaryAmount <= 0 ||
    additionalAmount <= 0 ||
    !Number.isFinite(primaryAmount) ||
    !Number.isFinite(additionalAmount)
  )
    return null;
  const digits =
    currencyDigits(primary.currency, "en") -
    currencyDigits(additional.currency, "en");
  return (additionalAmount / primaryAmount) * 10 ** digits;
}

/** Allocate a full 100.00% in minor units, giving leftover units to the largest remainders. */
export function splitByPercentage(
  amountMinor: bigint,
  shares: { memberId: string; basisPoints: bigint }[],
): ParticipantShare[] {
  const totalBasisPoints = 10_000n;
  if (
    shares.reduce((sum, share) => sum + share.basisPoints, 0n) !==
    totalBasisPoints
  )
    throw new Error("Percentages must add up to 100%.");
  const allocations = shares.map(({ memberId, basisPoints }) => {
    const weighted = amountMinor * basisPoints;
    return {
      memberId,
      owedMinor: weighted / totalBasisPoints,
      remainder: weighted % totalBasisPoints,
    };
  });
  let remaining =
    amountMinor - allocations.reduce((sum, share) => sum + share.owedMinor, 0n);
  for (const share of [...allocations].sort((a, b) =>
    Number(b.remainder - a.remainder),
  )) {
    if (remaining === 0n) break;
    share.owedMinor++;
    remaining--;
  }
  return allocations.map(({ memberId, owedMinor }) => ({
    memberId,
    owedMinor: Number(owedMinor),
  }));
}
