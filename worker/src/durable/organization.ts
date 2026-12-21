// One Durable Object per organization (PLAN §6.1): the source of truth for its tasks, edges,
// leases, attempts, events, alerts and policies. Its writes are serialized, so two workers can
// never get the same task. The domain code it runs lives in worker/src/org/; only that folder's
// SQL reaches these tables (eslint: todospace/table-owner).
import { DurableObject } from "cloudflare:workers";
import type { OrgOperationName } from "@todospace/spec";
import { OrgDb, type OrgCall } from "../org/db.ts";
import { nextExpiry } from "../org/leases.ts";
import { dispatch, ensureOrganization, onAlarm, toReply, type OrgReply } from "../org/ops.ts";
import { migrate } from "../org/schema.ts";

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

  /** Run one operation in one transaction. A dry run's changes are rolled back; its reply is kept. */
  async run(name: OrgOperationName, call: OrgCall, input: unknown, dryRun: boolean): Promise<OrgReply> {
    let reply: OrgReply;
    try {
      reply = this.ctx.storage.transactionSync(() => {
        ensureOrganization(this.db, call);
        const r = toReply(() => dispatch(this.db, name, call, input));
        // A refused call changes nothing either.
        if (dryRun || !r.ok) throw new DryRun(r);
        return r;
      });
    } catch (e) {
      if (!(e instanceof DryRun)) throw e;
      reply = e.reply;
    }
    await this.schedule();
    return reply;
  }

  /** Lease expiry (PLAN §5.0: time per lease runs on the object's alarm). */
  override async alarm(): Promise<void> {
    this.ctx.storage.transactionSync(() => onAlarm(this.db, Date.now()));
    await this.schedule();
  }

  private async schedule(): Promise<void> {
    const at = nextExpiry(this.db);
    if (at === null) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(at);
  }
}
