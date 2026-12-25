// Funds: a reservation with the payer's ledger, which calls are charged to (PLAN §10). One is open for each payer;
// others wait to be settled for what was spent from them, which is asked for until the ledger answers.
// worker/src/durable/funds.ts asks the ledger, outside any transaction; this is what is kept.
import { MINUTE_MS, type Sku, SYSTEM_ACTOR } from "@todospace/spec";
import type { OrgDb } from "../db.ts";
import { record } from "./budgets.ts";
import { owedNow } from "./owing.ts";
import { type Line, priceOf } from "./prices.ts";

/** How long funds are kept before what is left goes back. Less than tally gives a service to let go of money its owner withdraws (10 minutes). */
const FUNDS_MS = 5 * MINUTE_MS;
/** How long until funds that could not be given back are tried again. */
const RETRY_MS = MINUTE_MS;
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

/** What new funds are charged at once: for drawing them, and, from the organization's payer, what it owes. */
export function dueAtOnce(db: OrgDb, { outsider }: Purse): { lines: readonly Line[]; microdollars: number } {
  const lines: Line[] = [[DRAWN, 1], ...(outsider ? [] : owedNow(db))];
  return { lines, microdollars: priceOf(lines) };
}

/** Take so much from open funds. Throws FundsShort when they have too little: there may be more to draw. */
export function takeFrom(db: OrgDb, from: Purse, microdollars: number): void {
  if (db.one(`UPDATE funds SET spent = spent + ? WHERE ${OPEN_IN} AND spent + ? <= held RETURNING id`, microdollars, ...inPurse(from), microdollars) === undefined) throw new FundsShort(from, microdollars);
}
/** Put so much back in open funds. Answers whether it was: funds since settled keep it. */
export const putBack = (db: OrgDb, to: Purse, microdollars: number): boolean => db.one(`UPDATE funds SET spent = spent - ? WHERE ${OPEN_IN} AND spent >= ? RETURNING id`, microdollars, ...inPurse(to), microdollars) !== undefined;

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
