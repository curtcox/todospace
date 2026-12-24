// Handlers for operations on one organization: each forwards to that organization's Durable
// Object, which runs it in one transaction (worker/src/org/ops.ts). The runner has already
// authenticated, checked the scope and validated the input.
import { DEFAULT_QUEUE, isRecord, parseJson, type InputOf, type OrgOperationName, type ReplyOf } from "@todospace/spec";
import { NO_WORK, type WorkLimits } from "../analysis/capabilities.ts";
import type { Principal } from "../auth/principal.ts";
import type { Env } from "../env.ts";
import { ApiError } from "../errors.ts";
import type { OrgCall } from "../org/db.ts";
import type { Workers } from "../org/leases.ts";
import type { Handler, OpCtx } from "./types.ts";

/** Who is calling the organization, and when, as its object is told. */
const callOf = ({ principal, queues, capabilities, others, approved, now }: OpCtx<Principal>, org: string): OrgCall => ({ org, actor: principal.id, credential: principal.credentialId, queues, capabilities, others, approved, now });

/** The Durable Object that is this organization. */
const objectOf = (env: Env, org: string) => env.ORG.get(env.ORG.idFromName(org));

/** An organization's latest change, waiting up to wait_ms for one after `since`; null when the caller has too many calls waiting. For callers whose membership has been checked. */
export const changesIn = (env: Env, org: string, caller: string, since: number, wait_ms: number): Promise<number | null> => objectOf(env, org).changes(caller, since, wait_ms);

/**
 * Take back the leases of those who may no longer work in the organization, or only within
 * some limits: every lease outside those. They are refused
 * from now on already, so a failure here is logged rather than answered: the leases lapse when
 * they expire.
 */
export async function revokeWorker(env: Env, call: OrgCall, whose: Workers, allowed: WorkLimits = NO_WORK): Promise<void> {
  try {
    await objectOf(env, call.org).revokeWorker(call, whose, allowed);
  } catch (e) {
    console.error(`could not take back leases in ${call.org} from`, whose, e);
  }
}

/** The same for a member and all their agents, on behalf of the caller. */
export const revokeMember = (ctx: OpCtx<Principal>, org: string, member: string, allowed: WorkLimits = NO_WORK): Promise<void> =>
  revokeWorker(ctx.env, callOf(ctx, org), { member }, allowed);

/** Checked where it is used: each table entry must match its own operation's handler type. */
export function orgHandler<N extends OrgOperationName>(name: N): Handler<InputOf<N> & { organization: string }, OpCtx<Principal>, ReplyOf<N>> {
  return async (ctx, input) => {
    const org = input.organization;
    const run = (approved: boolean) => objectOf(ctx.env, org).run(name, callOf({ ...ctx, approved }, org), input, ctx.dryRun, ctx.keyed);
    let reply = await run(ctx.approved);
    // Only the organization knows which queues need an approval. It has changed nothing yet.
    if (!reply.ok && !ctx.approved && reply.error.code === "step_up_required") {
      const about = parseJson(reply.error.detail_json);
      await ctx.approve(isRecord(about) && typeof about.queue === "string" ? about.queue : DEFAULT_QUEUE);
      reply = await run(true);
    }
    if (!reply.ok) {
      const detail: unknown = JSON.parse(reply.error.detail_json);
      throw new ApiError(reply.error.code, reply.error.message, isRecord(detail) ? detail : {});
    }
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the object ran ORG_HANDLERS[name], which is typed to answer ReplyOf<N> (worker/src/org/ops.ts); RPC keeps only its JSON
    return JSON.parse(reply.json) as ReplyOf<N>;
  };
}
