// Drawing an organization's funds from its payer's ledger, and settling them (PLAN §10). Run by the
// organization's object, outside its transactions, since the ledger is elsewhere: every step is kept
// before it is asked for (worker/src/org/spending.ts), so one cut short is put right by the next.
import type { ApiError } from "../errors.ts";
import { randomDigits } from "../ids.ts";
import type { OrgDb } from "../org/db.ts";
import { covers, expectFunds, fundsSettled, fundsToSettle, openFunds, settleLater, unpaid, type FundsShort } from "../org/spending.ts";
import type { Ledger } from "../providers/types.ts";

/** How much is drawn at once, if the payer has it: some hundred calls. */
const DRAW_MICRODOLLARS = 10_000;

export class Funds {
  private readonly db: OrgDb;
  private readonly ledger: () => Ledger;
  /** One at a time: calls that find the funds short together draw once. */
  private last: Promise<unknown> = Promise.resolve();

  constructor(db: OrgDb, ledger: () => Ledger) {
    this.db = db;
    this.ledger = ledger;
  }

  private alone<T>(what: () => Promise<T>): Promise<T> {
    const run = this.last.then(what, what);
    this.last = run.catch(() => undefined);
    return run;
  }

  /** Have open funds that cover so much. Answers why there are none, if the payer cannot; throws when the ledger cannot say. */
  draw(short: FundsShort): Promise<ApiError | null> {
    return this.alone(async () => {
      if (covers(this.db, short)) return null;
      await this.settleAll(true);
      const { payer, microdollars } = short;
      const id = `funds_${randomDigits(26)}`;
      expectFunds(this.db, id, payer, Date.now());
      const got = await this.ledger().reserve({ payer, id, microdollars: Math.max(DRAW_MICRODOLLARS, microdollars), atLeast: microdollars });
      if (got.ok) {
        openFunds(this.db, id, got.microdollars, Date.now());
        return null;
      }
      fundsSettled(this.db, id);
      return unpaid("allowance_exhausted", `${payer}, who pays for this organization, has too little left in their allowance for todospace`, { required_microdollars: microdollars, topup_url: got.topup_url });
    });
  }

  /** Settle the funds whose time has come. */
  settle(): Promise<void> {
    return this.alone(() => this.settleAll(false));
  }

  private async settleAll(every: boolean): Promise<void> {
    for (const { id, payer, spent } of fundsToSettle(this.db, Date.now(), every)) {
      try {
        await this.ledger().commit({ payer, id }, spent);
        fundsSettled(this.db, id);
      } catch (e) {
        console.error(`could not settle ${id}`, e);
        settleLater(this.db, id, Date.now());
      }
    }
  }
}
