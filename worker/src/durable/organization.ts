// One Durable Object per organization (PLAN §6.1): the source of truth for its tasks, edges,
// leases, attempts, events, alerts and policies. Its writes are serialized, so two workers can
// never get the same task. The domain code it runs lives in worker/src/org/; only that folder's
// SQL reaches these tables (eslint: todospace/table-owner).
import { DurableObject } from "cloudflare:workers";
import type { OrgOperationName } from "@todospace/spec";
import { OrgDb, type OrgCall } from "../org/db.ts";
import { nextExpiry } from "../org/leases.ts";
import { answer, ensureOrganization, onAlarm, type OrgReply } from "../org/ops.ts";
import { migrate } from "../org/schema.ts";
import type { KeyedRequest } from "../replay.ts";

/** Thrown to roll a dry run's transaction back once its result is known. */
class DryRun {
  readonly reply: OrgReply;
  constructor(reply: OrgReply) {
    this.reply = reply;
  }
}

export class OrgDO extends DurableObject {
  private readonly db: OrgDb;

  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    super(ctx, env);
    this.db = new OrgDb(ctx.storage.sql);
    void ctx.blockConcurrencyWhile(async () => migrate(ctx.storage));
  }

  /** Long polls waiting for a change (see Waiting in worker/src/org/ops.ts). */
  private readonly waiters = new Set<() => void>();

  /**
   * Run one operation. An answer that may wait is held until a change, its recheck time or its
   * wait_s, and the operation run again each time, with the time then.
   */
  async run(name: OrgOperationName, call: OrgCall, input: unknown, dryRun: boolean, keyed: KeyedRequest | null = null): Promise<OrgReply> {
    let reply = this.runOnce(name, call, input, dryRun, keyed);
    const until = Date.now() + (reply.ok ? (reply.wait?.wait_s ?? 0) : 0) * 1000;
    while (reply.ok && reply.wait !== undefined && Date.now() < until) {
      await this.changeOrTimeout(Math.min(until - Date.now(), reply.wait.recheck_s * 1000));
      reply = this.runOnce(name, { ...call, now: Date.now() }, input, dryRun, keyed);
    }
    await this.schedule();
    return reply;
  }

  /** One transaction. A dry run's changes are rolled back, as are a refused call's unless it says to keep them; the reply is kept. */
  private runOnce(name: OrgOperationName, call: OrgCall, input: unknown, dryRun: boolean, keyed: KeyedRequest | null): OrgReply {
    let reply: OrgReply;
    try {
      reply = this.ctx.storage.transactionSync(() => {
        ensureOrganization(this.db, call);
        const r = answer(this.db, name, call, input, dryRun ? null : keyed);
        if (dryRun || (!r.ok && r.kept !== true)) throw new DryRun(r);
        return r;
      });
    } catch (e) {
      if (!(e instanceof DryRun)) throw e;
      reply = e.reply;
    }
    // A call that did something may have made work ready: waiting asks look again.
    if (reply.ok && !dryRun && reply.wait === undefined) this.wake();
    return reply;
  }

  private changeOrTimeout(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.waiters.delete(done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.waiters.add(done);
    });
  }

  private wake(): void {
    for (const done of [...this.waiters]) done();
  }

  /** Lease expiry (PLAN §5.0: time per lease runs on the object's alarm). */
  override async alarm(): Promise<void> {
    this.ctx.storage.transactionSync(() => onAlarm(this.db, Date.now()));
    this.wake();
    await this.schedule();
  }

  private async schedule(): Promise<void> {
    const at = nextExpiry(this.db);
    if (at === null) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(at);
  }
}
