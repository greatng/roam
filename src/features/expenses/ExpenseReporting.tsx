import { useEffect, useState } from "preact/hooks";
import { Button } from "../../shared/ui/Button";
import { tripDateAt } from "../trips/today";
import {
  homeCurrencyOptions,
  parseHomeCurrency,
  type HomeCurrency,
} from "./homeCurrency";
import { expenseWorkbookRows, type ExportExpense } from "./expenseWorkbook";

type Translate = (en: string, th: string) => string;

export function ExpenseCurrencySettings({
  primary,
  home,
  onSave,
  tr,
}: {
  primary: string;
  home: HomeCurrency | null;
  onSave: (value: HomeCurrency | null) => void;
  tr: Translate;
}) {
  const [message, setMessage] = useState("");
  return (
    <details class="expense-reporting">
      <summary>
        {home
          ? tr(
              `Currencies · ${primary} / ${home.currency}`,
              `สกุลเงิน · ${primary} / ${home.currency}`,
            )
          : tr(`Currency · ${primary}`, `สกุลเงิน · ${primary}`)}
      </summary>
      <p>
        {tr(
          `Trip currency (primary) · ${primary}`,
          `สกุลเงินทริป (หลัก) · ${primary}`,
        )}
      </p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const fields = new FormData(event.currentTarget);
          const currency = String(fields.get("homeCurrency"));
          const rate = String(fields.get("exchangeRate"))
            .trim()
            .replace(",", ".");
          let next: HomeCurrency | null;
          try {
            next = currency ? parseHomeCurrency(currency, rate, primary) : null;
          } catch {
            setMessage(
              tr(
                "Enter a positive exchange rate with up to 12 decimal places.",
                "กรอกอัตราแลกเปลี่ยนที่มากกว่าศูนย์และมีทศนิยมไม่เกิน 12 ตำแหน่ง",
              ),
            );
            return;
          }
          try {
            onSave(next);
            setMessage(
              tr("Currency settings saved.", "บันทึกการตั้งค่าสกุลเงินแล้ว"),
            );
          } catch {
            setMessage(
              tr(
                "Could not save currency settings in this browser.",
                "ไม่สามารถบันทึกการตั้งค่าสกุลเงินในเบราว์เซอร์นี้",
              ),
            );
          }
        }}
      >
        <label>
          {tr("Home currency (secondary)", "สกุลเงินที่บ้าน (รอง)")}
          <select name="homeCurrency" defaultValue={home?.currency ?? ""}>
            <option value="">{tr("None", "ไม่ระบุ")}</option>
            {homeCurrencyOptions(primary).map((code) => (
              <option key={code} value={code}>
                {code}
              </option>
            ))}
          </select>
        </label>
        <label>
          {tr(
            `Exchange rate (home units per 1 ${primary})`,
            `อัตราแลกเปลี่ยน (หน่วยสกุลเงินที่บ้านต่อ 1 ${primary})`,
          )}
          <input
            name="exchangeRate"
            inputMode="decimal"
            defaultValue={home?.rate ?? ""}
          />
        </label>
        <p>
          {tr(
            "This rate gives an estimate. Expenses and payments use the trip currency.",
            "อัตรานี้ใช้คำนวณยอดประมาณการ ค่าใช้จ่ายและการชำระเงินใช้สกุลเงินทริป",
          )}
        </p>
        <Button type="submit">{tr("Save currencies", "บันทึกสกุลเงิน")}</Button>
        {message && <p role="status">{message}</p>}
      </form>
    </details>
  );
}

export function ExpenseExport({
  trip,
  expenses,
  members,
  home,
  tr,
  thai,
}: {
  trip: {
    title: string;
    end_date: string;
    timezone: string;
    status: string;
    base_currency: string;
  };
  expenses: ExportExpense[] | undefined;
  members: { id: string; display_name: string }[];
  home: HomeCurrency | null;
  tr: Translate;
  thai: boolean;
}) {
  const [now, setNow] = useState(() => new Date());
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  if (
    trip.status !== "archived" &&
    tripDateAt(now, trip.timezone) <= trip.end_date
  )
    return null;

  async function download() {
    if (!expenses || busy) return;
    setBusy(true);
    setFailed(false);
    try {
      const { default: writeWorkbook } =
        await import("write-excel-file/browser");
      const names = new Map(
        members.map(({ id, display_name }) => [id, display_name]),
      );
      const rows = expenseWorkbookRows(
        expenses,
        names,
        trip.base_currency,
        home,
        thai,
      );
      const title = trip.title
        .replace(/[<>:"/\\|?*]/g, "-")
        .trim()
        .slice(0, 100);
      await writeWorkbook(rows, {
        sheet: tr("Expenses", "ค่าใช้จ่าย"),
        stickyRowsCount: 1,
        columns: [36, 18, 18, 24, 16, 14, ...(home ? [22, 18, 30] : [])].map(
          (width) => ({ width }),
        ),
      }).toFile(`${title || "Trip"}-expenses.xlsx`);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <details class="expense-reporting">
      <summary>{tr("Export expenses", "ส่งออกค่าใช้จ่าย")}</summary>
      <Button
        type="button"
        onClick={() => void download()}
        disabled={busy || !expenses}
      >
        {busy
          ? tr("Preparing workbook…", "กำลังเตรียมไฟล์…")
          : tr("Download Excel (.xlsx)", "ดาวน์โหลด Excel (.xlsx)")}
      </Button>
      <p>
        {tr(
          "For Google Sheets, download the workbook, then choose File → Import → Upload in Sheets.",
          "สำหรับ Google Sheets ให้ดาวน์โหลดไฟล์ แล้วเลือก ไฟล์ → นำเข้า → อัปโหลด ใน Sheets",
        )}
      </p>
      <a href="https://sheets.google.com/" target="_blank" rel="noreferrer">
        {tr("Open Google Sheets", "เปิด Google Sheets")}
      </a>
      {failed && (
        <p role="alert">
          {tr(
            "Could not export expenses. Try again.",
            "ส่งออกค่าใช้จ่ายไม่สำเร็จ ลองอีกครั้ง",
          )}
        </p>
      )}
    </details>
  );
}
