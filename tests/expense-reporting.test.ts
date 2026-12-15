import { describe, expect, it } from "vitest";
import { expenseWorkbookRows } from "../src/features/expenses/expenseWorkbook";
import {
  convertMinor,
  parseHomeCurrency,
} from "../src/features/expenses/homeCurrency";

describe("expense reporting", () => {
  it("rounds exact conversions across currency precisions", () => {
    const yen = parseHomeCurrency("JPY", "4.25", "THB");
    expect(convertMinor("200", "THB", yen)).toBe(9n);
    expect(convertMinor("-200", "THB", yen)).toBe(-9n);
    expect(
      convertMinor("1", "JPY", parseHomeCurrency("KWD", "0.0025", "JPY")),
    ).toBe(3n);
    expect(() => parseHomeCurrency("USD", "0", "THB")).toThrow();
    expect(() => parseHomeCurrency("THB", "1", "THB")).toThrow();
  });

  it("keeps destination wall time and traveler text and skips deleted rows", () => {
    const expense = {
      description: "=1+1",
      paid_by_member_id: "member",
      amount_minor: "900",
      currency: "THB",
      expense_date: "2026-11-03",
      expense_time: "23:59:00",
    };
    const rows = expenseWorkbookRows(
      [expense, { ...expense, deleted_at: "2026-11-04T00:00:00Z" }],
      new Map([["member", "Mali"]]),
      "THB",
      { currency: "JPY", rate: "4.25" },
      false,
    );
    expect(rows).toHaveLength(2);
    expect(rows[1]).toEqual([
      "=1+1",
      "2026-11-03",
      "23:59:00",
      "Mali",
      { value: 9, format: "0.00" },
      "THB",
      { value: 38, format: "0" },
      "JPY",
      4.25,
    ]);
  });
});
