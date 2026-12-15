import type { Row, SheetData } from "write-excel-file/browser";
import { currencyDigits, expenseExchangeRate } from "./money";

export type ExportExpense = {
  description: string;
  expense_date?: string | null;
  expense_time?: string | null;
  deleted_at?: string | null;
  paid_by_member_id: string;
  amount_minor: string | number;
  currency: string;
  home_currency?: string | null;
  home_amount_minor?: string | number | null;
};

function amountCell(value: bigint | string | number, currency: string) {
  const digits = currencyDigits(currency, "en");
  const minor = BigInt(value);
  const magnitude = (minor < 0n ? -minor : minor).toString();
  const padded = magnitude.padStart(digits + 1, "0");
  const decimal =
    (minor < 0n ? "-" : "") +
    (digits ? padded.slice(0, -digits) + "." + padded.slice(-digits) : padded);
  // Excel numeric cells retain at most 15 significant digits.
  if (magnitude.replace(/0+$/, "").length > 15) return decimal;
  return {
    value: Number(decimal),
    format: digits ? "0." + "0".repeat(digits) : "0",
  };
}

export function expenseWorkbookRows(
  expenses: ExportExpense[],
  names: Map<string, string>,
  primary: string,
  thai: boolean,
): SheetData {
  const headers = thai
    ? [
        "รายการ",
        "วันที่ปลายทาง",
        "เวลาปลายทาง",
        "ผู้จ่าย",
        "จำนวนเงินทริป",
        "สกุลเงินทริป",
        "จำนวนเงินที่บ้าน",
        "สกุลเงินที่บ้าน",
        "อัตราแลกเปลี่ยน (หน่วยสกุลเงินที่บ้านต่อ 1 หน่วยสกุลเงินทริป)",
      ]
    : [
        "Description",
        "Destination date",
        "Destination time",
        "Paid by",
        "Trip amount",
        "Trip currency",
        "Home amount",
        "Home currency",
        "Exchange rate (home per 1 trip)",
      ];
  return [
    headers.map((value) => ({ value, fontWeight: "bold" })),
    ...expenses
      .filter((expense) => !expense.deleted_at)
      .map((expense) => {
        const tripCharge = expense.currency === primary;
        const homeCurrency = tripCharge
          ? expense.home_currency
          : expense.currency;
        const homeAmount = tripCharge
          ? expense.home_amount_minor
          : expense.amount_minor;
        const row: Row = [
          expense.description,
          expense.expense_date ?? null,
          expense.expense_time ?? null,
          names.get(expense.paid_by_member_id) ?? expense.paid_by_member_id,
          tripCharge ? amountCell(expense.amount_minor, primary) : null,
          tripCharge ? primary : null,
          homeAmount != null && homeCurrency
            ? amountCell(homeAmount, homeCurrency)
            : null,
          homeAmount != null ? (homeCurrency ?? null) : null,
          tripCharge ? expenseExchangeRate(expense) : null,
        ];
        return row;
      }),
  ];
}
