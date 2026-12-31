// One Durable Object per organization (PLAN §6.1): the source of truth for its tasks, edges,
// leases, attempts, events, alerts and policies. Its writes are serialized, so two workers can
// never get the same task. The domain code it runs lives in worker/src/org/; only that folder's
// SQL reaches these tables (eslint: todospace/table-owner).
import { DurableObject } from "cloudflare:workers";
import { OPERATION_BY_NAME, HOUR_MS, MINUTE_MS, environmentDefinition, isRecord, parseJson, type ErrorCode, type OrgOperationName, type Sku, type TaskState, type TryAgainReason } from "@todospace/spec";
import type { WorkLimits } from "../analysis/capabilities.ts";
import { eraseDeleted } from "../directory/deletion.ts";
import { payerOf } from "../directory/organizations.ts";
import { keepPage, standingOf } from "../directory/public.ts";
import type { Env } from "../env.ts";
import { ApiError, toApiError } from "../errors.ts";
import { couldNot } from "../faults.ts";
import type { Look, OrgObject, Waiter } from "../objects.ts";
import { OrgDb, TASKS_A_MINUTE, type OrgCall, type Payment } from "../org/db.ts";
import { contentKey, notePublished, type ContentKey } from "../org/content.ts";
import { noteRevoked } from "../org/facts.ts";
import { isAmong, revokeLeases, type Workers } from "../org/leases.ts";
import { eraseAt, nextErasure } from "../org/erase.ts";
import { watchSoon } from "../org/alerts.ts";
import { wakeSoon } from "../org/waking.ts";
import { answer, asSystem, ensureOrganization, nextAlarm, onAlarm, organizationId, refusal, type OrgRefusal, type OrgReply } from "../org/ops.ts";
import { migrate } from "../org/schema.ts";
import { chargeFor, refund } from "../org/money/charging.ts";
import { FundsShort } from "../org/money/funds.ts";
import { forgetRent, nextRent, oweForAlarm, oweForPage, oweRent } from "../org/money/owing.ts";
import { lookAgain, looked, looksDue, nextLook, statesOf } from "../org/outside.ts";
import { makePage, nextPage, pageAt, pageSoon, show } from "../org/public.ts";
import { lastChange } from "../org/views.ts";
import { alertsPage } from "../links.ts";
import { contentOf, ledgerOf, messagingOf } from "../providers/index.ts";
import type { KeyedRequest } from "../replay.ts";
import { unseal } from "../sealed.ts";
import { statesElsewhere } from "./elsewhere.ts";
import { Funds } from "./funds.ts";
import { Messenger, type Post } from "./messenger.ts";
import { publishSnapshot } from "./snapshots.ts";

/** Asks one caller may have waiting at once, and streams. */
export const HELD_PER_CALLER = 10;
/** When to try again to make the page anyone may read. */
const PAGE_AGAIN_MS = 5 * MINUTE_MS;
/** How long after a wait last looked in it is taken to be over. */
const LATE_MS = 5000;

/** Refusals for want of money, or of an answer about it. */
const UNPAID: ReadonlySet<ErrorCode> = new Set(["payment_required", "unavailable"]);

/** A call being run, which may take time to pay for. */
interface Running {
  actor: string;
  /** Set when the caller may no longer work here: the call is refused. */
  over: boolean;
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
  private readonly messenger: Messenger;
  private readonly post: Post;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.db = new OrgDb(ctx.storage.sql, environmentDefinition(env.ENVIRONMENT).limits ? TASKS_A_MINUTE : Infinity);
    this.funds = new Funds(this.db, () => ledgerOf(env), (what) => {
      ctx.storage.transactionSync(what);
    }, (e) => {
      couldNot(env, ctx, "settle what was spent", e);
    });
    this.post = {
      messaging: () => messagingOf(env),
      unseal: (sealed) => unseal(env, organizationId(this.db), sealed),
      isPaidFor: async () => (await payerOf(env.DB, organizationId(this.db))) !== null,
      click: alertsPage(env),
      transaction: (what) => {
        this.transact(what);
      },
    };
    this.messenger = new Messenger(this.db, this.post);
    void ctx.blockConcurrencyWhile(async () => migrate(ctx.storage));
  }

  private readonly running = new Set<Running>();
  /** The waits looking in, by id, and until when each is taken to be there. */
  private readonly waiters = new Map<string, { caller: string; until: number }>();
  /** Of this time in memory: when the object is started again, whoever waits looks again. */
  private readonly started = crypto.randomUUID();
  /** How often work may have become ready, or someone lost their place, since. */
  private readied = 0;
  /** The latest change, once someone has asked for it; null when there may have been one since. */
  private latest: number | null = null;

  /**
   * Run one operation. An answer that may wait says what to look for, and the Worker waits
   * (worker/src/ops/waiting.ts): held here, a call would be billed for as long as it lasts.
   */
  async run(name: OrgOperationName, call: OrgCall, input: unknown, dryRun: boolean, keyed: KeyedRequest | null = null, waiter?: { id: string; last: boolean }): Promise<OrgReply> {
    const running: Running = { actor: call.actor, over: false };
    // As it was before: whatever changes while this is paid for is looked for again.
    const ready = this.ready();
    // Listed from the start: drawing funds takes time, and the caller may lose their place meanwhile.
    this.running.add(running);
    try {
      const reply = await this.paid(running, name, call, input, dryRun, keyed);
      if (waiter === undefined) return reply;
      if (waiter.last || !reply.ok || reply.wait === undefined || reply.wait.wait_s === 0) {
        this.waiters.delete(waiter.id);
        return reply;
      }
      if (this.joins({ id: waiter.id, caller: call.actor })) return { ...reply, wait: { ...reply.wait, ready } };
      // One more than a caller may have waiting is answered now, and told to slow down.
      return { ok: true, json: tooMany(reply.json) };
    } finally {
      this.running.delete(running);
      await this.schedule();
    }
  }

  async look(waiter: Waiter): Promise<Look | null> {
    return this.joins(waiter) ? { ready: this.ready(), change: this.latestChange() } : null;
  }

  private ready(): string {
    return `${this.started} ${String(this.readied)}`;
  }

  /** Count a wait among its caller's, unless they have too many. */
  private joins({ id, caller }: Waiter): boolean {
    const now = Date.now();
    for (const [other, { until }] of this.waiters) if (until <= now) this.waiters.delete(other);
    if (!this.waiters.has(id) && [...this.waiters.values()].filter((w) => w.caller === caller).length >= HELD_PER_CALLER) return false;
    this.waiters.set(id, { caller, until: now + LATE_MS });
    return true;
  }

  /** Run it, drawing funds from the payer when it costs more than there are here. */
  private async paid(running: Running, name: OrgOperationName, call: OrgCall, input: unknown, asDryRun: boolean, keyed: KeyedRequest | null): Promise<OrgReply> {
    const { charge, readOnly } = OPERATION_BY_NAME.get(name) ?? {};
    // A read is the same dry or not, and costs the same.
    const dryRun = asDryRun && readOnly !== true;
    const { payment, ...free } = call;
    // What a dry run would do costs nothing.
    if (dryRun) return this.runOnce(name, free, input, dryRun, keyed);
    if (payment === undefined || charge === undefined) return this.runOnce(name, call, input, dryRun, keyed);
    const refused = await this.drawing(() => {
      if (running.over) return refusal(new ApiError("conflict", "what you may do here changed while this call was being paid for: make it again", { reason: "access_changed" }));
      return this.runOnce(name, call, input, dryRun, keyed);
    });
    return !refused.ok && charge.evenUnpaid === true && UNPAID.has(refused.error.code) && !running.over ? this.runOnce(name, free, input, dryRun, keyed) : refused;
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
        if (this.db.changing) {
          watchSoon(this.db, Date.now());
          pageSoon(this.db, Date.now());
        }
        if (this.db.readying) wakeSoon(this.db, Date.now());
        return answered;
      });
      kept = true;
      return result;
    } finally {
      const { changed, readied } = this.db.settle(kept);
      if (readied) this.readied += 1;
      if (changed) this.latest = null;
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
   * A worker may now work only within the allowed limits (on nothing, when removed or without the
   * role): take back its other leases, and end its calls still being paid for, which were let in before and would
   * otherwise be given a task they no longer may have.
   */
  async revokeWorker(call: OrgCall, whose: Workers, allowed: WorkLimits): Promise<void> {
    for (const r of this.running) if (isAmong(whose, r.actor)) r.over = true;
    this.transact(() => {
      ensureOrganization(this.db, call);
      revokeLeases(this.db, call, whose, allowed);
    });
    // Whoever waits is checked again when they look, so the worker's own waits end though nothing became ready.
    this.readied += 1;
    await this.schedule();
  }

  async noteRevoked(call: OrgCall, credential: string, worker: string): Promise<void> {
    this.transact(() => {
      ensureOrganization(this.db, call);
      noteRevoked(this.db, call, credential, worker);
      watchSoon(this.db, Date.now());
    });
    await this.schedule();
  }

  async statesOf(tasks: readonly string[]): Promise<Record<string, TaskState>> {
    return statesOf(this.db, tasks);
  }

  async contentStore(): Promise<ContentKey | null> {
    return contentKey(this.db);
  }

  async notePublished(call: OrgCall, cid: string, bytes: number): Promise<void> {
    this.transact(() => {
      notePublished(this.db, call, cid, bytes);
    });
    await this.schedule();
  }

  private latestChange(): number {
    return (this.latest ??= lastChange(this.db));
  }

  async eraseLater(call: OrgCall, at: number): Promise<void> {
    this.transact(() => {
      ensureOrganization(this.db, call);
      eraseAt(this.db, at);
    });
    await this.schedule();
  }

  async show(call: OrgCall, at: number | null): Promise<void> {
    this.transact(() => {
      ensureOrganization(this.db, call);
      show(this.db, at, Date.now());
    });
    await this.schedule();
  }

  /** See whether what tasks wait for in other organizations is done. */
  private async lookElsewhere(): Promise<void> {
    const now = Date.now();
    try {
      const found = await statesElsewhere(this.env, looksDue(this.db, now));
      this.transact(() => {
        for (const { look, state } of found) looked(this.db, asSystem(this.db, now), look, state);
        oweForAlarm(this.db, []);
      });
    } catch (e) {
      // Asked again before long: the runtime gives up on an alarm that keeps failing.
      couldNot(this.env, this.ctx, "look at another organization's tasks", e);
      lookAgain(this.db, now);
    }
  }

  /** Make the page anyone may read, and keep it where they do. None while nobody pays; the next change asks again. */
  private async page(): Promise<void> {
    const now = Date.now();
    const id = organizationId(this.db);
    try {
      const { payer, shown } = await standingOf(this.env.DB, id);
      if (payer === null || !shown) {
        this.transact(() => {
          if (shown) pageAt(this.db, null);
          else show(this.db, null, now);
        });
        return;
      }
      const page = this.transact(() => {
        const made = makePage(this.db, now);
        oweForPage(this.db);
        return made;
      });
      await keepPage(this.env.DB, id, page, now);
    } catch (e) {
      // Asked again before long: the runtime gives up on an alarm that keeps failing.
      couldNot(this.env, this.ctx, "make a public page", e);
      pageAt(this.db, now + PAGE_AGAIN_MS);
    }
  }

  /**
   * Erase the organization if it is time to, and the directory says that it was deleted and not brought
   * back: first what the directory has, then all that is here. Cut short between the two, it is done
   * again, and finds the directory has none of it. Answers whether nothing is left.
   */
  private async eraseIfDue(): Promise<boolean> {
    const now = Date.now();
    if ((nextErasure(this.db) ?? Infinity) > now) return false;
    try {
      const { erased, at } = await eraseDeleted(this.env.DB, organizationId(this.db), now);
      if (erased) {
        await this.ctx.storage.deleteAlarm();
        await this.ctx.storage.deleteAll();
        return true;
      }
      eraseAt(this.db, at);
    } catch (e) {
      // Asked again before long: the runtime gives up on an alarm that keeps failing.
      couldNot(this.env, this.ctx, "see to erasing an organization", e);
      eraseAt(this.db, now + HOUR_MS);
    }
    return false;
  }

  /** Lease expiry, settling funds, looking for what is wrong (PLAN §5.0: both run on the object's alarm), looking at other organizations' tasks, telling people of it, waking idle workers, publishing an audit snapshot, making the page anyone may read, and erasing what was deleted. */
  override async alarm(): Promise<void> {
    if (nextErasure(this.db) !== null) await this.funds.settle();
    if (await this.eraseIfDue()) return;
    if ((nextLook(this.db) ?? Infinity) <= Date.now()) await this.lookElsewhere();
    this.transact(() => onAlarm(this.db, Date.now()));
    await this.messenger.run();
    await publishSnapshot(this.db, { ...this.post, content: () => contentOf(this.env) });
    await this.funds.settle();
    if ((nextRent(this.db) ?? Infinity) <= Date.now()) await this.collectRent();
    if ((nextPage(this.db) ?? Infinity) <= Date.now()) await this.page();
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
