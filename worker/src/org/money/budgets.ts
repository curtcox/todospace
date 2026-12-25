// What the organization and each member have spent, by month, and the budgets that limit it (PLAN §10): what
// get_usage shows and set_budget sets.
import { type InputOf, keysOf, type PaymentReason, PRICES, type ReplyOf, type Sku, type Usage } from "@todospace/spec";
import { ApiError } from "../../errors.ts";
import { iso } from "../../time.ts";
import type { OrgCall, OrgDb } from "../db.ts";
import { isSku, type Line, priceOf } from "./prices.ts";

/** The month a time is in, as MONTH has it. */
const monthOf = (now: number): string => iso(now).slice(0, 7);
/** The first moment of the month after. */
const nextMonth = (now: number): number => {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1);
};

export const unpaid = (reason: PaymentReason, message: string, detail: Record<string, unknown> = {}): ApiError => new ApiError("payment_required", message, { reason, ...detail });

/** Whose budget the organization's own is, in the table. */
export const EVERYONE = "";

/** Refuse what would take the organization, or the member, over a budget. */
export function requireBudget(db: OrgDb, member: string, microdollars: number, now: number): void {
  for (const { whose, monthly } of db.all<{ whose: string; monthly: number }>("SELECT whose, monthly FROM budgets WHERE whose IN (?, ?)", EVERYONE, member)) {
    const all = whose === EVERYONE;
    const month = monthOf(now);
    const spent = all ? spentIn(db, month) : (db.one<{ n: number }>("SELECT COALESCE(SUM(microdollars), 0) AS n FROM spending WHERE month = ? AND member = ?", month, member)?.n ?? 0);
    if (spent + microdollars <= monthly) continue;
    const detail = { monthly_microdollars: monthly, spent_microdollars: spent, required_microdollars: microdollars, resets_at: iso(nextMonth(now)) };
    throw all ? unpaid("budget_reached", "the organization's budget for this month is spent", detail) : unpaid("member_budget_reached", `${member}'s budget for this month is spent`, detail);
  }
}

const spentIn = (db: OrgDb, month: string): number => db.one<{ n: number }>("SELECT COALESCE(SUM(microdollars), 0) AS n FROM spending WHERE month = ?", month)?.n ?? 0;

/** Keep what was spent, for budgets and get_usage. */
export function record(db: OrgDb, member: string, lines: readonly Line[], now: number): void {
  for (const [sku, units] of lines) {
    if (units > 0) db.run(
      "INSERT INTO spending (month, member, sku, units, microdollars) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET units = units + excluded.units, microdollars = microdollars + excluded.microdollars",
      monthOf(now),
      member,
      sku,
      units,
      priceOf([[sku, units]]),
    );
  }
}

/** Of one unit, keep that it was not spent after all. */
export function unrecord(db: OrgDb, member: string, sku: Sku, now: number): void {
  db.run("UPDATE spending SET units = units - 1, microdollars = microdollars - ? WHERE month = ? AND member = ? AND sku = ?", PRICES[sku].microdollars, monthOf(now), member, sku);
}

/** get_usage. The payer's allowance is the Worker's to add (worker/src/ops/billing.ts). */
export function usage(db: OrgDb, call: OrgCall, { month = monthOf(call.now) }: InputOf<"get_usage">): Usage {
  const budgets = new Map(db.all<{ whose: string; monthly: number }>("SELECT whose, monthly FROM budgets").map((b) => [b.whose, b.monthly]));
  const spent = new Map(db.all<{ member: string; n: number }>("SELECT member, SUM(microdollars) AS n FROM spending WHERE month = ? GROUP BY member", month).map((r) => [r.member, r.n]));
  const members = [...new Set([...spent.keys(), ...budgets.keys()])].filter((m) => m !== EVERYONE);
  return {
    payer: call.payment?.payer ?? null,
    allowance_microdollars: null,
    month,
    spent_microdollars: spentIn(db, month),
    monthly_microdollars: budgets.get(EVERYONE) ?? null,
    members: members
      .map((principal) => ({ principal, spent_microdollars: spent.get(principal) ?? 0, monthly_microdollars: budgets.get(principal) ?? null }))
      .sort((a, b) => b.spent_microdollars - a.spent_microdollars || a.principal.localeCompare(b.principal)),
    by_sku: db
      .all<{ sku: string; units: number; spent_microdollars: number }>("SELECT sku, SUM(units) AS units, SUM(microdollars) AS spent_microdollars FROM spending WHERE month = ? GROUP BY sku ORDER BY 3 DESC, 1", month)
      // One no longer sold is still in the total.
      .flatMap(({ sku, ...row }) => (isSku(sku) ? [{ sku, ...row }] : [])),
    prices: keysOf(PRICES).map((sku) => ({ sku, microdollars: PRICES[sku].microdollars, each: PRICES[sku].each })),
  };
}

/** set_budget. That the member is one, the Worker has checked. */
export function setBudget(db: OrgDb, call: OrgCall, { principal, monthly_microdollars }: InputOf<"set_budget">): ReplyOf<"set_budget"> {
  const whose = principal ?? EVERYONE;
  const monthly = monthly_microdollars ?? null;
  if (monthly === null) db.run("DELETE FROM budgets WHERE whose = ?", whose);
  else db.run("INSERT INTO budgets (whose, monthly) VALUES (?, ?) ON CONFLICT DO UPDATE SET monthly = excluded.monthly", whose, monthly);
  db.event(call, "budget.set", principal ?? null, { monthly_microdollars: monthly });
  return { principal: principal ?? null, monthly_microdollars: monthly };
}
