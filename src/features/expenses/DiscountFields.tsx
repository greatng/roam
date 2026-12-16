import { useRef, useState } from "preact/hooks";
import { Button } from "../../shared/ui/Button";
import { ActionIcon } from "../../shared/ActionIcon";
import { formatMinor } from "./format";
import {
  type DiscountInput,
  resolveDiscounts,
  discountTotals,
} from "./discounts";

export function DiscountFields({
  thai,
  gross,
  initial,
}: {
  thai: boolean;
  gross: { amount_minor: string | number; currency: string } | null;
  initial: DiscountInput[];
}) {
  const tr = (en: string, th: string) => (thai ? th : en);
  const [rows, setRows] = useState(initial);
  const input = useRef<HTMLInputElement>(null);
  function update(next: DiscountInput[]) {
    setRows(next);
    // The existing draft writer snapshots form controls synchronously.
    if (input.current) {
      input.current.value = JSON.stringify(next);
      input.current.dispatchEvent(new Event("input", { bubbles: true }));
    }
  }
  function change(index: number, patch: Partial<DiscountInput>) {
    update(rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  }
  function summary() {
    if (!gross)
      return tr("Enter the original amount first.", "กรอกยอดเดิมก่อน");
    try {
      const discounts = resolveDiscounts(
        rows,
        String(gross.amount_minor),
        gross.currency,
        thai,
      );
      const { net } = discountTotals({ ...gross, discounts });
      return (
        tr("Net expense", "ค่าใช้จ่ายสุทธิ") +
        " · " +
        formatMinor(net, gross.currency, thai ? "th-TH" : "en")
      );
    } catch (error) {
      return error instanceof Error ? error.message : "";
    }
  }
  return (
    <div class="discount-fields">
      <input
        ref={input}
        type="hidden"
        name="discounts"
        value={JSON.stringify(rows)}
      />
      {rows.map((row, i) => (
        <fieldset key={i}>
          <legend>
            {tr("Discount", "ส่วนลด")} {i + 1}
          </legend>
          <label>
            {tr("Type", "ประเภท")}
            <select
              value={row.kind}
              onInput={(e) =>
                change(i, {
                  kind: e.currentTarget.value as DiscountInput["kind"],
                })
              }
            >
              <option value="refund">{tr("Tax refund", "คืนภาษี")}</option>
              <option value="cashback">{tr("Cashback", "เงินคืน")}</option>
              <option value="other">{tr("Other", "อื่น ๆ")}</option>
            </select>
          </label>
          <label>
            {tr("Benefit", "ผู้รับส่วนลด")}
            <select
              value={row.benefit}
              onInput={(e) =>
                change(i, {
                  benefit: e.currentTarget.value as DiscountInput["benefit"],
                })
              }
            >
              <option value="shared">
                {tr("Share proportionally", "แบ่งตามสัดส่วน")}
              </option>
              <option value="payer">{tr("Payer only", "เฉพาะผู้จ่าย")}</option>
            </select>
          </label>
          <label>
            {tr("Calculate by", "วิธีคำนวณ")}
            <select
              value={row.mode}
              onInput={(e) =>
                change(i, {
                  mode: e.currentTarget.value as DiscountInput["mode"],
                  value: "",
                })
              }
            >
              <option value="fixed">{tr("Amount", "จำนวนเงิน")}</option>
              <option value="percent">
                {tr("% of original", "% ของยอดเดิม")}
              </option>
            </select>
          </label>
          <label>
            {tr("Discount value", "มูลค่าส่วนลด")}{" "}
            {row.mode === "percent" ? "%" : gross?.currency}
            <input
              required
              inputMode="decimal"
              value={row.value}
              onInput={(e) => change(i, { value: e.currentTarget.value })}
            />
          </label>
          <Button
            size="small"
            appearance="tertiary"
            type="button"
            onClick={() => update(rows.filter((_, j) => j !== i))}
          >
            {tr("Remove discount", "ลบส่วนลด")}
          </Button>
        </fieldset>
      ))}
      <div class="expense-editor-actions">
        <Button
          type="button"
          appearance="secondary"
          size="small"
          prefix={<ActionIcon kind="add" />}
          onClick={() =>
            update([
              ...rows,
              { kind: "refund", benefit: "shared", mode: "fixed", value: "" },
            ])
          }
        >
          {tr("Add discount", "เพิ่มส่วนลด")}
        </Button>
        {rows.length > 0 && (
          <output>
            {rows.every((row) => row.value.trim())
              ? summary()
              : tr(
                  "Use the original amount for splits.",
                  "แบ่งจากยอดเดิมก่อนหักส่วนลด",
                )}
          </output>
        )}
      </div>
      {rows.length > 0 && (
        <p class="expense-meta">
          {tr(
            "Enter shares before discounts. Payer-only discounts leave other shares unchanged.",
            "กรอกส่วนแบ่งก่อนหักส่วนลด ส่วนลดเฉพาะผู้จ่ายไม่เปลี่ยนยอดของคนอื่น",
          )}
        </p>
      )}
    </div>
  );
}
