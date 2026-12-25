// What the organization spends (PLAN §10). A call is charged in the transaction that does it, so it
// is paid for exactly when it is done, and a retry with the same key is not charged again. It is paid
// from funds drawn ahead from the payer (funds.ts), so that a call seldom waits for
// them; what each member spent is kept by month (budgets.ts). A call that uses more rows
// than its price covers pays for them too, so none costs more than it is charged.
import { type Charge, PRICES, type Sku, unitsOf } from "@todospace/spec";
import type { OrgCall, OrgDb, Payment } from "../db.ts";
import { record, requireBudget, unpaid, unrecord } from "./budgets.ts";
import { putBack, takeFrom } from "./funds.ts";
import { type Line, moreThan, priceOf } from "./prices.ts";

/** Charge the organization's payer, for a member. Throws payment_required, or FundsShort when there may be more to draw. */
export function chargeFor(db: OrgDb, { payer, member, outsider = false }: Payment, lines: readonly Line[], now: number): void {
  const microdollars = priceOf(lines);
  if (microdollars === 0) return;
  if (payer === null) throw unpaid("no_payer", "nobody pays for this organization: an owner can, with start_paying");
  if (!outsider) requireBudget(db, member, microdollars, now);
  takeFrom(db, { payer, outsider }, microdollars);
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

/** Take back a charge for one unit that came to nothing. Funds since given back keep it: what they came to is settled. */
export function refund(db: OrgDb, { payer, member, outsider = false }: Payment, sku: Sku, now: number): void {
  if (payer !== null && putBack(db, { payer, outsider }, PRICES[sku].microdollars) && !outsider) unrecord(db, member, sku, now);
}
