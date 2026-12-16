import { expect, it } from "vitest";
import { expenseWorkbookRows } from "../src/features/expenses/expenseWorkbook";

it("exports actual amounts, leaves absent currencies blank, and skips deleted charges", () => {
  const expense = {
    description: "=1+1",
    paid_by_member_id: "member",
    amount_minor: "900",
    currency: "THB",
    expense_date: "2026-11-03",
    expense_time: "23:59:00",
  };
  const rows = expenseWorkbookRows(
    [
      { ...expense, home_currency: "JPY", home_amount_minor: "38" },
      {
        ...expense,
        currency: "JPY",
        amount_minor: "38",
        home_currency: "THB",
        home_amount_minor: "900",
      },
      { ...expense, currency: "JPY", amount_minor: "500" },
      { ...expense, deleted_at: "2026-11-04T00:00:00Z" },
    ],
    new Map([["member", "Mali"]]),
    "THB",
    false,
  );
  expect(rows).toHaveLength(4);
  expect(rows[1]).toEqual([
    "=1+1",
    "2026-11-03",
    "23:59:00",
    "Mali",
    { value: 9, format: "0.00" },
    "THB",
    { value: 38, format: "0" },
    "JPY",
    expect.closeTo(38 / 9, 12),
  ]);
  expect(rows[2]).toEqual(rows[1]);
  expect(rows[3].slice(4)).toEqual([
    null,
    null,
    { value: 500, format: "0" },
    "JPY",
    null,
  ]);
});

it("accounts for three-decimal home currencies without rounding small rates to zero", () => {
  const [, row] = expenseWorkbookRows(
    [
      {
        description: "Charge",
        paid_by_member_id: "member",
        currency: "JPY",
        amount_minor: "10000",
        home_currency: "KWD",
        home_amount_minor: "1",
      },
    ],
    new Map(),
    "JPY",
    false,
  );
  expect(row[8]).toBeCloseTo(0.0000001, 12);
});
