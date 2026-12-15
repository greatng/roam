import type { Row, SheetData } from "write-excel-file/browser";
import { convertMinor, type HomeCurrency } from "./homeCurrency";
import { currencyDigits } from "./money";

export type ExportExpense = {
  description: string;
  expense_date?: string | null;
  expense_time?: string | null;
  deleted_at?: string | null;
  paid_by_member_id: string;
  amount_minor: string | number;
  currency: string;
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
  home: HomeCurrency | null,
  thai: boolean,
): SheetData {
  const headers = thai
    ? [
        "รายการ",
        "วันที่ปลายทาง",
        "เวลาปลายทาง",
        "ผู้จ่าย",
        "จำนวนเงิน",
        "สกุลเงิน",
      ]
    : [
        "Description",
        "Destination date",
        "Destination time",
        "Paid by",
        "Amount",
        "Currency",
      ];
  if (home)
    headers.push(
      ...(thai
        ? ["ยอดประมาณการ", "สกุลเงินที่บ้าน", "อัตราแลกเปลี่ยน"]
        : ["Estimated amount", "Home currency", "Home units per primary unit"]),
    );
  return [
    headers.map((value) => ({ value, fontWeight: "bold" })),
    ...expenses
      .filter((expense) => !expense.deleted_at)
      .map((expense) => {
        const row: Row = [
          expense.description,
          expense.expense_date ?? null,
          expense.expense_time ?? null,
          names.get(expense.paid_by_member_id) ?? expense.paid_by_member_id,
          amountCell(expense.amount_minor, expense.currency),
          expense.currency,
        ];
        if (home)
          row.push(
            ...(expense.currency === primary
              ? [
                  amountCell(
                    convertMinor(expense.amount_minor, primary, home),
                    home.currency,
                  ),
                  home.currency,
                  home.rate.replace(".", "").replace(/^0+|0+$/g, "").length > 15
                    ? home.rate
                    : Number(home.rate),
                ]
              : [null, null, null]),
          );
        return row;
      }),
  ];
}
