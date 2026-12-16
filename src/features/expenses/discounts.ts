import { parseMajorAmount, parsePercentage } from "./money";
import { formatMinor, minorToMajorInput } from "./format";

export type Discount = {
  kind: "refund" | "cashback" | "other";
  benefit: "shared" | "payer";
  amount_minor: string;
  basis_points?: number;
};
export type DiscountInput = Pick<Discount, "kind" | "benefit"> & {
  mode: "fixed" | "percent";
  value: string;
};
type Charge = {
  amount_minor: string | number;
  discounts?: Discount[];
};

export function discountInputs(
  items: Discount[],
  currency: string,
): DiscountInput[] {
  return items.map(({ kind, benefit, basis_points, amount_minor }) => ({
    kind,
    benefit,
    mode: basis_points ? "percent" : "fixed",
    value: basis_points
      ? String(basis_points / 100)
      : minorToMajorInput(amount_minor, currency, "en"),
  }));
}

export function resolveDiscounts(
  inputs: DiscountInput[],
  gross: string,
  currency: string,
  thai: boolean,
): Discount[] {
  let remaining = BigInt(gross);
  return inputs.map(({ kind, benefit, mode, value }) => {
    const percent = mode === "percent" ? parsePercentage(value.trim()) : null;
    const amount =
      percent === null
        ? parseMajorAmount(value.trim(), currency, "en")
        : (BigInt(gross) * percent + 5000n) / 10000n;
    if (amount <= 0n || (percent !== null && percent > 10000n))
      throw new Error(
        thai
          ? "กรอกส่วนลดมากกว่าศูนย์ เปอร์เซ็นต์ต้องไม่เกิน 100%"
          : "Enter a positive discount. Percentages cannot exceed 100%.",
      );
    remaining -= amount;
    if (remaining < 0n)
      throw new Error(
        thai ? "ส่วนลดรวมเกินยอดเดิม" : "Discounts exceed the original amount.",
      );
    return {
      kind,
      benefit,
      amount_minor: String(amount),
      ...(percent === null ? {} : { basis_points: Number(percent) }),
    };
  });
}

export function discountLabel(item: Discount, currency: string, thai: boolean) {
  const kind = {
    refund: thai ? "คืนภาษี" : "Tax refund",
    cashback: thai ? "เงินคืน" : "Cashback",
    other: thai ? "ส่วนลด" : "Discount",
  }[item.kind];
  const benefit =
    item.benefit === "shared"
      ? thai
        ? "แบ่งตามสัดส่วน"
        : "Shared"
      : thai
        ? "เฉพาะผู้จ่าย"
        : "Payer only";
  return [
    kind + (item.basis_points ? " (" + item.basis_points / 100 + "%)" : ""),
    benefit,
    formatMinor(-BigInt(item.amount_minor), currency, thai ? "th-TH" : "en"),
  ].join(" · ");
}

export function discountTotals(expense: Charge) {
  let shared = 0n,
    payer = 0n;
  for (const d of expense.discounts ?? []) {
    if (d.benefit === "shared") shared += BigInt(d.amount_minor);
    else payer += BigInt(d.amount_minor);
  }
  return { shared, payer, net: BigInt(expense.amount_minor) - shared - payer };
}

// Match trip_currency_balances: distribute leftover minor units by largest
// fractional remainder, breaking ties by member UUID independently of row order.
export function netExpense(
  expense: Charge & {
    paid_by_member_id: string;
    shares?: { trip_member_id: string; owed_minor: string | number }[];
  },
) {
  if (!expense.discounts?.length)
    return {
      paid_by_member_id: expense.paid_by_member_id,
      amount_minor: expense.amount_minor,
      shares: expense.shares ?? [],
    };
  const { payer, net } = discountTotals(expense);
  const gross = BigInt(expense.amount_minor);
  const target = net + payer;
  const parts = (expense.shares ?? []).map(({ trip_member_id, owed_minor }) => {
    const weighted = BigInt(owed_minor) * target;
    return {
      trip_member_id,
      owed_minor: weighted / gross,
      remainder: weighted % gross,
    };
  });
  let left = target - parts.reduce((sum, p) => sum + p.owed_minor, 0n);
  for (const part of [...parts].sort((a, b) =>
    a.remainder === b.remainder
      ? a.trip_member_id < b.trip_member_id
        ? -1
        : 1
      : a.remainder > b.remainder
        ? -1
        : 1,
  )) {
    if (left-- <= 0n) break;
    part.owed_minor++;
  }
  if (payer) {
    const self = parts.find(
      (p) => p.trip_member_id === expense.paid_by_member_id,
    );
    if (self) self.owed_minor -= payer;
    else
      parts.push({
        trip_member_id: expense.paid_by_member_id,
        owed_minor: -payer,
        remainder: 0n,
      });
  }
  return {
    paid_by_member_id: expense.paid_by_member_id,
    amount_minor: String(net),
    shares: parts.map(({ trip_member_id, owed_minor }) => ({
      trip_member_id,
      owed_minor: String(owed_minor),
    })),
  };
}
