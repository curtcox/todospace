// One Durable Object per organization (PLAN §6.1): the source of truth for its tasks, edges,
// leases, attempts, events, alerts and policies. Its writes are serialized, so two workers can
// never get the same task. The domain code it runs lives in worker/src/org/; only that folder's
// SQL reaches these tables (eslint: todospace/table-owner).
import { DurableObject } from "cloudflare:workers";
import { OPERATION_BY_NAME, PRICE_UNITS, environmentDefinition, isRecord, parseJson, type ErrorCode, type OrgOperationName, type Sku, type TryAgainReason } from "@todospace/spec";
import type { WorkLimits } from "../analysis/capabilities.ts";
import { payerOf } from "../directory.ts";
import type { Env } from "../env.ts";
import { ApiError, toApiError } from "../errors.ts";
import type { OrgObject } from "../objects.ts";
import { OrgDb, TASKS_A_MINUTE, type OrgCall, type Payment } from "../org/db.ts";
import { isAmong, revokeLeases, type Workers } from "../org/leases.ts";
import { watchSoon } from "../org/alerts.ts";
import { answer, ensureOrganization, nextAlarm, onAlarm, organizationId, refusal, type OrgRefusal, type OrgReply } from "../org/ops.ts";
import { migrate } from "../org/schema.ts";
import { FundsShort, chargeFor, forgetRent, nextRent, oweRent, refund } from "../org/spending.ts";
import { lastChange } from "../org/views.ts";
import { ledgerOf } from "../providers/index.ts";
import type { KeyedRequest } from "../replay.ts";
import { Funds } from "./funds.ts";

/** Calls and streams one caller may have waiting here at once. */
export const HELD_PER_CALLER = 10;

/** Refusals for want of money, or of an answer about it. */
const UNPAID: ReadonlySet<ErrorCode> = new Set(["payment_required", "unavailable"]);

/** A call held until something changes (see Waiting in worker/src/org/ops.ts). */
interface LongPoll {
  actor: string;
  /** Set when the caller may no longer work here: the call answers with what it has. */
  over: boolean;
  /** Ends its current wait. */
  wake: () => void;
}

/** Thrown to roll a dry run's transaction back once its result is known. */
class DryRun {
  readonly reply: OrgReply;
  constructor(reply: OrgReply) {
    this.reply = reply;
  }
}

export class OrgDO extends DurableObject<Env> implements OrgObject {
  private readonly db: OrgDb;
  private readonly funds: Funds;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.db = new OrgDb(ctx.storage.sql, environmentDefinition(env.ENVIRONMENT).limits ? TASKS_A_MINUTE : Infinity);
    this.funds = new Funds(this.db, () => ledgerOf(env), (what) => {
      ctx.storage.transactionSync(what);
    });
    void ctx.blockConcurrencyWhile(async () => migrate(ctx.storage));
  }

  private readonly polls = new Set<LongPoll>();
  /** Calls to changes() waiting for one. */
  private readonly watchers = new Map<() => void, string>();
  /** The latest change, once someone has asked for it; null when there may have been one since. */
  private latest: number | null = null;

  /**
   * Run one operation. An answer that may wait is held until a change, its recheck time or its
   * wait_s, and the operation run again each time, with the time then.
   */
  async run(name: OrgOperationName, call: OrgCall, input: unknown, dryRun: boolean, keyed: KeyedRequest | null = null): Promise<OrgReply> {
    const poll: LongPoll = { actor: call.actor, over: false, wake: () => undefined };
    const once = (now: number, waited?: number) => this.paid(poll, name, { ...call, now, ...(waited === undefined ? {} : { waited }) }, input, dryRun, keyed);
    // Listed from the start: drawing funds takes time, and the caller may lose their place meanwhile.
    this.polls.add(poll);
    try {
      const reply = await once(call.now);
      // A dry run says what would be answered now: holding costs, and it is not charged.
      return dryRun ? reply : await this.held(poll, reply, once);
    } finally {
      this.polls.delete(poll);
      await this.schedule();
    }
  }

  private async held(poll: LongPoll, first: OrgReply, once: (now: number, waited: number) => Promise<OrgReply>): Promise<OrgReply> {
    let reply = first;
    const since = Date.now();
    let charged = 0;
    const until = since + (reply.ok ? (reply.wait?.wait_s ?? 0) : 0) * 1000;
    // One more than a caller may have waiting is answered now, and told to slow down.
    if (reply.ok && Date.now() < until && [...this.polls].filter((p) => p.actor === poll.actor).length > HELD_PER_CALLER) return { ...reply, json: tooMany(reply.json) };
    while (reply.ok && reply.wait !== undefined && Date.now() < until) {
      await changeOrTimeout(poll, Math.min(until - Date.now(), reply.wait.recheck_s * 1000));
      if (poll.over) break;
      const waited = waitedUnits(Date.now() - since);
      reply = await once(Date.now(), waited - charged);
      charged = waited;
    }
    return reply;
  }

  /** Run it, drawing funds from the payer when it costs more than there are here. */
  private async paid(poll: LongPoll, name: OrgOperationName, call: OrgCall, input: unknown, asDryRun: boolean, keyed: KeyedRequest | null): Promise<OrgReply> {
    const { charge, readOnly } = OPERATION_BY_NAME.get(name) ?? {};
    // A read is the same dry or not, and costs the same.
    const dryRun = asDryRun && readOnly !== true;
    const { payment, ...free } = call;
    // What a dry run would do costs nothing.
    if (dryRun) return this.runOnce(name, free, input, dryRun, keyed);
    if (payment === undefined || charge === undefined) return this.runOnce(name, call, input, dryRun, keyed);
    const refused = await this.drawing(() => {
      if (poll.over) return refusal(new ApiError("conflict", "what you may do here changed while this call was being paid for: make it again", { reason: "access_changed" }));
      return this.runOnce(name, call, input, dryRun, keyed);
    });
    return !refused.ok && charge.evenUnpaid === true && UNPAID.has(refused.error.code) && !poll.over ? this.runOnce(name, free, input, dryRun, keyed) : refused;
  }

  /** Do what charges, drawing funds and doing it again if there are too few. Answers why not if the payer cannot pay. */
  private async drawing<T>(act: () => T): Promise<T | OrgRefusal> {
    for (;;) {
      try {
        return act();
      } catch (e) {
        if (!(e instanceof FundsShort)) throw e;
        const refused = await this.funds.draw(e).catch(toApiError);
        if (refused !== null) return refusal(refused);
      }
    }
  }

  async charge(payment: Payment, sku: Sku, units = 1): Promise<OrgRefusal | null> {
    try {
      return await this.drawing(() => {
        try {
          this.ctx.storage.transactionSync(() => {
            chargeFor(this.db, payment, [[sku, units]], Date.now());
          });
          return null;
        } catch (e) {
          if (e instanceof ApiError) return refusal(e);
          throw e;
        }
      });
    } finally {
      await this.schedule();
    }
  }

  async refund(payment: Payment, sku: Sku): Promise<void> {
    this.ctx.storage.transactionSync(() => {
      refund(this.db, payment, sku, Date.now());
    });
  }

  /** One transaction on the tables. If it is kept, asks it may have readied work for look again, and those watching hear of a change. */
  private transact<T>(change: () => T): T {
    let kept = false;
    try {
      const result = this.ctx.storage.transactionSync(() => {
        this.db.begin();
        const answered = change();
        if (this.db.changing) watchSoon(this.db, Date.now());
        return answered;
      });
      kept = true;
      return result;
    } finally {
      const { changed, readied } = this.db.settle(kept);
      if (readied) this.wakePolls();
      if (changed) this.wakeWatchers();
    }
  }

  /** Run an operation in a transaction. A dry run's changes are rolled back, as are a refused call's unless it says to keep them; the reply is kept. */
  private runOnce(name: OrgOperationName, call: OrgCall, input: unknown, dryRun: boolean, keyed: KeyedRequest | null): OrgReply {
    try {
      return this.transact(() => {
        ensureOrganization(this.db, call);
        const r = answer(this.db, name, call, input, dryRun ? null : keyed);
        if (dryRun || (!r.ok && r.kept !== true)) throw new DryRun(r);
        return r;
      });
    } catch (e) {
      if (e instanceof DryRun) return e.reply;
      throw e;
    }
  }

  /**
   * The organization's latest change (its last event but for heartbeats, which come and go all
   * day), once it is after `since` or wait_ms has passed. Null for a caller with too many waiting, or
   * when the wait cannot be paid for.
   */
  async changes(caller: string, since: number, wait_ms: number, payment: Payment): Promise<number | null> {
    const from = Date.now();
    const at = await this.changed(caller, since, wait_ms);
    const waited = waitedUnits(Date.now() - from);
    return waited > 0 && (await this.charge(payment, "waiting", waited)) !== null ? null : at;
  }

  private async changed(caller: string, since: number, wait_ms: number): Promise<number | null> {
    if ([...this.watchers.values()].filter((w) => w === caller).length >= HELD_PER_CALLER) return null;
    const until = Date.now() + wait_ms;
    for (;;) {
      const at = this.latestChange();
      const left = until - Date.now();
      if (at > since || left <= 0) return at;
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          this.watchers.delete(done);
          resolve();
        };
        const timer = setTimeout(done, left);
        this.watchers.set(done, caller);
      });
    }
  }

  /**
   * A worker may now work only within the allowed limits (on nothing, when removed or without the
   * role): take back its other leases, and end the long polls it has open, which were let in before and would
   * otherwise be given a task they no longer may have.
   */
  async revokeWorker(call: OrgCall, whose: Workers, allowed: WorkLimits): Promise<void> {
    for (const p of this.polls) if (isAmong(whose, p.actor)) p.over = true;
    this.transact(() => {
      ensureOrganization(this.db, call);
      revokeLeases(this.db, call, whose, allowed);
    });
    // Every poll, since the worker's own must end though nothing became ready.
    this.wakePolls();
    await this.schedule();
  }

  private latestChange(): number {
    return (this.latest ??= lastChange(this.db));
  }

  /** There is a change for watchers to look for. */
  private wakeWatchers(): void {
    this.latest = null;
    for (const wake of this.watchers.keys()) wake();
  }

  /** Waiting asks look again. */
  private wakePolls(): void {
    for (const p of this.polls) p.wake();
  }

  /** Lease expiry, settling funds, and looking for what is wrong (PLAN §5.0: both run on the object's alarm). */
  override async alarm(): Promise<void> {
    this.transact(() => onAlarm(this.db, Date.now()));
    await this.funds.settle();
    if ((nextRent(this.db) ?? Infinity) <= Date.now()) await this.collectRent();
    await this.schedule();
  }

  /** Charge for what was kept, and what the alarm has done. What the payer cannot pay stays owed, and is charged when funds are next drawn. */
  private async collectRent(): Promise<void> {
    const payer = await payerOf(this.env.DB, organizationId(this.db));
    const due = this.ctx.storage.transactionSync(() => {
      if (payer !== null) return oweRent(this.db, Date.now());
      forgetRent(this.db);
      return false;
    });
    if (payer === null || !due) return;
    const refused = await this.funds.collect(payer).catch(toApiError);
    if (refused !== null) console.warn(`what is owed was not charged: ${refused.message}`);
  }

  /**
   * An alarm no later than the next thing it is for. Writing it is billed, so one that is early enough
   * stays: when it runs with nothing due (the lease was extended or ended), it sets the next.
   */
  private async schedule(): Promise<void> {
    const at = nextAlarm(this.db);
    if (at === null) return;
    const set = await this.ctx.storage.getAlarm();
    if (set === null || set > at) await this.ctx.storage.setAlarm(at);
  }
}

/** An answer that would have waited, saying why it did not. */
const tooMany = (json: string): string => {
  const reply = parseJson(json);
  return JSON.stringify(isRecord(reply) ? { ...reply, reason: "rate_limited" satisfies TryAgainReason } : reply);
};

/** Units of waiting in so long. */
const waitedUnits = (ms: number): number => Math.ceil(ms / (PRICE_UNITS.waiting_s * 1000));

/** Hold a poll until it is woken or the time passes. */
function changeOrTimeout(poll: LongPoll, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(done, ms);
    poll.wake = done;
  });
}
