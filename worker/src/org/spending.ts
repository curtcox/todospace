// What the organization spends (PLAN §10). A call is charged in the transaction that does it, so it
// is paid for exactly when it is done, and a retry with the same key is not charged again. It is paid
// from funds drawn ahead from the payer (worker/src/durable/funds.ts), so that a call seldom waits for
// them; what each member spent is kept by month, for budgets and get_usage.
import { MINUTE_MS, PRICES, SKUS, keysOf, oneOf, unitsOf, type Charge, type InputOf, type PaymentReason, type ReplyOf, type Sku, type Usage } from "@todospace/spec";
import { ApiError } from "../errors.ts";
import { iso } from "../time.ts";
import type { OrgCall, OrgDb, Payment } from "./db.ts";

/** How long funds are kept before what is left goes back. Less than tally gives a service to let go of money its owner withdraws (10 minutes). */
const FUNDS_MS = 5 * MINUTE_MS;
/** How long until funds that could not be given back are tried again. */
const RETRY_MS = MINUTE_MS;

/** Thrown to undo a call that costs more than the funds here: draw more, and run it again. */
export class FundsShort {
  readonly payer: string;
  readonly microdollars: number;
  constructor(payer: string, microdollars: number) {
    this.payer = payer;
    this.microdollars = microdollars;
  }
}

/** The month a time is in, as MONTH has it. */
const monthOf = (now: number): string => iso(now).slice(0, 7);
/** The first moment of the month after. */
const nextMonth = (now: number): number => {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1);
};

export const unpaid = (reason: PaymentReason, message: string, detail: Record<string, unknown> = {}): ApiError => new ApiError("payment_required", message, { reason, ...detail });

/** Whose budget the organization's own is, in the table. */
const EVERYONE = "";

/** Refuse what would take the organization, or the member, over a budget. */
function requireBudget(db: OrgDb, member: string, microdollars: number, now: number): void {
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

/** Charge so many units to the organization's payer, for a member. Throws payment_required, or FundsShort when there may be more to draw. */
export function chargeFor(db: OrgDb, { payer, member }: Payment, sku: Sku, units: number, now: number): void {
  if (units === 0) return;
  const microdollars = PRICES[sku].microdollars * units;
  if (payer === null) throw unpaid("no_payer", "nobody pays for this organization: an owner can, with start_paying");
  requireBudget(db, member, microdollars, now);
  const paid = db.one("UPDATE funds SET spent = spent + ?1 WHERE open = 1 AND payer = ?2 AND spent + ?1 <= held RETURNING id", microdollars, payer);
  if (paid === undefined) throw new FundsShort(payer, microdollars);
  db.run(
    "INSERT INTO spending (month, member, sku, units, microdollars) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET units = units + excluded.units, microdollars = microdollars + excluded.microdollars",
    monthOf(now),
    member,
    sku,
    units,
    microdollars,
  );
}

/** Charge for a call by its reply. One whose caller nobody pays for (the system's own, or finished work there is no money for) is free. */
export function chargeCall(db: OrgDb, call: OrgCall, charge: Charge | undefined, reply: unknown): void {
  if (charge !== undefined && call.payment !== undefined) chargeFor(db, call.payment, charge.sku, unitsOf(charge, reply), call.now);
}

/** Take back a charge for one unit that came to nothing. Funds since given back keep it: what they came to is settled. */
export function refund(db: OrgDb, { payer, member }: Payment, sku: Sku, now: number): void {
  const { microdollars } = PRICES[sku];
  if (payer === null || db.one("UPDATE funds SET spent = spent - ?1 WHERE open = 1 AND payer = ?2 AND spent >= ?1 RETURNING id", microdollars, payer) === undefined) return;
  db.run("UPDATE spending SET units = units - 1, microdollars = microdollars - ? WHERE month = ? AND member = ? AND sku = ?", microdollars, monthOf(now), member, sku);
}

// ---- Funds: a reservation with the payer's ledger. One is open, for charges; others wait to be
// settled, for what was spent from them, which is asked for until the ledger answers.

/** Whether the open funds are this payer's and cover so much. */
export const covers = (db: OrgDb, { payer, microdollars }: FundsShort): boolean => db.one("SELECT 1 AS yes FROM funds WHERE open = 1 AND payer = ? AND spent + ? <= held", payer, microdollars) !== undefined;

/** Keep that a reservation is being made, before it is: one whose answer is lost is given back. */
export function expectFunds(db: OrgDb, id: string, payer: string, now: number): void {
  db.run("INSERT INTO funds (id, payer, held, spent, open, close_at) VALUES (?, ?, 0, 0, 0, ?)", id, payer, now + RETRY_MS);
}
export const openFunds = (db: OrgDb, id: string, held: number, now: number): void => {
  db.run("UPDATE funds SET held = ?, open = 1, close_at = ? WHERE id = ?", held, now + FUNDS_MS, id);
};

/** Take no more from the open funds, and answer all that are to be settled: every one, or only those whose time has come. */
export function fundsToSettle(db: OrgDb, now: number, every: boolean): { id: string; payer: string; spent: number }[] {
  db.run("UPDATE funds SET open = 0, close_at = ? WHERE open = 1 AND (? OR close_at <= ?)", now, every ? 1 : 0, now);
  return db.all("SELECT id, payer, spent FROM funds WHERE close_at <= ?", now);
}
export const fundsSettled = (db: OrgDb, id: string): void => {
  db.run("DELETE FROM funds WHERE id = ?", id);
};
export const settleLater = (db: OrgDb, id: string, now: number): void => {
  db.run("UPDATE funds SET close_at = ? WHERE id = ?", now + RETRY_MS, id);
};
/** When funds are next to be settled. */
export const nextSettling = (db: OrgDb): number | null => db.one<{ at: number | null }>("SELECT MIN(close_at) AS at FROM funds")?.at ?? null;

// ---- What owners see and set

const isSku = oneOf(SKUS);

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
    prices: keysOf(PRICES).map((sku) => ({ sku, ...PRICES[sku] })),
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
