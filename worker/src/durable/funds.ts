// Drawing an organization's funds from its payer's ledger, and settling them (PLAN §10). Run by the
// organization's object, outside its transactions, since the ledger is elsewhere: every step is kept
// before it is asked for (worker/src/org/money/funds.ts), so one cut short is put right by the next.
import type { ApiError } from "../errors.ts";
import { randomDigits } from "../ids.ts";
import type { OrgDb } from "../org/db.ts";
import { unpaid } from "../org/money/budgets.ts";
import { covers, dueAtOnce, expectFunds, fundsSettled, fundsToSettle, openFunds, settleLater, FundsShort, type Purse } from "../org/money/funds.ts";
import type { Ledger } from "../providers/types.ts";

/** How much is drawn at once, if the payer has it: some hundred calls. */
const DRAW_MICRODOLLARS = 10_000;

export class Funds {
  private readonly db: OrgDb;
  private readonly ledger: () => Ledger;
  /** One at a time: calls that find the funds short together draw once. */
  private last: Promise<unknown> = Promise.resolve();

  private readonly transaction: (what: () => void) => void;
  /** Told when the ledger did not take a settlement, which is tried again later. */
  private readonly unsettled: (e: unknown) => void;

  constructor(db: OrgDb, ledger: () => Ledger, transaction: (what: () => void) => void, unsettled: (e: unknown) => void) {
    this.db = db;
    this.transaction = transaction;
    this.ledger = ledger;
    this.unsettled = unsettled;
  }

  private alone<T>(what: () => Promise<T>): Promise<T> {
    const run = this.last.then(what, what);
    this.last = run.catch(() => undefined);
    return run;
  }

  /** Have open funds that cover so much. Answers why there are none, if the payer cannot; throws when the ledger cannot say. */
  draw(short: FundsShort): Promise<ApiError | null> {
    return this.alone(async () => (covers(this.db, short) ? null : this.open(short)));
  }

  /** Charge what is owed, though nobody calls. Answers why it is owed still, if the payer cannot. */
  collect(payer: string): Promise<ApiError | null> {
    return this.alone(() => this.open(new FundsShort({ payer, outsider: false }, 0)));
  }

  private async open(short: FundsShort): Promise<ApiError | null> {
    const { from } = short;
    const { payer } = from;
    await this.settleAll(from);
    const due = dueAtOnce(this.db, from);
    const microdollars = short.microdollars + due.microdollars;
    const id = `funds_${randomDigits(26)}`;
    expectFunds(this.db, id, from, Date.now());
    const got = await this.ledger().reserve({ payer, id, microdollars: Math.max(DRAW_MICRODOLLARS, microdollars), atLeast: microdollars });
    if (got.ok) {
      this.transaction(() => {
        openFunds(this.db, id, from, got.microdollars, due.lines, Date.now());
      });
      return null;
    }
    fundsSettled(this.db, id);
    return unpaid("allowance_exhausted", `${payer}, ${from.outsider ? "who pays for this call" : "who pays for this organization"}, has too little left in their allowance for todospace`, { required_microdollars: microdollars, topup_url: got.topup_url });
  }

  /** Settle the funds whose time has come. */
  settle(): Promise<void> {
    return this.alone(() => this.settleAll(null));
  }

  private async settleAll(replaced: Purse | null): Promise<void> {
    for (const { id, payer, spent } of fundsToSettle(this.db, Date.now(), replaced)) {
      try {
        await this.ledger().commit({ payer, id }, spent);
        fundsSettled(this.db, id);
      } catch (e) {
        this.unsettled(e);
        settleLater(this.db, id, Date.now());
      }
    }
  }
}
