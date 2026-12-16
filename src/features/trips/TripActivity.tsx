import { formatMinor, minorToMajorInput } from "../expenses/format";
import { DiscountFields } from "../expenses/DiscountFields";
import {
  type Discount,
  discountInputs,
  discountLabel,
  discountTotals,
  netExpense,
  resolveDiscounts,
} from "../expenses/discounts";
import { ExpenseDialog } from "../expenses/ExpenseDialog";
import {
  ExpenseCurrencySettings,
  ExpenseExport,
} from "../expenses/ExpenseReporting";
import {
  homeCurrencyOptions,
  readHomeCurrency,
} from "../expenses/homeCurrency";
import {
  ActivityTagBadge,
  ActivityTagField,
  type ActivityTag,
} from "../plan/ActivityTag";
import { Preparation } from "./Preparation";
import { Button } from "../../shared/ui/Button";
import { IconButton } from "../../shared/ui/IconButton";
import { ReceiptAttachment } from "../expenses/receipts/ReceiptAttachment";
import { ReceiptDraftPicker } from "../expenses/receipts/ReceiptDraftPicker";
import { useExpenseDraft } from "../expenses/useExpenseDraft";
import {
  uploadExpenseReceipt,
  removeExpenseReceiptFiles,
  listExpenseReceiptCleanups,
} from "../expenses/receipts/api";
import { OverflowMenu } from "../../shared/ui/OverflowMenu";
import { TransportSelect } from "../plan/TransportSelect";
import { ActionIcon } from "../../shared/ActionIcon";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { Fragment, type ComponentChildren } from "preact";
import { useQuery, useQueryClient } from "@tanstack/preact-query";
import { supabase } from "../../shared/supabase/client";
import {
  cacheTripData,
  localDb,
  pendingOperations,
  queueOperation,
  readCachedTripData,
} from "../offline/db";
import {
  calculateBalances,
  enteredExpenseAmounts,
  expenseExchangeRate,
  currencyIncrement,
  parseMajorAmount,
  parsePercentage,
  splitAmount,
  splitByPercentage,
  suggestSettlements,
} from "../expenses/money";
import Plan from "../plan/Plan";
import { tripWallTimeToIso } from "../plan/timezone";
import { addCalendarDays, formatDateLabel } from "../plan/dates";
import { stayForDate } from "../plan/day";
import {
  claimOperation,
  discardOperation,
  queuedOperationCount,
  retryOperation,
} from "../offline/actions";
import {
  clampTripDate,
  todayStops,
  stopsForTripDay,
  tripDateAt,
} from "./today";
import { revealEditor } from "../../shared/editor-navigation";

function revealOpenEditor(event: Event) {
  const details = event.currentTarget as HTMLDetailsElement;
  if (details.open) revealEditor(details.querySelector("form"));
}

type Member = {
  id: string;
  trip_id: string;
  user_id: string | null;
  display_name: string;
  role: string;
  status: string;
  managed_by_user_id: string | null;
  can_edit_plan?: boolean;
};
type Trip = {
  id: string;
  title: string;
  base_currency: string;
  timezone: string;
  start_date: string;
  end_date: string;
  status: string;
};
type Item = {
  id: string;
  trip_id: string;
  title: string;
  starts_at: string | null;
  address: string | null;
  latitude: number | null;
  longitude: number | null;
  meeting_info: string | null;
  notes: string | null;
  activity_tag?: ActivityTag | null;
  transport_mode: string | null;
  position: number;
  version: number;
  plan_date?: string | null;
};
type ExpenseAmounts = {
  discounts?: Discount[];
  amount_minor: number | string;
  currency: string;
  home_currency?: string | null;
  home_amount_minor?: string | number | null;
};
type Expense = ExpenseAmounts & {
  id: string;
  trip_id: string;
  paid_by_member_id: string;
  description: string;
  created_at: string;
  expense_date?: string | null;
  expense_time?: string | null;
  deleted_at?: string | null;
  deleted_by?: string | null;
  version?: number;
  shares?: { trip_member_id: string; owed_minor: number | string }[];
};
type BalanceRow = {
  trip_member_id: string;
  net_minor: string;
  currency?: string;
};
type Settlement = {
  id: string;
  from_member_id: string;
  to_member_id: string;
  currency?: string;
  amount_minor: string;
  status: string;
};
type ExpenseRevision = {
  id: string;
  expense_id: string;
  changed_at: string;
  previous_version: number;
  previous_values: {
    expense?: ExpenseAmounts & { description: string };
  };
  result_values: {
    expense?: ExpenseAmounts & { description: string };
  } | null;
};
type EmergencyCardData = {
  trip_id: string;
  hotel_name: string | null;
  hotel_address: string | null;
  hotel_phone: string | null;
  emergency_contact_name: string | null;
  emergency_contact_phone: string | null;
};
type NightDestination = {
  trip_id: string;
  night_date: string;
  city: string;
  transport_mode: string | null;
  version: number;
};
type StaySummary = {
  id: string;
  trip_id: string;
  check_in_date: string;
  check_out_date: string;
  name: string;
  address: string | null;
  phone: string | null;
  version: number;
};
const id = () => crypto.randomUUID();
const errText = (e: unknown) =>
  e instanceof Error ? e.message : "Please try again when connected.";
function mayUseOfflineCache(error: unknown) {
  const candidate = error as { status?: number; code?: string } | null;
  if (
    candidate?.status === 401 ||
    candidate?.status === 403 ||
    candidate?.code === "42501" ||
    candidate?.code === "PGRST301"
  )
    return false;
  return !navigator.onLine || !candidate?.status || candidate.status >= 500;
}
function toTripLocal(value: string, timezone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(value));
  const p = Object.fromEntries(parts.map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

function openNativeDatePicker(input: HTMLInputElement) {
  try {
    if (typeof input.showPicker !== "function") return false;
    input.showPicker();
    return true;
  } catch {
    // Embedded previews can restrict the scripted picker. Keep the native action.
    return false;
  }
}

export function TripActivity({
  trip,
  members,
  uid,
  thai,
  refreshStatus,
  tripSettings,
  expenseGroups,
  expenseGroup = false,
  groupControls,
}: {
  trip: Trip;
  members: Member[];
  uid: string;
  thai: boolean;
  refreshStatus: ComponentChildren;
  tripSettings?: ComponentChildren;
  expenseGroups?: Trip[];
  expenseGroup?: boolean;
  groupControls?: ComponentChildren;
}) {
  const tr = (en: string, th: string) => (thai ? th : en);
  const destinationTimezone = trip.timezone;
  const deviceTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const homeKey = `roam-home-currency:${uid}:${trip.id}`;
  const savedHome = useMemo(
    () => readHomeCurrency(homeKey, trip.base_currency),
    [homeKey, trip.base_currency],
  );
  const [homeOverride, setHomeOverride] = useState<{
    key: string;
    primary: string;
    value: string | null;
  }>();
  const home =
    homeOverride?.key === homeKey && homeOverride.primary === trip.base_currency
      ? homeOverride.value
      : savedHome;

  const locale = thai ? "th-TH" : "en";

  function expenseAmountLabel(expense: ExpenseAmounts) {
    const { primary, additional } = enteredExpenseAmounts(
      expense,
      trip.base_currency,
    );
    return [primary, additional]
      .filter((amount) => amount != null)
      .map(({ amountMinor, currency }) =>
        formatMinor(amountMinor, currency, locale),
      )
      .join(" · ");
  }

  function expenseRateLabel(expense: ExpenseAmounts) {
    const amounts = enteredExpenseAmounts(expense, trip.base_currency);
    const rate = expenseExchangeRate(amounts);
    if (rate == null) return null;
    const amount = new Intl.NumberFormat(locale, {
      maximumSignificantDigits: 8,
    }).format(rate);
    return (
      <p class="expense-meta">
        {tr("Exchange rate", "อัตราแลกเปลี่ยน")} · 1 {amounts.primary?.currency}{" "}
        ≈ {amount} {amounts.additional?.currency}
      </p>
    );
  }

  function readExpenseAmounts(fields: FormData) {
    function read(name: string, currency: string) {
      const value = String(fields.get(name) ?? "").trim();
      if (!value) return null;
      const amount = parseMajorAmount(value, currency, locale);
      if (amount <= 0n)
        throw new Error(
          tr("Amount must be greater than zero.", "จำนวนเงินต้องมากกว่าศูนย์"),
        );
      return amount.toString();
    }
    const tripAmount = read("amount", trip.base_currency);
    const homeCode = String(fields.get("additionalCurrency") ?? "");
    const hasAdditionalAmount = String(
      fields.get("additionalAmount") ?? "",
    ).trim();
    if (hasAdditionalAmount && (!homeCode || homeCode === trip.base_currency)) {
      throw new Error(
        tr(
          "Choose a currency for the additional amount.",
          "เลือกสกุลเงินสำหรับจำนวนเงินเพิ่มเติม",
        ),
      );
    }
    const homeAmount = homeCode ? read("additionalAmount", homeCode) : null;
    if (homeAmount) {
      return {
        p_amount_minor: homeAmount,
        p_currency: homeCode,
        ...(tripAmount
          ? {
              p_home_amount_minor: tripAmount,
              p_home_currency: trip.base_currency,
            }
          : { p_home_only: true }),
      };
    }
    if (tripAmount)
      return { p_amount_minor: tripAmount, p_currency: trip.base_currency };
    throw new Error(
      tr("Enter at least one amount.", "กรอกจำนวนเงินอย่างน้อยหนึ่งสกุล"),
    );
  }

  const [preview, setPreview] = useState<ExpenseAmounts | null>(null);
  function updateAmountPreview(form: HTMLFormElement) {
    try {
      const amounts = readExpenseAmounts(new FormData(form));
      if ("p_home_amount_minor" in amounts && amounts.p_home_amount_minor) {
        setPreview({
          amount_minor: amounts.p_amount_minor,
          currency: amounts.p_currency,
          home_amount_minor: amounts.p_home_amount_minor,
          home_currency: trip.base_currency,
        });
        return;
      }
      setPreview({
        amount_minor: amounts.p_amount_minor,
        currency: amounts.p_currency,
      });
      return;
    } catch {
      // Incomplete amounts are validated on submit.
    }
    setPreview(null);
  }
  function previewOnInput(event: Event) {
    const field = event.target as HTMLInputElement;
    if (
      ["amount", "additionalCurrency", "additionalAmount"].includes(field.name)
    )
      updateAmountPreview(event.currentTarget as HTMLFormElement);
  }

  function additionalCurrencyFields(
    currency: string | null,
    amount?: string | number | null,
  ) {
    const options = homeCurrencyOptions(trip.base_currency);
    if (currency && !options.includes(currency)) options.unshift(currency);
    return (
      <>
        <label>
          {tr("Additional currency", "สกุลเงินเพิ่มเติม")}
          <select name="additionalCurrency" key={currency ?? ""}>
            <option value="" selected={!currency}>
              {tr("Select currency", "เลือกสกุลเงิน")}
            </option>
            {options.map((code) => (
              <option key={code} value={code} selected={code === currency}>
                {code}
              </option>
            ))}
          </select>
        </label>
        <label>
          {tr("Additional amount", "จำนวนเงินเพิ่มเติม")}
          <input
            name="additionalAmount"
            inputMode="decimal"
            defaultValue={
              amount != null && currency
                ? minorToMajorInput(amount, currency, locale)
                : undefined
            }
          />
        </label>
        {preview && expenseRateLabel(preview)}
      </>
    );
  }

  function correctionHomeField(expense: Expense) {
    const { additional } = enteredExpenseAmounts(expense, trip.base_currency);
    return additionalCurrencyFields(
      additional?.currency ?? home,
      additional?.amountMinor,
    );
  }

  function correctionPrimaryAmount(expense: Expense) {
    const { primary } = enteredExpenseAmounts(expense, trip.base_currency);
    return primary
      ? minorToMajorInput(primary.amountMinor, primary.currency, locale)
      : undefined;
  }

  function expenseShares(
    fields: FormData,
    amountMinor: string,
    currency: string,
  ) {
    const selected = approved
      .filter(({ id }) => fields.get(`share-${id}`) === "on")
      .map(({ id }) => id);
    const total = BigInt(amountMinor);
    const method = fields.get("splitMethod");
    if (method === "percentage") {
      const percentages = selected.map((memberId) => ({
        memberId,
        // Two percentage decimal places correspond to basis points.
        basisPoints: parsePercentage(
          String(fields.get(`percent-${memberId}`) ?? "").trim() || "0",
        ),
      }));
      if (
        percentages.reduce((sum, share) => sum + share.basisPoints, 0n) !==
        10_000n
      ) {
        throw new Error(
          tr("Percentages must add up to 100%.", "เปอร์เซ็นต์ต้องรวมเป็น 100%"),
        );
      }
      return splitByPercentage(total, percentages);
    }
    if (method === "amount") {
      const amounts = selected.map((memberId) => ({
        memberId,
        owedMinor: parseMajorAmount(
          String(fields.get(`owed-${memberId}`) ?? "").trim() || "0",
          currency,
          locale,
        ),
      }));
      if (
        !amounts.length ||
        amounts.reduce((sum, share) => sum + share.owedMinor, 0n) !== total
      ) {
        throw new Error(
          tr(
            `Shares must add up to ${formatMinor(total, currency, locale)}.`,
            `ส่วนแบ่งต้องรวมเป็น ${formatMinor(total, currency, locale)}`,
          ),
        );
      }
      return amounts.map(({ memberId, owedMinor }) => ({
        memberId,
        owedMinor: Number(owedMinor),
      }));
    }
    return splitAmount(Number(total), selected);
  }

  function splitFields(expense?: Expense) {
    const saved = new Map(
      expense?.shares?.map(({ trip_member_id, owed_minor }) => [
        trip_member_id,
        String(owed_minor),
      ]),
    );
    const members = approved.filter(({ id }) => !expense || saved.has(id));
    const total = Number(expense?.amount_minor ?? 0);
    const equal =
      !expense ||
      !members.length ||
      !Number.isSafeInteger(total) ||
      splitAmount(
        total,
        members.map(({ id }) => id),
      ).every(
        ({ memberId, owedMinor }) => saved.get(memberId) === String(owedMinor),
      );

    return (
      <fieldset class="expense-split-fields">
        <legend>{tr("Split between", "หารกับใครบ้าง")}</legend>
        <label>
          {tr("Split method", "วิธีแบ่งค่าใช้จ่าย")}
          <select name="splitMethod">
            <option value="equal" selected={equal}>
              {tr("Equally", "เท่ากัน")}
            </option>
            <option value="percentage">
              {tr("By percentage", "ตามเปอร์เซ็นต์")}
            </option>
            <option value="amount" selected={!equal}>
              {tr("By amount", "ตามจำนวนเงิน")}
            </option>
          </select>
        </label>
        <p class="expense-split-amount expense-meta">
          {tr(
            "Enter each share in the currency used for this split.",
            "กรอกส่วนแบ่งแต่ละคนด้วยสกุลเงินที่ใช้หาร",
          )}
        </p>
        {approved.map((member) => (
          <div class="expense-split-member" key={member.id}>
            <label class="check-option">
              <input
                type="checkbox"
                name={`share-${member.id}`}
                defaultChecked={!expense || saved.has(member.id)}
              />
              {member.display_name}
            </label>
            <label class="expense-split-percent">
              {tr(
                `Percentage for ${member.display_name}`,
                `เปอร์เซ็นต์ของ ${member.display_name}`,
              )}
              <input name={`percent-${member.id}`} inputMode="decimal" />
            </label>
            <label class="expense-split-amount">
              {tr(
                `Amount for ${member.display_name}`,
                `จำนวนเงินของ ${member.display_name}`,
              )}
              <input
                name={`owed-${member.id}`}
                inputMode="decimal"
                defaultValue={
                  expense && saved.has(member.id)
                    ? minorToMajorInput(
                        saved.get(member.id)!,
                        expense.currency,
                        locale,
                      )
                    : undefined
                }
              />
            </label>
          </div>
        ))}
      </fieldset>
    );
  }

  const [selectedGroupId, setSelectedGroupId] = useState("");
  const selectedGroup = expenseGroups?.find(
    (group) => group.id === selectedGroupId,
  );
  const [creatingGroup, setCreatingGroup] = useState(false);

  async function createExpenseGroup(event: Event) {
    event.preventDefault();
    if (creatingGroup) return;
    const form = event.currentTarget as HTMLFormElement;
    const fields = new FormData(form);
    setCreatingGroup(true);
    setNotice("");
    try {
      const { data, error } = await supabase.rpc("create_expense_group", {
        p_trip_id: trip.id,
        p_title: String(fields.get("groupName")).trim(),
        p_member_ids: fields.getAll("groupMember").map(String),
      });
      if (error) throw error;
      await queryClient.invalidateQueries();
      if (typeof data === "string") setSelectedGroupId(data);
      form.reset();
      setPanel(null);
    } catch (error) {
      setNotice(
        error instanceof Error
          ? error.message
          : tr(
              "Could not create the expense group.",
              "สร้างกลุ่มค่าใช้จ่ายไม่สำเร็จ",
            ),
      );
    } finally {
      setCreatingGroup(false);
    }
  }

  const queryClient = useQueryClient();
  const expenseDraft = useExpenseDraft(uid, trip.id);
  const expensePhoto = expenseDraft.photo;
  const [compressingExpensePhoto, setCompressingExpensePhoto] = useState(false);
  const [savingExpense, setSavingExpense] = useState(false);
  const [expenseActionBusy, setExpenseActionBusy] = useState(false);
  const [settlementBusy, setSettlementBusy] = useState(false);
  const settlementInFlight = useRef(false);
  const settlementAttempts = useRef(new Map<string, string>());
  const [expenseToCorrect, setExpenseToCorrect] = useState<string | null>(null);
  const correctionForm = useRef<HTMLFormElement>(null);

  const approved = members.filter(
    (m) => m.trip_id === trip.id && m.status === "approved",
  );
  const tripMembers = members.filter((m) => m.trip_id === trip.id);
  const me = approved.find((m) => m.user_id === uid);
  const organizer = me?.role === "organizer";
  const canEditPlan = organizer || me?.can_edit_plan === true;
  type TripTab = "today" | "plan" | "expenses" | "preparation" | "trip";
  const tabKey = `roam-trip-tab:${uid}:${trip.id}`;
  function readTab(): TripTab {
    if (expenseGroup) return "expenses";
    try {
      const value = sessionStorage.getItem(tabKey);
      return value === "plan" ||
        value === "expenses" ||
        value === "preparation" ||
        value === "trip"
        ? value
        : "today";
    } catch {
      return "today";
    }
  }
  const [tab, setTabState] = useState<TripTab>(readTab);
  useEffect(() => {
    setTabState(readTab());
  }, [tabKey]);
  function setTab(value: TripTab) {
    setTabState(value);
    try {
      sessionStorage.setItem(tabKey, value);
    } catch {
      // Navigation remains usable when browser session storage is unavailable.
    }
  }
  const seniorKey = `travelmate-senior:${uid}`;
  const [senior, setSenior] = useState(
    () => localStorage.getItem(seniorKey) === "true",
  );
  const [editing, setEditing] = useState<Item | null>(null);
  const [stayToEdit, setStayToEdit] = useState<StaySummary | null>(null);
  const tabs = useRef<HTMLElement>(null);
  useEffect(() => {
    const row = tabs.current;
    const current = row?.querySelector('[aria-current="page"]');
    if (!row || !current) return;
    const left = row.getBoundingClientRect().left + row.clientLeft;
    const right = left + row.clientWidth;
    const button = current.getBoundingClientRect();
    if (button.left < left) row.scrollLeft += button.left - left;
    else if (button.right > right) row.scrollLeft += button.right - right;
  }, [tab, senior]);
  const [panel, setPanel] = useState<
    "group" | "entry" | "balances" | "options" | "rename" | null
  >(null);
  const [renaming, setRenaming] = useState(false);
  const canRename = expenseGroup && organizer && trip.status === "active";
  async function renameGroup(event: Event) {
    event.preventDefault();
    if (!canRename || renaming) return;
    const title = String(
      new FormData(event.currentTarget as HTMLFormElement).get("groupName") ??
        "",
    ).trim();
    if (!title) {
      setNotice(tr("Enter a group name.", "กรอกชื่อกลุ่ม"));
      return;
    }
    setRenaming(true);
    setNotice("");
    try {
      const { error } = await supabase.rpc("rename_expense_group", {
        p_trip_id: trip.id,
        p_title: title,
      });
      if (error) throw error;
      await queryClient.invalidateQueries({ queryKey: ["trips", uid] });
      setPanel(null);
    } catch {
      setNotice(
        tr(
          "Could not rename the group. Please try again.",
          "เปลี่ยนชื่อกลุ่มไม่สำเร็จ โปรดลองอีกครั้ง",
        ),
      );
    } finally {
      setRenaming(false);
    }
  }
  const [detailId, setDetailId] = useState<string | null>(null);
  const [showSettlements, setShowSettlements] = useState(false);
  const closeLabel = tr("Close", "ปิด");
  const dismissPanel = () => setPanel(null);
  useEffect(() => {
    const form = correctionForm.current ?? expenseDraft.form.current;
    if (form) updateAmountPreview(form);
    else setPreview(null);
  }, [panel, expenseToCorrect, expenseDraft.restored, tab]);
  useEffect(() => {
    if (expenseDraft.restored && trip.status === "active") setPanel("entry");
  }, [expenseDraft.restored, trip.status]);
  const stopEditor = useRef<HTMLDetailsElement>(null);
  const [stopEditorOpen, setStopEditorOpen] = useState(false);
  const [notice, setNotice] = useState("");
  const [offline, setOffline] = useState(!navigator.onLine);
  useEffect(() => {
    setSenior(localStorage.getItem(seniorKey) === "true");
  }, [seniorKey]);
  useEffect(() => {
    localStorage.setItem(seniorKey, String(senior));
    if (senior && !expenseGroup) setTab("today");
  }, [seniorKey, senior, expenseGroup]);
  useEffect(() => {
    const update = () => setOffline(!navigator.onLine);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);
  const [pending, setPending] = useState(0);
  const [outbox, setOutbox] = useState<
    Awaited<ReturnType<typeof pendingOperations>>
  >([]);
  const [usingCache, setUsingCache] = useState(false);
  const itineraryQuery = useQuery({
    queryKey: ["itinerary", uid, trip.id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("itinerary_items")
        .select("*")
        .eq("trip_id", trip.id)
        .order("starts_at")
        .order("position");
      if (error && mayUseOfflineCache(error)) {
        const local = await readCachedTripData<Item[]>(
          uid,
          trip.id,
          "itinerary",
        );
        if (local) {
          setUsingCache(true);
          return local;
        }
      }
      if (error) {
        throw error;
      }
      const rows = (data ?? []) as Item[];
      setUsingCache(false);
      await cacheTripData(uid, trip.id, "itinerary", rows);
      return rows;
    },
  });
  const expensesQuery = useQuery({
    queryKey: ["expenses", uid, trip.id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("expenses")
        .select(
          "*,amount_minor::text,home_amount_minor::text,expense_shares(trip_member_id,owed_minor::text)",
        )
        .eq("trip_id", trip.id)
        .is("deleted_at", null)
        .order("created_at", { ascending: false });
      if (error && mayUseOfflineCache(error)) {
        const local = await readCachedTripData<Expense[]>(
          uid,
          trip.id,
          "expenses",
        );
        if (local) {
          setUsingCache(true);
          return local;
        }
      }
      if (error) {
        throw error;
      }
      const rows = (data ?? []).map((row) => ({
        ...row,
        shares: row.expense_shares,
      })) as unknown as Expense[];
      setUsingCache(false);
      await cacheTripData(uid, trip.id, "expenses", rows);
      return rows as Expense[];
    },
  });
  const expenseRevisionsQuery = useQuery({
    queryKey: ["expense-revisions", uid, trip.id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("expense_revisions")
        .select(
          "id,expense_id,changed_at,previous_version,previous_values,result_values",
        )
        .eq("trip_id", trip.id)
        .order("changed_at", { ascending: false });
      if (error) throw error;
      return (data ?? []) as unknown as ExpenseRevision[];
    },
  });
  const actualToday = tripDateAt(new Date(), deviceTimezone);
  const [selectedDay, setSelectedDay] = useState(() =>
    clampTripDate(actualToday, trip),
  );
  useEffect(() => {
    setSelectedDay(clampTripDate(tripDateAt(new Date(), deviceTimezone), trip));
  }, [trip.id, trip.start_date, trip.end_date, deviceTimezone]);
  const isActualToday = selectedDay === actualToday;
  const dayLabel = formatDateLabel(selectedDay, thai ? "th-TH" : "en");
  const tonightQuery = useQuery({
    queryKey: ["tonight", uid, trip.id],
    queryFn: async () => {
      const [
        { data: nights, error: nightError },
        { data: stays, error: stayError },
      ] = await Promise.all([
        supabase
          .from("nightly_destinations")
          .select("*")
          .eq("trip_id", trip.id)
          .order("night_date"),
        supabase
          .from("stays")
          .select("*")
          .eq("trip_id", trip.id)
          .order("check_in_date"),
      ]);
      if (nightError && !mayUseOfflineCache(nightError)) throw nightError;
      if (stayError && !mayUseOfflineCache(stayError)) throw stayError;
      if (
        (nightError && mayUseOfflineCache(nightError)) ||
        (stayError && mayUseOfflineCache(stayError))
      ) {
        const [cachedNights, cachedStays] = await Promise.all([
          readCachedTripData<NightDestination[]>(uid, trip.id, "nightly_plan"),
          readCachedTripData<StaySummary[]>(uid, trip.id, "stays"),
        ]);
        if (cachedNights || cachedStays)
          return { nights: cachedNights ?? [], stays: cachedStays ?? [] };
      }
      if (nightError) throw nightError;
      if (stayError) throw stayError;
      const nightRows = (nights ?? []) as NightDestination[];
      const stayRows = (stays ?? []) as StaySummary[];
      await Promise.all([
        cacheTripData(uid, trip.id, "nightly_plan", nightRows),
        cacheTripData(uid, trip.id, "stays", stayRows),
      ]);
      return { nights: nightRows, stays: stayRows };
    },
  });
  const selectedNight = tonightQuery.data?.nights.find(
    (night) => night.night_date === selectedDay,
  );
  const selectedStay = tonightQuery.data?.stays
    ? stayForDate(tonightQuery.data.stays, selectedDay)
    : undefined;
  const settlementKey = ["settlements", uid, trip.id];
  const settlementsQuery = useQuery({
    queryKey: settlementKey,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("settlements")
        .select("*,amount_minor::text")
        .eq("trip_id", trip.id);
      if (error && mayUseOfflineCache(error)) {
        const local = await readCachedTripData<Settlement[]>(
          uid,
          trip.id,
          "settlements",
        );
        if (local) return local;
      }
      if (error) throw error;
      const rows = (data ?? []) as Settlement[];
      await cacheTripData(uid, trip.id, "settlements", rows);
      return rows;
    },
  });
  useEffect(() => {
    void (async () => {
      const { data, error } = await supabase
        .from("emergency_cards")
        .select("*")
        .eq("trip_id", trip.id)
        .maybeSingle();
      if (!error) await cacheTripData(uid, trip.id, "emergency", data);
    })();
  }, [uid, trip.id]);
  const serverBalancesQuery = useQuery({
    queryKey: ["balances", uid, trip.id],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("trip_currency_balances", {
        p_trip_id: trip.id,
      });
      if (error && mayUseOfflineCache(error)) {
        const local = await readCachedTripData<BalanceRow[]>(
          uid,
          trip.id,
          "balances",
        );
        if (local) return local;
      }
      if (error) throw error;
      const rows = (data ?? []) as BalanceRow[];
      await cacheTripData(uid, trip.id, "balances", rows);
      return rows;
    },
  });
  const items = itineraryQuery.data ?? [];
  const expenses = (expensesQuery.data ?? [])
    .filter((expense) => !expense.deleted_at)
    .sort((a, b) => (b.expense_date ?? "").localeCompare(a.expense_date ?? ""));
  const receiptCleanupsQuery = useQuery({
    queryKey: ["deleted-expense-receipts", uid, trip.id],
    enabled: organizer,
    queryFn: () => listExpenseReceiptCleanups(trip.id),
  });
  const settlementCurrency = (settlement: Settlement) =>
    settlement.currency ?? trip.base_currency;
  const currencies = new Set([
    trip.base_currency,
    ...expenses.map((expense) => expense.currency),
    ...(serverBalancesQuery.data ?? []).map(
      (row) => row.currency ?? trip.base_currency,
    ),
    ...(settlementsQuery.data ?? []).map(settlementCurrency),
  ]);
  const currencyBalances = [...currencies].map((currency) => {
    const serverRows = serverBalancesQuery.data?.filter(
      (row) => (row.currency ?? trip.base_currency) === currency,
    );
    return {
      currency,
      balances: serverRows?.length
        ? new Map(
            serverRows.map((row) => [
              row.trip_member_id,
              BigInt(row.net_minor),
            ]),
          )
        : calculateBalances(
            tripMembers,
            expenses
              .filter((expense) => expense.currency === currency)
              .map(netExpense),
            (settlementsQuery.data ?? []).filter(
              (settlement) => settlementCurrency(settlement) === currency,
            ),
          ),
    };
  });
  const balancesAvailable =
    serverBalancesQuery.data != null ||
    (expensesQuery.data != null && settlementsQuery.data != null);
  const pendingSettlements =
    settlementsQuery.data?.filter(
      (settlement) => settlement.status === "pending",
    ) ?? [];
  const settlements = currencyBalances.flatMap(({ currency, balances }) =>
    suggestSettlements(balances)
      .filter(
        (suggestion) =>
          !pendingSettlements.some(
            (pending) =>
              pending.from_member_id === suggestion.from &&
              pending.to_member_id === suggestion.to &&
              settlementCurrency(pending) === currency,
          ),
      )
      .map((suggestion) => ({ ...suggestion, currency })),
  );
  function balanceLabel(memberId: string, personal = false) {
    const labels = currencyBalances.flatMap(({ currency, balances }) => {
      const value = balances.get(memberId) ?? 0n;
      if (value === 0n) return [];
      const amount = formatMinor(value < 0n ? -value : value, currency, locale);
      return [
        value < 0n
          ? tr(
              personal ? `You owe ${amount}` : `Owes ${amount}`,
              `ต้องจ่าย ${amount}`,
            )
          : tr(
              personal ? `You are owed ${amount}` : `Is owed ${amount}`,
              `จะได้รับคืน ${amount}`,
            ),
      ];
    });
    return labels.length ? labels.join(" · ") : tr("Settled up", "ชำระครบแล้ว");
  }
  function settlementLabel(
    from: string,
    to: string,
    amount: string | bigint,
    currency: string,
  ) {
    return (
      <>
        {tripMembers.find((member) => member.id === from)?.display_name}{" "}
        {tr("pays", "จ่ายให้")}{" "}
        {tripMembers.find((member) => member.id === to)?.display_name}
        {" · "}
        <strong>{formatMinor(amount, currency, locale)}</strong>
      </>
    );
  }
  const refreshOutbox = async () => {
    const rows = await pendingOperations(uid, trip.id);
    setOutbox(rows);
    setPending(queuedOperationCount(rows));
  };
  useEffect(() => {
    void refreshOutbox();
    const refresh = () => void refreshOutbox();
    window.addEventListener("travelmate-outbox-updated", refresh);
    return () =>
      window.removeEventListener("travelmate-outbox-updated", refresh);
  }, [uid, trip.id]);
  useEffect(() => {
    let disposed = false;
    let syncing = false;
    const sync = async () => {
      if (!navigator.onLine || disposed || syncing) return;
      syncing = true;
      try {
        const ops = await pendingOperations(uid, trip.id);
        for (const op of ops) {
          if (disposed) break;
          if (op.state === "blocked") continue;
          try {
            if (!(await claimOperation(op.id, uid, trip.id))) continue;
            const { data: sessionData } = await supabase.auth.getSession();
            if (disposed || sessionData.session?.user.id !== uid) break;
            const { kind, payload } = op;
            let expenseId = op.expenseId;
            if (kind === "check_in" || !expenseId) {
              const result =
                kind === "check_in"
                  ? await supabase.rpc("check_in", { ...payload })
                  : await supabase.rpc("create_expense", { ...payload });
              if (result.error) throw result.error;
              if (kind === "expense" && op.receipt) {
                const created = Array.isArray(result.data)
                  ? result.data[0]
                  : result.data;
                if (!created?.id)
                  throw new Error(
                    "Expense confirmation was incomplete. Retry safely.",
                  );
                expenseId = created.id;
                if (!(await localDb.outbox.update(op.id, { expenseId }))) break;
                window.dispatchEvent(new Event("travelmate-data-updated"));
              }
            }
            if (op.receipt && expenseId) {
              if (disposed) break;
              const currentSession = await supabase.auth.getSession();
              if (currentSession.data.session?.user.id !== uid) break;
              await uploadExpenseReceipt({
                expenseId,
                tripId: trip.id,
                uid,
                receiptId: op.receipt.id,
                photo: op.receipt.blob,
              });
              await queryClient.invalidateQueries({
                queryKey: ["expense-receipt", trip.id, expenseId, uid],
              });
            }
            await localDb.outbox.delete(op.id);
            if (!disposed)
              setNotice(tr("Sent and confirmed.", "ยืนยันรายการที่ส่งแล้ว"));
            window.dispatchEvent(new Event("travelmate-data-updated"));
          } catch (e) {
            const confirmedExpense = (await localDb.outbox.get(op.id))
              ?.expenseId;
            const code =
              typeof e === "object" && e !== null && "code" in e
                ? String((e as { code: unknown }).code)
                : "";
            if (code === "42501" || code === "PGRST301") {
              await localDb.outbox.update(op.id, {
                state: "blocked",
                error: errText(e),
              });
              if (!disposed)
                setNotice(
                  confirmedExpense && op.receipt
                    ? tr(
                        "Expense saved. Receipt access was denied; ask your organizer to check permissions, then retry the receipt below.",
                        "บันทึกค่าใช้จ่ายแล้ว แต่ไม่มีสิทธิ์ส่งใบเสร็จ ให้ผู้จัดตรวจสอบสิทธิ์แล้วลองส่งรูปอีกครั้งด้านล่าง",
                      )
                    : tr(
                        "This item needs organizer help and remains saved on this device.",
                        "รายการนี้ยังอยู่ในอุปกรณ์ กรุณาติดต่อผู้จัดทริปเพื่อขอความช่วยเหลือ",
                      ),
                );
              continue;
            }
            await localDb.outbox.update(op.id, {
              state: "failed",
              error: errText(e),
            });
            if (!disposed)
              setNotice(
                confirmedExpense && op.receipt
                  ? tr(
                      "Expense saved; receipt pending. Retry the photo upload below.",
                      "บันทึกค่าใช้จ่ายแล้ว แต่รูปใบเสร็จยังรอส่ง กดลองส่งรูปอีกครั้งด้านล่าง",
                    )
                  : tr(
                      "Could not send yet. Your item is saved and will retry when connected.",
                      "ยังส่งรายการไม่ได้ ระบบบันทึกไว้แล้วและจะลองส่งอีกครั้งเมื่อออนไลน์",
                    ),
              );
            break;
          }
        }
        if (!disposed) await refreshOutbox();
      } finally {
        syncing = false;
      }
    };
    window.addEventListener("online", sync);
    window.addEventListener("focus", sync);
    window.addEventListener("travelmate-sync", sync);
    void sync();
    return () => {
      disposed = true;
      window.removeEventListener("online", sync);
      window.removeEventListener("focus", sync);
      window.removeEventListener("travelmate-sync", sync);
    };
  }, [uid, trip.id]);
  useEffect(() => {
    const refresh = () => {
      void itineraryQuery.refetch();
      void expensesQuery.refetch();
      void settlementsQuery.refetch();
      void serverBalancesQuery.refetch();
      if (organizer) void receiptCleanupsQuery.refetch();
    };
    window.addEventListener("travelmate-data-updated", refresh);
    return () => window.removeEventListener("travelmate-data-updated", refresh);
  }, [
    itineraryQuery.refetch,
    expensesQuery.refetch,
    settlementsQuery.refetch,
    serverBalancesQuery.refetch,
  ]);

  async function saveItem(e: Event) {
    e.preventDefault();
    setNotice("");
    const f = new FormData(e.currentTarget as HTMLFormElement);
    const date = String(f.get("date") || "");
    const time = String(f.get("time") || "");
    let starts: string | null = null;
    try {
      if (time && !date)
        throw new RangeError(
          tr("Choose a day for this time.", "กรุณาเลือกวันที่ก่อนระบุเวลา"),
        );
      starts =
        date && time
          ? tripWallTimeToIso(`${date}T${time}`, destinationTimezone)
          : null;
    } catch (error) {
      setNotice(
        error instanceof Error
          ? error.message
          : tr(
              "Check the activity date and time.",
              "กรุณาตรวจสอบวันที่และเวลากิจกรรม",
            ),
      );
      return;
    }
    const { error } = await supabase.rpc("upsert_tagged_itinerary_item", {
      p_trip_id: trip.id,
      p_activity_tag: f.get("activityTag") || null,
      p_title: f.get("title"),
      p_starts_at: starts,
      p_address: f.get("address") || null,
      p_meeting_info: f.get("meeting") || null,
      p_notes: f.get("notes") || null,
      p_transport_mode: f.get("transport") || null,
      p_position: editing?.position ?? items.length,
      p_item_id: editing?.id ?? null,
      p_expected_version: editing?.version ?? null,
      p_plan_date: date || null,
    });
    if (error) {
      setNotice(
        error.code === "40001"
          ? tr(
              "This stop changed elsewhere. Refresh and review the latest version.",
              "จุดหมายนี้ถูกแก้ไขจากอุปกรณ์อื่น กรุณารีเฟรชและตรวจสอบข้อมูลล่าสุด",
            )
          : tr(
              `Could not save stop: ${error.message}`,
              `บันทึกจุดหมายไม่สำเร็จ: ${error.message}`,
            ),
      );
      return;
    }
    setEditing(null);
    setStopEditorOpen(false);
    setNotice(tr("Stop saved.", "บันทึกจุดหมายแล้ว"));
    await itineraryQuery.refetch();
  }
  async function deleteItem(item: Item) {
    const { error } = await supabase.rpc("delete_itinerary_item", {
      p_trip_id: trip.id,
      p_item_id: item.id,
      p_expected_version: item.version,
    });
    if (error) {
      setNotice(
        error.code === "40001"
          ? tr(
              "This stop changed elsewhere. Refresh before deleting.",
              "จุดหมายนี้ถูกแก้ไขจากอุปกรณ์อื่น กรุณารีเฟรชก่อนลบ",
            )
          : tr(
              `Could not delete stop: ${error.message}`,
              `ลบจุดหมายไม่สำเร็จ: ${error.message}`,
            ),
      );
      return;
    }
    setNotice(tr("Stop deleted.", "ลบจุดหมายแล้ว"));
    await itineraryQuery.refetch();
  }
  async function recordSettlement(
    from: string,
    to: string,
    amountMinor: bigint,
    currency: string,
  ) {
    if (settlementInFlight.current) return;
    settlementInFlight.current = true;
    setSettlementBusy(true);
    const attemptKey = `${from}:${to}:${currency}:${amountMinor}`;
    const operationId = settlementAttempts.current.get(attemptKey) ?? id();
    settlementAttempts.current.set(attemptKey, operationId);
    try {
      const { data, error } = await supabase.rpc("record_settlement", {
        p_trip_id: trip.id,
        p_from_member_id: from,
        p_to_member_id: to,
        p_amount_minor: amountMinor.toString(),
        ...(currency !== trip.base_currency ? { p_currency: currency } : {}),
        p_operation_id: operationId,
      });
      if (error) {
        setNotice(
          tr(
            `Could not record payment: ${error.message}`,
            `บันทึกการชำระไม่สำเร็จ: ${error.message}`,
          ),
        );
        return;
      }
      const recorded = data as Settlement;
      if (recorded?.id) {
        queryClient.setQueryData<Settlement[]>(
          settlementKey,
          (previous = []) => [
            ...previous.filter((settlement) => settlement.id !== recorded.id),
            { ...recorded, amount_minor: amountMinor.toString() },
          ],
        );
      }
      setNotice(
        tr(
          "Payment recorded. Awaiting confirmation.",
          "บันทึกการโอนแล้ว รอผู้รับยืนยัน",
        ),
      );
      await settlementsQuery.refetch();
      settlementAttempts.current.delete(attemptKey);
      window.dispatchEvent(new Event("travelmate-data-updated"));
    } finally {
      settlementInFlight.current = false;
      setSettlementBusy(false);
    }
  }
  async function confirmSettlement(settlementId: string) {
    const { error } = await supabase.rpc("confirm_settlement", {
      p_trip_id: trip.id,
      p_settlement_id: settlementId,
    });
    setNotice(
      error
        ? tr(
            `Could not confirm payment: ${error.message}`,
            `ยืนยันการชำระไม่สำเร็จ: ${error.message}`,
          )
        : tr("Payment confirmed.", "ยืนยันการชำระแล้ว"),
    );
    if (!error) window.dispatchEvent(new Event("travelmate-data-updated"));
  }
  async function saveExpense(e: Event) {
    e.preventDefault();
    setNotice("");
    if (compressingExpensePhoto || savingExpense) return;
    setSavingExpense(true);
    const form = e.currentTarget as HTMLFormElement;
    const f = new FormData(form);
    try {
      const amounts = readExpenseAmounts(f);
      const shares = expenseShares(
        f,
        amounts.p_amount_minor,
        amounts.p_currency,
      );
      const payer = String(f.get("payer"));
      const op = id();
      const payload = {
        p_trip_id: trip.id,
        p_payer_member_id: payer,
        ...amounts,
        p_discounts: resolveDiscounts(
          JSON.parse(String(f.get("discounts") ?? "[]")),
          amounts.p_amount_minor,
          amounts.p_currency,
          thai,
        ),
        p_description: String(f.get("description")),
        p_expense_date: f.get("expenseDate") || null,
        p_expense_time: f.get("expenseTime") || null,
        p_shares: shares.map((s) => ({
          member_id: s.memberId,
          owed_minor: String(s.owedMinor),
        })),
        p_operation_id: op,
      };
      await expenseDraft.flush();
      await localDb.transaction(
        "rw",
        localDb.outbox,
        localDb.cached,
        async () => {
          await queueOperation({
            id: op,
            ownerId: uid,
            tripId: trip.id,
            kind: "expense",
            payload,
            ...(expensePhoto
              ? {
                  receipt: {
                    id: id(),
                    blob: expensePhoto.blob,
                    width: expensePhoto.width,
                    height: expensePhoto.height,
                  },
                }
              : {}),
          });
          await localDb.cached.delete([uid, trip.id, "expense_draft"]);
        },
      );
      await expenseDraft.clear();
      await refreshOutbox();
      setNotice(
        tr(
          "Saved locally. Waiting for server confirmation.",
          "บันทึกแล้ว กำลังรอการยืนยันจากเซิร์ฟเวอร์",
        ),
      );
      const dateInput = form.elements.namedItem(
        "expenseDate",
      ) as HTMLInputElement;
      const timeInput = form.elements.namedItem(
        "expenseTime",
      ) as HTMLInputElement;
      const todayDate = tripDateAt(new Date(), destinationTimezone);
      dateInput.defaultValue = todayDate;
      form.reset();

      dateInput.value = todayDate;
      timeInput.disabled = false;
      setPanel(null);
      if (navigator.onLine) window.dispatchEvent(new Event("travelmate-sync"));
    } catch (e) {
      setNotice(errText(e));
    } finally {
      setSavingExpense(false);
    }
  }
  async function deleteExpense(expense: Expense) {
    if (!organizer || expenseActionBusy || trip.status !== "active") return;
    if (!navigator.onLine) {
      setNotice(
        tr(
          "Connect to delete an expense.",
          "เชื่อมต่ออินเทอร์เน็ตเพื่อลบค่าใช้จ่าย",
        ),
      );
      return;
    }
    if (
      !window.confirm(
        tr(
          "Delete this expense? It will be removed from balances. Recorded payments stay unchanged.",
          "ลบค่าใช้จ่ายนี้หรือไม่? จะนำออกจากการคำนวณยอดคงเหลือ แต่การชำระเงินจริงที่บันทึกไว้จะยังอยู่",
        ),
      )
    )
      return;
    setExpenseActionBusy(true);
    let deleted = false;
    try {
      const result = await supabase.rpc("delete_expense", {
        p_trip_id: trip.id,
        p_expense_id: expense.id,
        p_expected_version: expense.version ?? 1,
      });
      if (result.error) throw result.error;
      deleted = true;
      window.dispatchEvent(new Event("travelmate-data-updated"));
      await removeExpenseReceiptFiles(trip.id, expense.id);
      await receiptCleanupsQuery.refetch();
      setNotice(tr("Expense deleted.", "ลบค่าใช้จ่ายแล้ว"));
    } catch (error) {
      setNotice(
        deleted
          ? tr(
              "Expense deleted. Receipt cleanup pending. Use Retry receipt cleanup below.",
              "ลบค่าใช้จ่ายแล้ว แต่รูปใบเสร็จยังรอลบ กดลองลบรูปอีกครั้งด้านล่าง",
            )
          : (error as { code?: string } | null)?.code === "40001"
            ? tr(
                "This expense changed. Refresh before deleting.",
                "ค่าใช้จ่ายนี้ถูกแก้ไขแล้ว โปรดรีเฟรชก่อนลบ",
              )
            : errText(error),
      );
      if (deleted) await receiptCleanupsQuery.refetch();
    } finally {
      setExpenseActionBusy(false);
    }
  }
  async function retryExpenseReceiptCleanup(expenseId: string) {
    if (!organizer || expenseActionBusy) return;
    setExpenseActionBusy(true);
    try {
      await removeExpenseReceiptFiles(trip.id, expenseId);
      await receiptCleanupsQuery.refetch();
      setNotice(tr("Receipt cleanup completed.", "ลบรูปใบเสร็จเรียบร้อยแล้ว"));
    } catch {
      setNotice(
        tr(
          "Receipt cleanup pending. Check your connection and retry.",
          "รูปใบเสร็จยังรอลบ โปรดตรวจสอบอินเทอร์เน็ตแล้วลองอีกครั้ง",
        ),
      );
    } finally {
      setExpenseActionBusy(false);
    }
  }
  function closeExpenseCorrection(expenseId: string) {
    setExpenseToCorrect(null);
    document
      .getElementById(`expense-${expenseId}`)
      ?.querySelector<HTMLButtonElement>("[aria-haspopup='menu']")
      ?.focus();
  }
  async function correctExpense(e: Event, expense: Expense) {
    e.preventDefault();
    const f = new FormData(e.currentTarget as HTMLFormElement);
    try {
      const amounts = readExpenseAmounts(f);
      const { error } = await supabase.rpc("correct_expense", {
        p_trip_id: trip.id,
        p_expense_id: expense.id,
        p_expected_version: expense.version ?? 1,
        p_payer_member_id: String(f.get("payer")),
        ...amounts,
        p_discounts: resolveDiscounts(
          JSON.parse(String(f.get("discounts") ?? "[]")),
          amounts.p_amount_minor,
          amounts.p_currency,
          thai,
        ),
        p_description: String(f.get("description")),
        p_shares: expenseShares(
          f,
          amounts.p_amount_minor,
          amounts.p_currency,
        ).map((share) => ({
          member_id: share.memberId,
          owed_minor: String(share.owedMinor),
        })),
        p_operation_id: id(),
        p_expense_date: f.get("expenseDate") || null,
        p_expense_time: f.get("expenseTime") || null,
      });
      if (error) throw error;
      closeExpenseCorrection(expense.id);
      setNotice(tr("Expense corrected.", "แก้ไขค่าใช้จ่ายแล้ว"));
      await Promise.all([
        expensesQuery.refetch(),
        expenseRevisionsQuery.refetch(),
        serverBalancesQuery.refetch(),
      ]);
    } catch (error) {
      const code =
        typeof error === "object" && error !== null && "code" in error
          ? String((error as { code: unknown }).code)
          : "";
      setNotice(
        code === "40001"
          ? tr(
              "This expense changed elsewhere. Refresh and review the latest version.",
              "ค่าใช้จ่ายนี้ถูกแก้ไขจากอุปกรณ์อื่น กรุณารีเฟรชและตรวจสอบข้อมูลล่าสุด",
            )
          : errText(error),
      );
    }
  }
  const now = new Date();
  const chosenStopKey = `travelmate-current-stop:${uid}:${trip.id}`;
  const [chosenStopId, setChosenStopId] = useState(
    () => localStorage.getItem(chosenStopKey) ?? "",
  );
  useEffect(
    () => setChosenStopId(localStorage.getItem(chosenStopKey) ?? ""),
    [chosenStopKey],
  );
  const today = todayStops(
    items,
    trip,
    now,
    destinationTimezone,
    chosenStopId || undefined,
    deviceTimezone,
  );
  const todayItems = stopsForTripDay(items, selectedDay, destinationTimezone);
  const nextPlannedDay = todayItems.length
    ? undefined
    : items
        .map((item) =>
          item.starts_at
            ? tripDateAt(new Date(item.starts_at), destinationTimezone)
            : item.plan_date,
        )
        .filter((day): day is string =>
          Boolean(day && day > selectedDay && day <= trip.end_date),
        )
        .sort()[0];
  const upcoming = today.next;
  const current = today.current;
  const ledgerControls =
    groupControls ??
    (tab === "expenses" && expenseGroups && (
      <>
        {expenseGroups.length ? (
          <select
            aria-label={tr("Expense group", "กลุ่มค่าใช้จ่าย")}
            value={selectedGroup?.id ?? ""}
            onChange={(event) => setSelectedGroupId(event.currentTarget.value)}
          >
            <option value="">{tr("Whole trip", "ทั้งทริป")}</option>
            {expenseGroups.map((group) => (
              <option key={group.id} value={group.id}>
                🔒 {group.title}
              </option>
            ))}
          </select>
        ) : (
          <strong class="ledger-scope">{tr("Whole trip", "ทั้งทริป")}</strong>
        )}
        {trip.status === "active" &&
          me &&
          approved.some((member) => member.user_id && member.id !== me.id) && (
            <>
              <Button
                type="button"
                size="small"
                appearance="secondary"
                prefix={<ActionIcon kind="add" />}
                aria-label={tr("Create expense group", "สร้างกลุ่มค่าใช้จ่าย")}
                onClick={() => {
                  setNotice("");
                  setPanel("group");
                }}
              >
                {tr("Group", "กลุ่ม")}
              </Button>
              {panel === "group" && (
                <ExpenseDialog
                  title={tr("Create expense group", "สร้างกลุ่มค่าใช้จ่าย")}
                  closeLabel={closeLabel}
                  onDismiss={dismissPanel}
                  busy={creatingGroup}
                  notice={notice}
                >
                  <form
                    class="editor-panel expense-editor"
                    onSubmit={(event) => void createExpenseGroup(event)}
                  >
                    <label>
                      {tr("Group name", "ชื่อกลุ่ม")}
                      <input name="groupName" required maxLength={120} />
                    </label>
                    <fieldset>
                      <legend>{tr("Group members", "สมาชิกกลุ่ม")}</legend>
                      <p class="expense-meta">
                        {tr(
                          "Only group members can see its expenses. You’re included automatically.",
                          "เฉพาะสมาชิกกลุ่มที่เห็นค่าใช้จ่าย คุณจะอยู่ในกลุ่มโดยอัตโนมัติ",
                        )}
                      </p>
                      {approved
                        .filter(
                          (member) => member.user_id && member.id !== me.id,
                        )
                        .map((member) => (
                          <label class="check-option" key={member.id}>
                            <input
                              name="groupMember"
                              type="checkbox"
                              value={member.id}
                            />
                            {member.display_name}
                          </label>
                        ))}
                    </fieldset>
                    <Button size="small" disabled={creatingGroup || offline}>
                      {tr("Create group", "สร้างกลุ่ม")}
                    </Button>
                  </form>
                </ExpenseDialog>
              )}
            </>
          )}
      </>
    ));
  const heroStop = chosenStopId ? (current ?? upcoming) : upcoming;
  return (
    <section
      class={
        expenseGroup
          ? "activity expense-group-activity"
          : senior
            ? "activity senior"
            : tab === "plan"
              ? "activity activity-plan"
              : "activity"
      }
    >
      {!expenseGroup && (
        <div class="trip-controls">
          <Button
            type="button"
            size="small"
            appearance={senior ? "primary" : "secondary"}
            prefix={<ActionIcon kind="senior" />}
            aria-pressed={senior}
            onClick={() => setSenior(!senior)}
          >
            {senior
              ? tr("Exit senior view", "ปิดโหมดผู้สูงวัย")
              : tr("Senior view", "โหมดผู้สูงวัย")}
          </Button>
          {refreshStatus}
        </div>
      )}
      {offline && (
        <p role="status">
          {tr(
            "Offline — showing saved trip data. Updates will send when connected.",
            "ขณะนี้ออฟไลน์ ระบบจะแสดงข้อมูลที่บันทึกไว้และส่งรายการเมื่อออนไลน์อีกครั้ง",
          )}
        </p>
      )}
      {notice && (tab !== "expenses" || (!panel && !expenseToCorrect)) && (
        <p role="status" class="notice">
          {notice}
        </p>
      )}
      {usingCache && (
        <p role="status" class="pending">
          {tr(
            "Showing saved trip details from this device.",
            "กำลังแสดงข้อมูลทริปที่บันทึกไว้ในอุปกรณ์นี้",
          )}
        </p>
      )}
      {pending > 0 && (
        <p role="status" class="pending">
          {tr(
            `${pending} item(s) waiting to send`,
            `มี ${pending} รายการรอส่ง`,
          )}
        </p>
      )}
      {outbox.length > 0 && (
        <details class="offline-queue">
          <summary>
            {tr("Saved on this device", "บันทึกไว้ในอุปกรณ์นี้")} (
            {outbox.length})
          </summary>
          {outbox.map((op) => (
            <article class="offline-operation" key={op.id}>
              <strong>
                {op.kind === "check_in"
                  ? tr("Previous check-in", "การเช็กอินก่อนหน้า")
                  : op.expenseId && op.receipt
                    ? tr(
                        "Expense saved; receipt pending",
                        "บันทึกค่าใช้จ่ายแล้ว เหลือส่งรูปใบเสร็จ",
                      )
                    : tr("Expense", "ค่าใช้จ่าย")}
              </strong>
              <span>
                {tr(
                  op.state === "pending"
                    ? "Waiting to send"
                    : op.state === "sending"
                      ? "Sending"
                      : op.state === "failed"
                        ? "Failed"
                        : "Needs organizer help",
                  op.state === "pending"
                    ? "รอส่ง"
                    : op.state === "sending"
                      ? "กำลังส่ง"
                      : op.state === "failed"
                        ? "ส่งไม่สำเร็จ"
                        : "กรุณาติดต่อผู้จัดทริป",
                )}
              </span>
              {op.error && <p role="alert">{op.error}</p>}
              {(op.state === "failed" || op.state === "blocked") && (
                <Button
                  type="button"
                  onClick={async () => {
                    await retryOperation(op.id, uid, trip.id);
                    await refreshOutbox();
                    window.dispatchEvent(new Event("travelmate-sync"));
                  }}
                >
                  {op.expenseId && op.receipt
                    ? tr("Retry receipt upload", "ลองส่งรูปใบเสร็จอีกครั้ง")
                    : tr("Retry", "ลองอีกครั้ง")}
                </Button>
              )}
              {op.state !== "sending" && (
                <Button
                  type="button"
                  onClick={async () => {
                    await discardOperation(op.id, uid, trip.id, () =>
                      window.confirm(
                        tr(
                          "This item may already have reached the server. Check the trip before discarding. Discard this saved copy?",
                          "รายการนี้อาจถึงเซิร์ฟเวอร์แล้ว โปรดตรวจสอบทริปก่อนลบ ต้องการลบสำเนาที่บันทึกไว้นี้หรือไม่",
                        ),
                      ),
                    );
                    await refreshOutbox();
                  }}
                >
                  {tr("Discard", "ลบรายการ")}
                </Button>
              )}
            </article>
          ))}
        </details>
      )}
      {!senior && !expenseGroup && (
        <nav
          ref={tabs}
          class="activity-tabs"
          aria-label={tr("Trip sections", "เมนูทริป")}
        >
          {!senior && (
            <Button
              type="button"
              aria-current={tab === "today" ? "page" : undefined}
              onClick={() => setTab("today")}
              prefix={
                <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24">
                  <rect x="3" y="3" width="7" height="7" rx="1" />
                  <rect x="14" y="3" width="7" height="7" rx="1" />
                  <rect x="3" y="14" width="7" height="7" rx="1" />
                  <rect x="14" y="14" width="7" height="7" rx="1" />
                </svg>
              }
            >
              {tr("Overview", "ภาพรวม")}
            </Button>
          )}
          {!senior && (
            <Button
              type="button"
              aria-current={tab === "plan" ? "page" : undefined}
              onClick={() => {
                setStayToEdit(null);
                setTab("plan");
              }}
              prefix={
                <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24">
                  <circle cx="6" cy="18" r="3" />
                  <path d="M9 18h7a4 4 0 0 0 0-8H8a3 3 0 0 1 0-6h7" />
                  <path d="m13 2 2 2-2 2" />
                </svg>
              }
            >
              {tr("Itinerary", "แผนการเดินทาง")}
            </Button>
          )}
          <Button
            type="button"
            aria-current={tab === "expenses" ? "page" : undefined}
            onClick={() => setTab("expenses")}
            prefix={
              <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24">
                <rect x="3" y="5" width="18" height="14" rx="2" />
                <path d="M21 10h-5a2 2 0 0 0 0 4h5" />
              </svg>
            }
          >
            {tr("Expenses", "ค่าใช้จ่าย")}
          </Button>
          <Button
            type="button"
            aria-current={tab === "preparation" ? "page" : undefined}
            onClick={() => setTab("preparation")}
            prefix={
              <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24">
                <path d="m3 7 2 2 4-4m-6 12 2 2 4-4M12 7h9m-9 10h9" />
              </svg>
            }
          >
            {tr("Preparation", "เตรียมตัว")}
          </Button>
          <Button
            type="button"
            aria-current={tab === "trip" ? "page" : undefined}
            onClick={() => setTab("trip")}
            prefix={
              <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24">
                <rect x="3" y="7" width="18" height="13" rx="2" />
                <path d="M9 7V4h6v3M8 7v13m8-13v13" />
              </svg>
            }
          >
            {tr("Trip", "ทริป")}
          </Button>
        </nav>
      )}
      {(tab === "today" || tab === "trip") && (
        <EmergencyCard
          tripId={trip.id}
          organizer={organizer && !senior}
          thai={thai}
          ownerId={uid}
        />
      )}
      {tab === "trip" && !senior && tripSettings}
      {tab === "preparation" && !senior ? (
        <Preparation
          key={JSON.stringify([uid, trip.id])}
          tripId={trip.id}
          uid={uid}
          organizer={organizer}
          thai={thai}
        />
      ) : tab === "plan" ? (
        <Plan
          trip={trip}
          uid={uid}
          thai={thai}
          organizer={canEditPlan}
          initialStay={stayToEdit}
        />
      ) : tab === "today" ? (
        <>
          <div class="day-browser">
            <IconButton
              appearance="tertiary"
              aria-label={tr("Previous day", "วันก่อนหน้า")}
              disabled={selectedDay <= trip.start_date}
              onClick={() => setSelectedDay(addCalendarDays(selectedDay, -1))}
            >
              <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24">
                <path d="m15 18-6-6 6-6" />
              </svg>
            </IconButton>
            <h2 class="overview-day-heading">
              <time dateTime={selectedDay}>{dayLabel}</time>
            </h2>
            <span class="day-calendar">
              <ActionIcon kind="calendar" />
              <input
                type="date"
                aria-label={tr("Itinerary date", "วันที่ในแผน")}
                min={trip.start_date}
                max={trip.end_date}
                value={selectedDay}
                onClick={(event) => {
                  if (openNativeDatePicker(event.currentTarget))
                    event.preventDefault();
                }}
                onKeyDown={(event) => {
                  if (
                    (event.key === "Enter" || event.key === " ") &&
                    openNativeDatePicker(event.currentTarget)
                  ) {
                    event.preventDefault();
                  }
                }}
                onChange={(event) =>
                  setSelectedDay(
                    clampTripDate(
                      (event.currentTarget as HTMLInputElement).value,
                      trip,
                    ),
                  )
                }
              />
            </span>
            <IconButton
              appearance="tertiary"
              aria-label={tr("Next day", "วันถัดไป")}
              disabled={selectedDay >= trip.end_date}
              onClick={() => setSelectedDay(addCalendarDays(selectedDay, 1))}
            >
              <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24">
                <path d="m9 18 6-6-6-6" />
              </svg>
            </IconButton>
          </div>
          {!isActualToday ? null : (
            <div class="next-stop">
              {today.state === "trip-finished" ? (
                <strong>{tr("Trip finished", "ทริปสิ้นสุดแล้ว")}</strong>
              ) : today.state === "before-trip" ? (
                <>
                  <strong>{tr("Trip starts", "ทริปเริ่มวันที่")}</strong>
                  <p>
                    {formatDateLabel(trip.start_date, thai ? "th-TH" : "en")}
                  </p>
                </>
              ) : today.state === "day-finished" ? (
                <strong>
                  {tr("Today is finished", "จบกิจกรรมของวันนี้แล้ว")}
                </strong>
              ) : null}
              {current && !chosenStopId && !senior && (
                <>
                  <strong>{tr("Current stop", "จุดหมายปัจจุบัน")}</strong>
                  <h3>{current.title}</h3>
                </>
              )}
              {organizer && !senior && todayItems.length > 0 && (
                <label>
                  {tr(
                    "Current stop on this device",
                    "จุดหมายปัจจุบัน (เฉพาะเครื่องนี้)",
                  )}
                  <select
                    value={chosenStopId}
                    onChange={(e) => {
                      const chosen = (e.currentTarget as HTMLSelectElement)
                        .value;
                      setChosenStopId(chosen);
                      if (chosen) localStorage.setItem(chosenStopKey, chosen);
                      else localStorage.removeItem(chosenStopKey);
                    }}
                  >
                    <option value="">{tr("Automatic", "อัตโนมัติ")}</option>
                    {todayItems.map((item) => (
                      <option value={item.id}>{item.title}</option>
                    ))}
                  </select>
                </label>
              )}
              {upcoming && !(chosenStopId && current) && (
                <strong>{tr("Next stop", "จุดหมายถัดไป")}</strong>
              )}
              {heroStop ? (
                <>
                  {chosenStopId && current && (
                    <strong>
                      {tr(
                        "Current stop on this device",
                        "จุดหมายปัจจุบัน (เฉพาะเครื่องนี้)",
                      )}
                    </strong>
                  )}
                  <h3 class="overview-activity-title">
                    <span>{heroStop.title}</span>{" "}
                    <ActivityTagBadge tag={heroStop.activity_tag} thai={thai} />
                  </h3>
                  <p>
                    {heroStop.starts_at
                      ? new Date(heroStop.starts_at).toLocaleString(
                          thai ? "th-TH" : "en",
                          {
                            timeStyle: "short",
                            timeZone: destinationTimezone,
                          },
                        )
                      : tr("Time to be confirmed", "รอยืนยันเวลา")}{" "}
                  </p>
                  {heroStop.address && <p>{heroStop.address}</p>}
                  {heroStop.meeting_info && <p>{heroStop.meeting_info}</p>}
                  <a
                    class="map-link"
                    href={
                      heroStop.latitude != null && heroStop.longitude != null
                        ? `https://www.google.com/maps/dir/?api=1&destination=${heroStop.latitude},${heroStop.longitude}`
                        : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(heroStop.address || heroStop.title)}`
                    }
                    target="_blank"
                    rel="noreferrer"
                  >
                    {tr("Open directions", "ดูเส้นทาง")}
                  </a>
                </>
              ) : today.state === "active" ? (
                <p>{tr("No stops added yet.", "ยังไม่มีจุดหมาย")}</p>
              ) : null}
            </div>
          )}
          <section
            class="tonight-card"
            aria-label={tr(
              "Selected day destination and accommodation",
              "เมืองและที่พักประจำวัน",
            )}
          >
            <p>
              {selectedNight?.city ??
                tr("City not set yet", "ยังไม่ได้กำหนดเมือง")}
            </p>
            {selectedStay ? (
              <>
                <div class="overview-stay-heading">
                  <strong>{selectedStay.name}</strong>
                  {canEditPlan && !senior && (
                    <OverflowMenu
                      label={tr(
                        `Options for ${selectedStay.name}`,
                        `ตัวเลือกสำหรับ ${selectedStay.name}`,
                      )}
                      items={[
                        {
                          label: tr("Edit accommodation", "แก้ไขที่พัก"),
                          onSelect: () => {
                            setStayToEdit(selectedStay);
                            setTab("plan");
                          },
                        },
                      ]}
                    />
                  )}
                </div>
                <a
                  class="map-link"
                  href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(selectedStay.address || selectedStay.name)}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  {tr("Accommodation directions", "ดูเส้นทางไปที่พัก")}
                </a>
                {(selectedStay.address || selectedStay.phone) && (
                  <details class="stay-details">
                    <summary>
                      {tr("Address and contact", "ที่อยู่และข้อมูลติดต่อ")}
                    </summary>
                    {selectedStay.address && <p>{selectedStay.address}</p>}
                    {selectedStay.phone && (
                      <a href={`tel:${selectedStay.phone}`}>
                        {tr("Call accommodation", "โทรติดต่อที่พัก")}:{" "}
                        {selectedStay.phone}
                      </a>
                    )}
                  </details>
                )}
              </>
            ) : (
              <p>{tr("Accommodation not set yet", "ยังไม่ได้กำหนดที่พัก")}</p>
            )}
          </section>
          {itineraryQuery.isPending ? (
            <p role="status">
              {tr("Loading activities…", "กำลังโหลดกิจกรรม…")}
            </p>
          ) : itineraryQuery.isError && items.length === 0 ? (
            <p role="alert">
              {tr(
                "Could not load itinerary. Try again when connected.",
                "โหลดแผนการเดินทางไม่ได้ กรุณาลองใหม่เมื่อออนไลน์",
              )}
            </p>
          ) : todayItems.length === 0 ? (
            <p>
              {tr("Free day", "วันว่าง")}
              {nextPlannedDay && (
                <>
                  {" "}
                  ·{" "}
                  <Button
                    type="button"
                    appearance="tertiary"
                    onClick={() => setSelectedDay(nextPlannedDay)}
                  >
                    {tr("Next planned activity", "กิจกรรมถัดไป")}:{" "}
                    {formatDateLabel(nextPlannedDay, thai ? "th-TH" : "en")}
                  </Button>
                </>
              )}
            </p>
          ) : (
            <>
              <h3>{tr("Itinerary", "แผนการเดินทาง")}</h3>
              {itineraryQuery.isError && (
                <p role="alert">
                  {tr(
                    "Could not load itinerary. Try again when connected.",
                    "โหลดแผนการเดินทางไม่ได้ กรุณาลองใหม่เมื่อออนไลน์",
                  )}
                </p>
              )}
              {todayItems.map((item, index) => (
                <article
                  class={`stop ${isActualToday && today.current?.id === item.id ? "current-activity" : isActualToday && today.next?.id === item.id ? "next-activity" : ""}`}
                  key={item.id}
                >
                  <div class="overview-stop-heading">
                    <span class="stop-number">{index + 1}</span>
                    <div class="overview-activity-title">
                      <strong>{item.title}</strong>{" "}
                      <ActivityTagBadge tag={item.activity_tag} thai={thai} />
                    </div>
                  </div>
                  {item.starts_at && (
                    <p>
                      {new Date(item.starts_at).toLocaleString(
                        thai ? "th-TH" : "en",
                        {
                          timeStyle: "short",
                          timeZone: destinationTimezone,
                        },
                      )}{" "}
                    </p>
                  )}
                  {item.address && <p>{item.address}</p>}
                  {item.notes && <p>{item.notes}</p>}
                  <a
                    class="map-link"
                    href={
                      item.latitude != null && item.longitude != null
                        ? `https://www.google.com/maps/dir/?api=1&destination=${item.latitude},${item.longitude}`
                        : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(item.address || item.title)}`
                    }
                    target="_blank"
                    rel="noreferrer"
                  >
                    {tr("Open directions", "ดูเส้นทาง")}
                  </a>
                  {canEditPlan && !senior && (
                    <>
                      <IconButton
                        appearance="tertiary"
                        class="plan-icon-button"
                        aria-label={tr("Edit stop", "แก้ไขจุดหมาย")}
                        title={tr("Edit stop", "แก้ไขจุดหมาย")}
                        onClick={() => {
                          setEditing(item);
                          setStopEditorOpen(true);
                          requestAnimationFrame(() => {
                            if (stopEditor.current) {
                              stopEditor.current.open = true;
                              revealEditor(
                                stopEditor.current.querySelector("form"),
                              );
                            }
                          });
                        }}
                      >
                        <ActionIcon kind="edit" />
                      </IconButton>
                      <IconButton
                        appearance="tertiary"
                        class="plan-icon-button danger"
                        aria-label={tr("Delete stop", "ลบจุดหมาย")}
                        title={tr("Delete stop", "ลบจุดหมาย")}
                        onClick={() => void deleteItem(item)}
                      >
                        <ActionIcon kind="remove" />
                      </IconButton>
                    </>
                  )}
                </article>
              ))}
            </>
          )}
          {canEditPlan &&
            !senior &&
            !itineraryQuery.isPending &&
            (!itineraryQuery.isError || items.length > 0) && (
              <details
                class="stop-editor"
                ref={stopEditor}
                open={stopEditorOpen}
                onToggle={(event) => {
                  setStopEditorOpen(event.currentTarget.open);
                  revealOpenEditor(event);
                }}
              >
                <summary>
                  {editing
                    ? tr("Edit stop", "แก้ไขจุดหมาย")
                    : tr("Add a stop", "เพิ่มจุดหมาย")}
                </summary>
                <form
                  class="editor-panel"
                  tabIndex={-1}
                  key={editing?.id ?? "new-stop"}
                  onSubmit={saveItem}
                >
                  <h3>
                    {editing
                      ? tr("Edit stop", "แก้ไขจุดหมาย")
                      : tr("Add a stop", "เพิ่มจุดหมาย")}
                  </h3>
                  <label>
                    {tr("Place or activity", "สถานที่หรือกิจกรรม")}
                    <input
                      required
                      name="title"
                      maxLength={160}
                      defaultValue={editing?.title}
                    />
                  </label>
                  <label>
                    {tr("Day", "วันที่")}
                    <input
                      name="date"
                      type="date"
                      min={trip.start_date}
                      max={trip.end_date}
                      defaultValue={
                        editing?.starts_at
                          ? toTripLocal(
                              editing.starts_at,
                              destinationTimezone,
                            ).slice(0, 10)
                          : (editing?.plan_date ?? selectedDay)
                      }
                    />
                  </label>
                  <label>
                    {tr("Activity time (optional)", "เวลากิจกรรม (ไม่บังคับ)")}
                    <input
                      name="time"
                      type="time"
                      defaultValue={
                        editing?.starts_at
                          ? toTripLocal(
                              editing.starts_at,
                              destinationTimezone,
                            ).slice(11)
                          : ""
                      }
                    />
                  </label>

                  <label>
                    {tr("Address", "ที่อยู่")}
                    <input
                      name="address"
                      maxLength={500}
                      defaultValue={editing?.address ?? ""}
                    />
                  </label>
                  <label>
                    {tr("Meeting point", "จุดนัดพบ")}
                    <input
                      name="meeting"
                      maxLength={300}
                      defaultValue={editing?.meeting_info ?? ""}
                    />
                  </label>
                  <label>
                    {tr("Notes", "หมายเหตุ")}
                    <textarea
                      name="notes"
                      maxLength={1000}
                      defaultValue={editing?.notes ?? ""}
                    />
                  </label>
                  <label>
                    {tr("Transport", "การเดินทาง")}
                    <TransportSelect
                      editor="stop"
                      value={editing?.transport_mode ?? ""}
                      thai={thai}
                    />
                  </label>
                  <ActivityTagField
                    key={editing?.id ?? "new"}
                    tag={editing?.activity_tag}
                    thai={thai}
                  />
                  <Button>{tr("Save stop", "บันทึกจุดหมาย")}</Button>
                  {editing && (
                    <Button
                      type="button"
                      onClick={() => {
                        setEditing(null);
                        setStopEditorOpen(false);
                      }}
                    >
                      {tr("Cancel", "ยกเลิก")}
                    </Button>
                  )}
                </form>
              </details>
            )}
        </>
      ) : tab === "expenses" && selectedGroup ? (
        <TripActivity
          key={selectedGroup.id}
          trip={selectedGroup}
          members={members}
          uid={uid}
          thai={thai}
          refreshStatus={null}
          expenseGroup
          groupControls={ledgerControls}
        />
      ) : tab === "expenses" ? (
        <div class="expenses-workspace">
          <div class="ledger-toolbar">
            {ledgerControls}
            <IconButton
              size="small"
              appearance="tertiary"
              aria-label={tr("Expense options", "ตัวเลือกค่าใช้จ่าย")}
              onClick={() => setPanel("options")}
            >
              <ActionIcon kind="ellipsis" />
            </IconButton>
          </div>
          {canRename && panel === "rename" && (
            <ExpenseDialog
              key="rename"
              title={tr("Rename group", "เปลี่ยนชื่อกลุ่ม")}
              closeLabel={tr("Cancel", "ยกเลิก")}
              onDismiss={() => {
                setNotice("");
                setPanel(null);
              }}
              busy={renaming}
              notice={notice}
            >
              <form
                class="editor-panel expense-editor"
                onSubmit={(event) => void renameGroup(event)}
              >
                <label>
                  {tr("Group name", "ชื่อกลุ่ม")}
                  <input
                    name="groupName"
                    required
                    maxLength={120}
                    defaultValue={trip.title}
                  />
                </label>
                <Button size="small" disabled={offline || renaming}>
                  {tr("Save name", "บันทึกชื่อ")}
                </Button>
              </form>
            </ExpenseDialog>
          )}
          {panel === "options" && (
            <ExpenseDialog
              title={tr("Expense options", "ตัวเลือกค่าใช้จ่าย")}
              closeLabel={closeLabel}
              onDismiss={dismissPanel}
            >
              {canRename && (
                <Button
                  type="button"
                  size="small"
                  appearance="secondary"
                  prefix={<ActionIcon kind="edit" />}
                  disabled={offline}
                  onClick={() => {
                    setNotice("");
                    setPanel("rename");
                  }}
                >
                  {tr("Rename group", "เปลี่ยนชื่อกลุ่ม")}
                </Button>
              )}
              <ExpenseCurrencySettings
                key={`${homeKey}:${trip.base_currency}`}
                primary={trip.base_currency}
                home={home}
                tr={tr}
                onSave={(value) => {
                  if (value) {
                    localStorage.setItem(
                      homeKey,
                      JSON.stringify({
                        currency: value,
                        primary: trip.base_currency,
                      }),
                    );
                  } else localStorage.removeItem(homeKey);
                  setHomeOverride({
                    key: homeKey,
                    primary: trip.base_currency,
                    value,
                  });
                }}
              />
              {me && (
                <ExpenseExport
                  key={homeKey}
                  trip={trip}
                  expenses={expensesQuery.data}
                  members={tripMembers}
                  tr={tr}
                  thai={thai}
                />
              )}
            </ExpenseDialog>
          )}
          {me && (
            <section class="expense-personal">
              <div>
                <h3 class="expense-meta">{tr("Your balance", "ยอดของคุณ")}</h3>
                {balancesAvailable ? (
                  <strong>{balanceLabel(me.id, true)}</strong>
                ) : (
                  <p role="status" class="expense-meta">
                    {expensesQuery.isError || settlementsQuery.isError
                      ? tr("Balance unavailable", "ยังดูยอดไม่ได้")
                      : tr("Loading balance…", "กำลังโหลดยอด…")}
                  </p>
                )}
              </div>
              {balancesAvailable && (
                <Button
                  type="button"
                  size="small"
                  appearance="tertiary"
                  onClick={() => setPanel("balances")}
                >
                  {tr("View balances", "ดูยอดแต่ละคน")}
                </Button>
              )}
            </section>
          )}
          {panel === "balances" && balancesAvailable && (
            <ExpenseDialog
              title={tr("Group balances", "ยอดของแต่ละคน")}
              closeLabel={closeLabel}
              onDismiss={dismissPanel}
            >
              <ul class="expense-balances">
                {tripMembers.map((member) => (
                  <li key={member.id}>
                    <span>
                      {member.display_name}
                      {member.status !== "approved"
                        ? ` (${tr("removed", "ถูกนำออกจากทริปแล้ว")})`
                        : ""}
                    </span>
                    <span>{balanceLabel(member.id)}</span>
                  </li>
                ))}
              </ul>
            </ExpenseDialog>
          )}
          <div
            class="ledger-tabs"
            role="group"
            aria-label={tr("Ledger view", "มุมมองบัญชี")}
          >
            <Button
              size="small"
              appearance="tertiary"
              aria-pressed={!showSettlements}
              onClick={() => setShowSettlements(false)}
            >
              {tr("Expenses", "ค่าใช้จ่าย")}
            </Button>
            <Button
              size="small"
              appearance="tertiary"
              aria-pressed={showSettlements}
              onClick={() => setShowSettlements(true)}
            >
              {tr("Settlements", "การโอนเงิน")}
              {pendingSettlements.length
                ? " (" + pendingSettlements.length + ")"
                : ""}
            </Button>
          </div>
          {showSettlements ? (
            <>
              {!settlements.length && !pendingSettlements.length && (
                <p role="status">
                  {balancesAvailable
                    ? tr("No transfers needed.", "ไม่มีรายการที่ต้องโอน")
                    : tr("Balances unavailable", "ยังดูยอดไม่ได้")}
                </p>
              )}
              {settlements.length > 0 && (
                <p class="expense-meta">
                  {tr(
                    "Transfer the money outside Roam, then record it here.",
                    "โอนเงินนอก Roam ก่อน แล้วจึงกลับมาบันทึกที่นี่",
                  )}
                </p>
              )}
              <ul class="expense-settlements">
                {settlements.map((suggestion) => (
                  <li
                    key={`${suggestion.from}:${suggestion.to}:${suggestion.currency}`}
                  >
                    <span>
                      {settlementLabel(
                        suggestion.from,
                        suggestion.to,
                        suggestion.amountMinor,
                        suggestion.currency,
                      )}
                    </span>
                    {trip.status === "active" &&
                      !offline &&
                      (organizer || me?.id === suggestion.from) && (
                        <Button
                          type="button"
                          size="small"
                          appearance="secondary"
                          disabled={settlementBusy}
                          onClick={() =>
                            void recordSettlement(
                              suggestion.from,
                              suggestion.to,
                              suggestion.amountMinor,
                              suggestion.currency,
                            )
                          }
                        >
                          {tr(
                            "Record completed transfer",
                            "บันทึกการโอนที่ทำแล้ว",
                          )}
                        </Button>
                      )}
                  </li>
                ))}
                {pendingSettlements.map((payment) => (
                  <li key={payment.id}>
                    <div>
                      <span>
                        {settlementLabel(
                          payment.from_member_id,
                          payment.to_member_id,
                          payment.amount_minor,
                          settlementCurrency(payment),
                        )}
                      </span>
                      <p class="expense-meta">
                        {tr("Awaiting confirmation", "รอผู้รับยืนยัน")}
                      </p>
                    </div>
                    {trip.status === "active" &&
                      !offline &&
                      (organizer ||
                        me?.id === payment.to_member_id ||
                        tripMembers.some(
                          (member) =>
                            member.id === payment.to_member_id &&
                            member.managed_by_user_id === uid,
                        )) && (
                        <Button
                          type="button"
                          size="small"
                          appearance="secondary"
                          onClick={() => void confirmSettlement(payment.id)}
                        >
                          {tr("Confirm received", "ยืนยันว่าได้รับเงินแล้ว")}
                        </Button>
                      )}
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <>
              <div class="ledger-toolbar">
                <h3>{tr("Recent expenses", "ค่าใช้จ่ายล่าสุด")}</h3>
                {trip.status === "active" && (
                  <Button
                    type="button"
                    class="expense-add"
                    size="small"
                    prefix={<ActionIcon kind="add" />}
                    onClick={() => {
                      setNotice("");
                      setPanel("entry");
                    }}
                  >
                    {tr("Add expense", "เพิ่มค่าใช้จ่าย")}
                  </Button>
                )}
              </div>
              {panel === "entry" && (
                <ExpenseDialog
                  title={tr("Add expense", "เพิ่มค่าใช้จ่าย")}
                  closeLabel={closeLabel}
                  onDismiss={dismissPanel}
                  notice={notice}
                  busy={savingExpense || compressingExpensePhoto}
                >
                  <form
                    ref={expenseDraft.form}
                    class="editor-panel expense-editor expense-entry"
                    tabIndex={-1}
                    onSubmit={saveExpense}
                    onInput={(event) => {
                      void expenseDraft.persist();
                      previewOnInput(event);
                    }}
                    onChange={() => {
                      void expenseDraft.persist();
                    }}
                  >
                    <label>
                      {tr("What was it for?", "รายละเอียดค่าใช้จ่าย")}
                      <input name="description" required maxLength={240} />
                    </label>
                    <label>
                      {tr(
                        `Amount (${trip.base_currency})`,
                        `จำนวนเงิน (${trip.base_currency})`,
                      )}
                      <input
                        name="amount"
                        type="number"
                        min={currencyIncrement(
                          trip.base_currency,
                          thai ? "th-TH" : "en",
                        )}
                        step={currencyIncrement(
                          trip.base_currency,
                          thai ? "th-TH" : "en",
                        )}
                        inputMode="decimal"
                      />
                    </label>
                    {additionalCurrencyFields(home)}
                    <DiscountFields
                      thai={thai}
                      gross={preview}
                      initial={expenseDraft.discounts}
                    />
                    <p class="expense-meta">
                      {tr(
                        "Enter at least one amount. If you enter an additional amount, the split uses that amount.",
                        "กรอกจำนวนเงินอย่างน้อยหนึ่งสกุล หากกรอกจำนวนเงินเพิ่มเติม ระบบจะใช้ยอดนั้นในการหาร",
                      )}
                    </p>
                    <label>
                      {tr("Paid by", "ผู้จ่าย")}
                      <select name="payer" required>
                        {approved.map((m) => (
                          <option value={m.id} selected={m.id === me?.id}>
                            {m.display_name}
                          </option>
                        ))}
                      </select>
                    </label>
                    {splitFields()}
                    <details class="expense-extra">
                      <summary>
                        {tr(
                          "How the split is rounded",
                          "ระบบปัดเศษส่วนแบ่งอย่างไร",
                        )}
                      </summary>
                      <p>
                        {tr(
                          "If the amount does not split evenly, the first selected traveler covers the remainder.",
                          "หากหารไม่ลงตัว ระบบจะบวกเศษให้ผู้เดินทางคนแรกที่เลือก",
                        )}
                      </p>
                    </details>
                    <div class="expense-date-fields">
                      <label>
                        {tr("Date (optional)", "วันที่ (ไม่บังคับ)")}
                        <input
                          name="expenseDate"
                          type="date"
                          defaultValue={tripDateAt(
                            new Date(),
                            destinationTimezone,
                          )}
                          onInput={(event) => {
                            const time =
                              event.currentTarget.form?.elements.namedItem(
                                "expenseTime",
                              ) as HTMLInputElement | null;
                            if (time) {
                              time.disabled = !event.currentTarget.value;
                              if (!event.currentTarget.value) time.value = "";
                            }
                          }}
                        />
                      </label>
                      <label>
                        {tr(
                          "Time (optional, requires date)",
                          "เวลา (ไม่บังคับ ต้องเลือกวันที่ก่อน)",
                        )}
                        <input name="expenseTime" type="time" />
                      </label>
                    </div>
                    {expenseDraft.error && (
                      <p role="alert">{expenseDraft.error}</p>
                    )}
                    <ReceiptDraftPicker
                      photo={expensePhoto}
                      onChange={expenseDraft.changePhoto}
                      beforePick={() => expenseDraft.persist()}
                      onBusyChange={setCompressingExpensePhoto}
                      thai={thai}
                      disabled={
                        !expenseDraft.ready ||
                        savingExpense ||
                        trip.status !== "active"
                      }
                    />
                    <Button
                      size="small"
                      disabled={
                        !expenseDraft.ready ||
                        savingExpense ||
                        compressingExpensePhoto ||
                        trip.status !== "active"
                      }
                    >
                      {tr("Save expense", "บันทึกค่าใช้จ่าย")}
                    </Button>
                  </form>
                </ExpenseDialog>
              )}
              {organizer && receiptCleanupsQuery.isError && (
                <p role="alert">
                  {tr(
                    "Could not check receipt cleanup. Refresh when connected.",
                    "ตรวจสอบรูปใบเสร็จที่รอลบไม่ได้ โปรดรีเฟรชเมื่อเชื่อมต่อ",
                  )}
                </p>
              )}
              {organizer &&
                receiptCleanupsQuery.data?.map((cleanup) => (
                  <div class="pending" key={cleanup.id}>
                    <p>
                      {tr(
                        "Receipt cleanup pending",
                        "รูปใบเสร็จที่ยังลบไม่สำเร็จ",
                      )}
                      : {cleanup.description}
                    </p>
                    <Button
                      type="button"
                      disabled={expenseActionBusy || !navigator.onLine}
                      onClick={() =>
                        void retryExpenseReceiptCleanup(cleanup.expense_id)
                      }
                    >
                      {tr("Retry receipt cleanup", "ลองลบรูปใบเสร็จอีกครั้ง")}
                    </Button>
                  </div>
                ))}
              {expenseRevisionsQuery.isError && (
                <p role="status">
                  {tr(
                    "Correction history could not be refreshed.",
                    "โหลดประวัติการแก้ไขไม่สำเร็จ",
                  )}
                </p>
              )}
              {expenses.length ? (
                expenses.map((e, index) => {
                  const adjusted = netExpense(e);
                  const share = adjusted.shares.find(
                    (item) => item.trip_member_id === me?.id,
                  );
                  return (
                    <Fragment key={e.id}>
                      {(!index ||
                        expenses[index - 1].expense_date !==
                          e.expense_date) && (
                        <h4 class="ledger-date">
                          {e.expense_date ? (
                            <time dateTime={e.expense_date}>
                              {formatDateLabel(e.expense_date, locale)}
                            </time>
                          ) : (
                            tr("No date", "ไม่ระบุวันที่")
                          )}
                        </h4>
                      )}
                      <article
                        class="stop expense-record"
                        id={`expense-${e.id}`}
                        key={e.id}
                      >
                        <div class="expense-record-heading">
                          <h4>
                            <button
                              type="button"
                              class="ledger-open"
                              aria-haspopup="dialog"
                              onClick={() => setDetailId(e.id)}
                            >
                              {e.description}
                            </button>
                          </h4>
                          <strong>
                            {e.discounts?.length
                              ? tr("Net", "สุทธิ") +
                                " · " +
                                formatMinor(
                                  adjusted.amount_minor,
                                  e.currency,
                                  locale,
                                )
                              : expenseAmountLabel(e)}
                          </strong>
                          {organizer && !senior && trip.status === "active" && (
                            <OverflowMenu
                              label={tr(
                                `Options for ${e.description}`,
                                `ตัวเลือกสำหรับ ${e.description}`,
                              )}
                              items={[
                                {
                                  label: tr(
                                    "Correct expense",
                                    "แก้ไขค่าใช้จ่าย",
                                  ),
                                  onSelect: () => {
                                    setNotice("");
                                    setExpenseToCorrect(e.id);
                                  },
                                },
                                {
                                  label: tr("Delete expense", "ลบค่าใช้จ่าย"),
                                  danger: true,
                                  onSelect: () => {
                                    if (!expenseActionBusy)
                                      void deleteExpense(e);
                                  },
                                },
                              ]}
                            />
                          )}
                        </div>
                        <p class="expense-meta">
                          {tr("Paid by", "ผู้จ่าย")}:{" "}
                          {tripMembers.find((m) => m.id === e.paid_by_member_id)
                            ?.display_name ?? tr("Unknown", "ไม่ทราบ")}
                          {e.expense_time && (
                            <>
                              {" · "}
                              {e.expense_time.slice(0, 5)}
                            </>
                          )}
                        </p>
                        {share && (
                          <p class="expense-meta">
                            {tr("Your share", "ส่วนของคุณ")} ·{" "}
                            {formatMinor(share.owed_minor, e.currency, locale)}
                          </p>
                        )}
                        {!!e.discounts?.length && (
                          <p class="expense-meta">
                            {tr("Original", "ยอดเดิม")} ·{" "}
                            {expenseAmountLabel(e)}
                          </p>
                        )}
                        {expenseRateLabel(e)}
                        {detailId === e.id && (
                          <ExpenseDialog
                            title={e.description}
                            closeLabel={closeLabel}
                            onDismiss={() => setDetailId(null)}
                          >
                            <strong>{expenseAmountLabel(e)}</strong>
                            {e.discounts?.map((d, index) => (
                              <p key={index} class="expense-meta">
                                {discountLabel(d, e.currency, thai)}
                              </p>
                            ))}
                            {!!e.discounts?.length && (
                              <strong>
                                {tr("Net", "สุทธิ")} ·{" "}
                                {formatMinor(
                                  adjusted.amount_minor,
                                  e.currency,
                                  locale,
                                )}
                              </strong>
                            )}
                            {!!adjusted.shares.length && (
                              <section class="expense-extra">
                                <h4>
                                  {tr("Split details", "รายละเอียดการหาร")} (
                                  {adjusted.shares.length})
                                </h4>
                                <ul class="expense-balances">
                                  {adjusted.shares.map((share) => (
                                    <li key={share.trip_member_id}>
                                      <span>
                                        {tripMembers.find(
                                          (m) => m.id === share.trip_member_id,
                                        )?.display_name ??
                                          tr("Unknown", "ไม่ทราบ")}
                                      </span>
                                      <span>
                                        {formatMinor(
                                          share.owed_minor,
                                          e.currency,
                                          locale,
                                        )}
                                      </span>
                                    </li>
                                  ))}
                                </ul>
                              </section>
                            )}
                            {expenseRevisionsQuery.data?.filter(
                              (revision) => revision.expense_id === e.id,
                            ).length ? (
                              <section class="expense-history">
                                <h4>
                                  {tr("Correction history", "ประวัติการแก้ไข")}
                                </h4>
                                {expenseRevisionsQuery.data
                                  .filter(
                                    (revision) => revision.expense_id === e.id,
                                  )
                                  .map((revision) => {
                                    const previous =
                                      revision.previous_values.expense;
                                    const corrected =
                                      revision.result_values?.expense ?? e;
                                    return (
                                      <p key={revision.id}>
                                        {new Date(
                                          revision.changed_at,
                                        ).toLocaleString(
                                          thai ? "th-TH" : "en",
                                          {
                                            dateStyle: "medium",
                                            timeStyle: "short",
                                            timeZone: destinationTimezone,
                                          },
                                        )}
                                        {previous && (
                                          <>
                                            <br />
                                            {tr("Amount", "จำนวนเงิน")}:{" "}
                                            {expenseAmountLabel(previous)} →{" "}
                                            {expenseAmountLabel(corrected)}
                                            {previous.discounts?.length ||
                                            corrected.discounts?.length ? (
                                              <>
                                                <br />
                                                {tr("Net", "สุทธิ")} ·{" "}
                                                {formatMinor(
                                                  discountTotals(previous).net,
                                                  previous.currency,
                                                  locale,
                                                )}{" "}
                                                →{" "}
                                                {formatMinor(
                                                  discountTotals(corrected).net,
                                                  corrected.currency,
                                                  locale,
                                                )}
                                                <br />
                                                {[previous, corrected]
                                                  .map(
                                                    (x) =>
                                                      x.discounts
                                                        ?.map((d) =>
                                                          discountLabel(
                                                            d,
                                                            x.currency,
                                                            thai,
                                                          ),
                                                        )
                                                        .join(", ") || "—",
                                                  )
                                                  .join(" → ")}
                                              </>
                                            ) : null}
                                            {previous.description !==
                                            corrected.description ? (
                                              <>
                                                <br />
                                                {tr(
                                                  "Description",
                                                  "รายละเอียด",
                                                )}
                                                : {previous.description} →{" "}
                                                {corrected.description}
                                              </>
                                            ) : null}
                                          </>
                                        )}
                                      </p>
                                    );
                                  })}
                              </section>
                            ) : null}
                            <ReceiptAttachment
                              expenseId={e.id}
                              tripId={trip.id}
                              uid={uid}
                              organizer={organizer}
                              thai={thai}
                              active={trip.status === "active"}
                            />
                          </ExpenseDialog>
                        )}
                        {organizer &&
                          !senior &&
                          trip.status === "active" &&
                          expenseToCorrect === e.id && (
                            <ExpenseDialog
                              title={tr("Correct expense", "แก้ไขค่าใช้จ่าย")}
                              closeLabel={closeLabel}
                              onDismiss={() => closeExpenseCorrection(e.id)}
                              notice={notice}
                            >
                              <form
                                ref={correctionForm}
                                onInput={previewOnInput}
                                class="editor-panel expense-editor expense-correction"
                                tabIndex={-1}
                                aria-label={tr(
                                  "Correct expense",
                                  "แก้ไขค่าใช้จ่าย",
                                )}
                                onSubmit={(event) =>
                                  void correctExpense(event, e)
                                }
                              >
                                <label>
                                  {tr("Description", "รายละเอียด")}
                                  <input
                                    name="description"
                                    required
                                    maxLength={240}
                                    defaultValue={e.description}
                                  />
                                </label>
                                <label>
                                  {tr(
                                    `Amount (${trip.base_currency})`,
                                    `จำนวนเงิน (${trip.base_currency})`,
                                  )}
                                  <input
                                    name="amount"
                                    type="number"
                                    min={currencyIncrement(
                                      trip.base_currency,
                                      thai ? "th-TH" : "en",
                                    )}
                                    step={currencyIncrement(
                                      trip.base_currency,
                                      thai ? "th-TH" : "en",
                                    )}
                                    defaultValue={correctionPrimaryAmount(e)}
                                  />
                                </label>
                                {correctionHomeField(e)}
                                <DiscountFields
                                  thai={thai}
                                  gross={preview}
                                  initial={discountInputs(
                                    e.discounts ?? [],
                                    e.currency,
                                  )}
                                />
                                <label>
                                  {tr("Paid by", "ผู้จ่าย")}
                                  <select name="payer" required>
                                    {!approved.some(
                                      (m) => m.id === e.paid_by_member_id,
                                    ) && (
                                      <option value="" selected disabled>
                                        {tr(
                                          "Select an eligible payer",
                                          "เลือกผู้จ่ายที่ยังอยู่ในทริป",
                                        )}
                                      </option>
                                    )}
                                    {approved.map((m) => (
                                      <option
                                        key={m.id}
                                        value={m.id}
                                        selected={m.id === e.paid_by_member_id}
                                      >
                                        {m.display_name}
                                      </option>
                                    ))}
                                  </select>
                                </label>
                                {splitFields(e)}
                                <label>
                                  {tr("Date (optional)", "วันที่ (ไม่บังคับ)")}
                                  <input
                                    name="expenseDate"
                                    type="date"
                                    defaultValue={e.expense_date ?? ""}
                                    onInput={(event) => {
                                      const time =
                                        event.currentTarget.form?.elements.namedItem(
                                          "expenseTime",
                                        ) as HTMLInputElement | null;
                                      if (time) {
                                        time.disabled =
                                          !event.currentTarget.value;
                                        if (!event.currentTarget.value)
                                          time.value = "";
                                      }
                                    }}
                                  />
                                </label>
                                <label>
                                  {tr("Time (optional)", "เวลา (ไม่บังคับ)")}
                                  <input
                                    name="expenseTime"
                                    type="time"
                                    defaultValue={
                                      e.expense_time?.slice(0, 5) ?? ""
                                    }
                                    disabled={!e.expense_date}
                                  />
                                </label>
                                <div class="expense-editor-actions">
                                  <Button size="small">
                                    {tr("Save correction", "บันทึกการแก้ไข")}
                                  </Button>
                                  <Button
                                    type="button"
                                    size="small"
                                    appearance="secondary"
                                    onClick={() => closeExpenseCorrection(e.id)}
                                  >
                                    {tr("Cancel", "ยกเลิก")}
                                  </Button>
                                </div>
                              </form>
                            </ExpenseDialog>
                          )}
                      </article>
                    </Fragment>
                  );
                })
              ) : (
                <p role="status">
                  {expensesQuery.isLoading
                    ? tr("Loading expenses…", "กำลังโหลดค่าใช้จ่าย…")
                    : expensesQuery.isError
                      ? tr(
                          "Expenses could not be loaded.",
                          "โหลดค่าใช้จ่ายไม่สำเร็จ",
                        )
                      : tr("No expenses yet.", "ยังไม่มีค่าใช้จ่าย")}
                </p>
              )}
            </>
          )}
        </div>
      ) : (
        <>
          <h3>{tr("Trip details", "รายละเอียดทริป")}</h3>
          <p>
            {tr("Trip status", "สถานะทริป")}:{" "}
            {tr(
              trip.status,
              trip.status === "archived" ? "เก็บถาวรแล้ว" : "ใช้งานอยู่",
            )}
          </p>
          <h3>{tr("Travelers", "ผู้เดินทาง")}</h3>
          {tripMembers.map((m) => (
            <p class="attendance" key={m.id}>
              {m.display_name}
              {m.role === "organizer" ? ` · ${tr("Organizer", "ผู้จัด")}` : ""}
              {m.status !== "approved"
                ? ` · ${tr("removed", "ถูกนำออกจากทริปแล้ว")}`
                : ""}
            </p>
          ))}
        </>
      )}
    </section>
  );
}

function EmergencyCard({
  tripId,
  organizer,
  thai,
  ownerId,
}: {
  tripId: string;
  organizer: boolean;
  thai: boolean;
  ownerId: string;
}) {
  const tr = (en: string, th: string) => (thai ? th : en);
  const [message, setMessage] = useState("");
  const [card, setCard] = useState<EmergencyCardData | null>();
  useEffect(() => {
    void (async () => {
      const { data, error } = await supabase
        .from("emergency_cards")
        .select("*")
        .eq("trip_id", tripId)
        .maybeSingle();
      if (!error) {
        setCard(data);
        await cacheTripData(ownerId, tripId, "emergency", data);
        return;
      }
      if (!navigator.onLine)
        setCard(await readCachedTripData(ownerId, tripId, "emergency"));
    })();
  }, [tripId]);
  async function save(e: Event) {
    e.preventDefault();
    const f = new FormData(e.currentTarget as HTMLFormElement);
    const { error } = await supabase.rpc("upsert_emergency_card", {
      p_trip_id: tripId,
      p_hotel_name: card?.hotel_name ?? null,
      p_hotel_address: card?.hotel_address ?? null,
      p_hotel_phone: card?.hotel_phone ?? null,
      p_emergency_contact_name: f.get("contact") || null,
      p_emergency_contact_phone: f.get("phone") || null,
    });
    setMessage(
      error
        ? tr(
            "Could not save emergency details.",
            "บันทึกข้อมูลฉุกเฉินไม่สำเร็จ",
          )
        : tr("Emergency details saved.", "บันทึกข้อมูลฉุกเฉินแล้ว"),
    );
    if (!error) {
      const { data } = await supabase
        .from("emergency_cards")
        .select("*")
        .eq("trip_id", tripId)
        .maybeSingle();
      setCard(data);
      await cacheTripData(ownerId, tripId, "emergency", data);
    }
  }
  return (
    <div class="help-card">
      <strong>{tr("Family contact", "ผู้ติดต่อฉุกเฉินในครอบครัว")}</strong>
      {card?.emergency_contact_name && (
        <p>
          {card.emergency_contact_name}
          <br />
          <a href={`tel:${card.emergency_contact_phone}`}>
            {tr("Call", "โทร")}: {card.emergency_contact_phone}
          </a>
        </p>
      )}
      {message && <p role="status">{message}</p>}
      {organizer && (
        <details onToggle={revealOpenEditor}>
          <summary>
            {tr("Edit family contact", "แก้ไขข้อมูลติดต่อฉุกเฉิน")}
          </summary>
          <form class="editor-panel" tabIndex={-1} onSubmit={save}>
            <label>
              {tr("Family contact", "ผู้ติดต่อฉุกเฉินในครอบครัว")}
              <input
                name="contact"
                defaultValue={card?.emergency_contact_name ?? ""}
              />
            </label>
            <label>
              {tr("Contact phone", "เบอร์โทรติดต่อ")}
              <input
                name="phone"
                type="tel"
                defaultValue={card?.emergency_contact_phone ?? ""}
              />
            </label>
            <Button>{tr("Save", "บันทึก")}</Button>
          </form>
        </details>
      )}
    </div>
  );
}
