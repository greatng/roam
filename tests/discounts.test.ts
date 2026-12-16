import { expect, it } from "vitest";
import {
  netExpense,
  resolveDiscounts,
  type DiscountInput,
} from "../src/features/expenses/discounts";
import { expenseWorkbookRows } from "../src/features/expenses/expenseWorkbook";
import { calculateBalances } from "../src/features/expenses/money";

const refund: DiscountInput = {
  kind: "refund",
  mode: "percent",
  value: "10",
  benefit: "shared",
};
const cashback: DiscountInput = {
  kind: "cashback",
  mode: "fixed",
  value: "0.25",
  benefit: "payer",
};
it("rounds discounts in minor units and assigns residual units consistently", () => {
  const discounts = resolveDiscounts([refund, refund], "105", "THB", false);
  expect(discounts.map((d) => d.amount_minor)).toEqual(["11", "11"]);
  const charge = netExpense({
    amount_minor: "105",
    paid_by_member_id: "a",
    discounts,
    shares: ["c", "b", "a"].map((trip_member_id) => ({
      trip_member_id,
      owed_minor: 35,
    })),
  });
  expect(charge.shares.map((s) => s.owed_minor)).toEqual(["27", "28", "28"]);
  expect(() =>
    resolveDiscounts(
      [{ ...refund, value: "100" }, cashback],
      "105",
      "THB",
      false,
    ),
  ).toThrow(/exceed/);
});
it("keeps a payer-only benefit with an excluded payer and exports the breakdown", () => {
  const discounts = resolveDiscounts([refund, cashback], "100", "THB", false);
  const expense = {
    amount_minor: "100",
    currency: "THB",
    description: "Snacks",
    paid_by_member_id: "a",
    discounts,
    shares: [{ trip_member_id: "b", owed_minor: "100" }],
  };
  const adjusted = netExpense(expense);
  expect(adjusted.amount_minor).toBe("65");
  expect(calculateBalances([{ id: "a" }, { id: "b" }], [adjusted])).toEqual(
    new Map([
      ["a", 90n],
      ["b", -90n],
    ]),
  );
  const [, row] = expenseWorkbookRows([expense], new Map(), "THB", false);
  expect(row[9]).toContain("Cashback · Payer only");
  expect(row.slice(10)).toEqual([
    ...[0.1, 0.25, 0.65].map((value) => ({ value, format: "0.00" })),
    "THB",
  ]);
});
