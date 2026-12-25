// What the organization spends (PLAN §10). A call is charged in the transaction that does it, so it
// is paid for exactly when it is done, and a retry with the same key is not charged again. It is paid
// from funds drawn ahead from the payer (worker/src/durable/funds.ts), so that a call seldom waits for
// them; what each member spent is kept by month, for budgets and get_usage. A call that uses more rows
// than its price covers pays for them too, so none costs more than it is charged.
import { DAY_MS, MINUTE_MS, PRICE_UNITS, PRICES, SKUS, SYSTEM_ACTOR, keysOf, oneOf, unitsOf, type Charge, type InputOf, type PaymentReason, type ReplyOf, type Sku, type Usage } from "@todospace/spec";
import { ApiError } from "../errors.ts";
import { iso } from "../time.ts";
import type { OrgCall, OrgDb, Payment } from "./db.ts";

/** How long funds are kept before what is left goes back. Less than tally gives a service to let go of money its owner withdraws (10 minutes). */
const FUNDS_MS = 5 * MINUTE_MS;
/** How long until funds that could not be given back are tried again. */
const RETRY_MS = MINUTE_MS;

/** How often what is kept is charged for, and what a month of it is. */
const RENT_MS = 7 * DAY_MS;
const MONTH_MS = 30 * DAY_MS;
const MEGABYTE = 1_000_000;
/** What drawing funds is charged as. */
const DRAWN: Sku = "funds";

/** Whose funds: the organization's payer's, or an outsider's own, for their calls alone. */
export interface Purse {
  payer: string;
  outsider: boolean;
}
/** SQL, binding payer and outsider: a purse's open funds. */
const OPEN_IN = "open = 1 AND payer = ? AND outsider = ?";
const inPurse = ({ payer, outsider }: Purse) => [payer, outsider ? 1 : 0] as const;

/** Thrown to undo a call that costs more than the funds here: draw more, and run it again. */
export class FundsShort {
  readonly from: Purse;
  readonly microdollars: number;
  constructor(from: Purse, microdollars: number) {
    this.from = from;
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
export const EVERYONE = "";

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

/** So many units of a kind. */
type Line = readonly [Sku, number];

const priceOf = (lines: readonly Line[]): number => lines.reduce((sum, [sku, units]) => sum + PRICES[sku].microdollars * units, 0);

/** What was used beyond what these cover. */
function moreThan(lines: readonly Line[], used: OrgDb["used"]): Line[] {
  // A look again by a held call is charged for nothing else; what a look covers is still no more.
  const covered = (rows: "read" | "written") => Math.max(PRICES.read_call[rows], lines.reduce((sum, [sku, units]) => sum + PRICES[sku][rows] * units, 0));
  return [
    ["more_read", Math.ceil(Math.max(0, used.read - covered("read")) / PRICE_UNITS.more_read)],
    ["more_written", Math.ceil(Math.max(0, used.written - covered("written")) / PRICE_UNITS.more_written)],
  ];
}

/** Keep what was spent, for budgets and get_usage. */
function record(db: OrgDb, member: string, lines: readonly Line[], now: number): void {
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

/** Charge the organization's payer, for a member. Throws payment_required, or FundsShort when there may be more to draw. */
export function chargeFor(db: OrgDb, { payer, member, outsider = false }: Payment, lines: readonly Line[], now: number): void {
  const microdollars = priceOf(lines);
  if (microdollars === 0) return;
  if (payer === null) throw unpaid("no_payer", "nobody pays for this organization: an owner can, with start_paying");
  if (!outsider) requireBudget(db, member, microdollars, now);
  const from = { payer, outsider };
  const paid = db.one(`UPDATE funds SET spent = spent + ? WHERE ${OPEN_IN} AND spent + ? <= held RETURNING id`, microdollars, ...inPurse(from), microdollars);
  if (paid === undefined) throw new FundsShort(from, microdollars);
  if (!outsider) record(db, member, lines, now);
}

/** Charge for a call by its reply and what it used. One whose caller nobody pays for (the system's own, or finished work there is no money for) is free. */
export function chargeCall(db: OrgDb, call: OrgCall, charge: Charge | undefined, reply: unknown): void {
  if (charge === undefined || call.payment === undefined) return;
  const { sku, also } = charge;
  const lines: Line[] = [call.waited === undefined ? [sku, 1] : ["waiting", call.waited]];
  if (also !== undefined) lines.push([also.sku, unitsOf(also, reply)]);
  chargeFor(db, call.payment, [...lines, ...moreThan(lines, db.used)], call.now);
}

// ---- What nobody called for: the alarm's work, and what is kept. Drawing funds for each would cost
// more than it, so it is owed until there are some. A budget counts it, but does not stop it.

const rentFrom = (db: OrgDb): number | null => db.one<{ at: number | null }>("SELECT rent_from AS at FROM organization")?.at ?? null;

function owe(db: OrgDb, lines: readonly Line[]): void {
  for (const [sku, units] of lines) if (units > 0) db.run("INSERT INTO owed (sku, units) VALUES (?, ?) ON CONFLICT DO UPDATE SET units = units + excluded.units", sku, units);
}

/** Whole units owed. */
const owedNow = (db: OrgDb): Line[] => db.all<{ sku: string; units: number }>("SELECT sku, CAST(units AS INTEGER) AS units FROM owed WHERE units >= 1").flatMap(({ sku, units }) => (isSku(sku) ? [[sku, units] as const] : []));

/** Owe for what the alarm has just done, and what else that took, if it did anything and there is someone who pays. */
export function oweForAlarm(db: OrgDb, also: readonly Line[]): void {
  const { used } = db;
  if (used.written === 0 || rentFrom(db) === null) return;
  const lines: Line[] = [["read_call", 1], ...also];
  owe(db, [...lines, ...moreThan(lines, used)]);
}

/** Owe for a call to SubEtha, and for keeping what came of it. */
export function oweForMessage(db: OrgDb): void {
  if (rentFrom(db) === null) return;
  const lines: Line[] = [["message_call", 1]];
  owe(db, [...lines, ...moreThan(lines, db.used)]);
}

/** When what is kept is next to be charged for; null while nobody pays. */
export const nextRent = (db: OrgDb): number | null => {
  const from = rentFrom(db);
  return from === null ? null : from + RENT_MS;
};

/** Owe for what was kept since last time, by its size now. Answers whether it comes to a whole unit: drawing funds for less would cost more than it. */
export function oweRent(db: OrgDb, now: number): boolean {
  const from = rentFrom(db);
  if (from === null) return false;
  owe(db, [["storage_month", (Math.ceil(db.size / MEGABYTE) * (now - from)) / MONTH_MS]]);
  db.run("UPDATE organization SET rent_from = ?", now);
  return owedNow(db).some(([sku]) => sku === "storage_month");
}

/** Nobody pays any more: nothing is owed, nor will be until someone does. */
export function forgetRent(db: OrgDb): void {
  db.run("DELETE FROM owed");
  db.run("UPDATE organization SET rent_from = NULL");
}

/** What new funds are charged at once: for drawing them, and, from the organization's payer, what it owes. */
export function dueAtOnce(db: OrgDb, { outsider }: Purse): { lines: readonly Line[]; microdollars: number } {
  const lines: Line[] = [[DRAWN, 1], ...(outsider ? [] : owedNow(db))];
  return { lines, microdollars: priceOf(lines) };
}

/** Take back a charge for one unit that came to nothing. Funds since given back keep it: what they came to is settled. */
export function refund(db: OrgDb, { payer, member, outsider = false }: Payment, sku: Sku, now: number): void {
  const { microdollars } = PRICES[sku];
  if (payer === null || db.one(`UPDATE funds SET spent = spent - ? WHERE ${OPEN_IN} AND spent >= ? RETURNING id`, microdollars, ...inPurse({ payer, outsider }), microdollars) === undefined) return;
  if (!outsider) db.run("UPDATE spending SET units = units - 1, microdollars = microdollars - ? WHERE month = ? AND member = ? AND sku = ?", microdollars, monthOf(now), member, sku);
}

// ---- Funds: a reservation with the payer's ledger. One is open for each payer, for charges; others wait to be
// settled, for what was spent from them, which is asked for until the ledger answers.

/** Whether the payer's open funds cover so much. */
export const covers = (db: OrgDb, { from, microdollars }: FundsShort): boolean => db.one(`SELECT 1 AS yes FROM funds WHERE ${OPEN_IN} AND spent + ? <= held`, ...inPurse(from), microdollars) !== undefined;

/** Keep that a reservation is being made, before it is: one whose answer is lost is given back. */
export function expectFunds(db: OrgDb, id: string, from: Purse, now: number): void {
  db.run("INSERT INTO funds (id, payer, outsider, held, spent, open, close_at) VALUES (?, ?, ?, 0, 0, 0, ?)", id, ...inPurse(from), now + RETRY_MS);
}
/** Have calls charged to a reservation that was made, once it has paid what was due when it was asked for (dueAtOnce): more may be owed by now. */
export function openFunds(db: OrgDb, id: string, { outsider }: Purse, held: number, lines: readonly Line[], now: number): void {
  db.run("UPDATE funds SET held = ?, spent = ?, open = 1, close_at = ? WHERE id = ?", held, priceOf(lines), now + FUNDS_MS, id);
  if (outsider) return;
  record(db, SYSTEM_ACTOR, lines, now);
  for (const [sku, units] of lines) if (sku !== DRAWN) db.run("UPDATE owed SET units = units - ? WHERE sku = ?", units, sku);
  db.run("UPDATE organization SET rent_from = ? WHERE rent_from IS NULL", now);
}

/** Take no more from open funds whose time has come, or that new ones are to take the place of, and answer all that are to be settled. The organization's own take the place of a former payer's too. */
export function fundsToSettle(db: OrgDb, now: number, replaced: Purse | null): { id: string; payer: string; spent: number }[] {
  db.run("UPDATE funds SET open = 0, close_at = ? WHERE open = 1 AND close_at <= ?", now, now);
  if (replaced?.outsider === true) db.run(`UPDATE funds SET open = 0, close_at = ? WHERE ${OPEN_IN}`, now, ...inPurse(replaced));
  else if (replaced !== null) db.run("UPDATE funds SET open = 0, close_at = ? WHERE open = 1 AND outsider = 0", now);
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
