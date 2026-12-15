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
      { ...expense, currency: "JPY", amount_minor: "500" },
      { ...expense, deleted_at: "2026-11-04T00:00:00Z" },
    ],
    new Map([["member", "Mali"]]),
    "THB",
    false,
  );
  expect(rows).toHaveLength(3);
  expect(rows[1]).toEqual([
    "=1+1",
    "2026-11-03",
    "23:59:00",
    "Mali",
    { value: 9, format: "0.00" },
    "THB",
    { value: 38, format: "0" },
    "JPY",
  ]);
  expect(rows[2].slice(4)).toEqual([
    null,
    null,
    { value: 500, format: "0" },
    "JPY",
  ]);
});
