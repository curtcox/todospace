// Handlers for operations on one organization: each forwards to that organization's Durable
// Object, which runs it in one transaction (worker/src/org/ops.ts). The runner has already
// authenticated, checked the scope and validated the input.
import { DEFAULT_QUEUE, ORGANIZATION_FIELD, isRecord, parseJson, type InputOf, type OrgOperationName, type ReplyOf, type Sku } from "@todospace/spec";
import { NO_WORK, type WorkLimits } from "../analysis/capabilities.ts";
import type { Principal } from "../auth/principal.ts";
import { organizationsAwaited } from "../analysis/outside.ts";
import { readableTo, requireAccess } from "../directory/access.ts";
import type { Env } from "../env.ts";
import { ApiError } from "../errors.ts";
import type { OrgCall, Payment } from "../org/db.ts";
import type { Workers } from "../org/leases.ts";
import type { OrgRefusal } from "../org/ops.ts";
import type { ErasedHandler, Handler, OpCtx } from "./types.ts";
import { nextChange, runWaiting, type Watch } from "./waiting.ts";

/** Who is calling the organization, what they may do there, and when, as its object is told. */
export function callOf({ principal, access, approved, now }: Pick<OpCtx<Principal>, "principal" | "access" | "approved" | "now">, org: string): OrgCall {
  if (access === null) throw new Error(`a call to ${org} came without the runner's word on what its caller may do there`);
  const { queues, capabilities, others, payment } = access;
  return { org, actor: principal.id, person: principal.kind === "human", member: principal.member, credential: principal.credentialId, queues, capabilities, others, outsider: payment.outsider === true, approved, payment, now };
}

/** The Durable Object that is this organization. */
export const objectOf = (env: Env, org: string) => env.ORG.get(env.ORG.idFromName(org));

/** An organization's latest change, once there is one to tell of (nextChange). Null too for a caller who may no longer read there. */
export async function changesIn(env: Env, org: string, principal: Principal, watch: Watch): Promise<number | null> {
  const access = await requireAccess(env.DB, org, principal, { scope: "tasks:read" }).catch((e: unknown) => {
    if (e instanceof ApiError && e.status < 500) return null;
    throw e;
  });
  return access && nextChange(objectOf(env, org), principal.id, access.payment, watch);
}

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

/** Tell an organization that a worker's credential was revoked. Told of again until it is kept, as the issuer sends its event again. */
export const noteRevoked = (env: Env, call: OrgCall, credential: string, worker: string): Promise<void> => objectOf(env, call.org).noteRevoked(call, credential, worker);

/** Have an organization's object see to erasing it then, if it is deleted by that time. */
export const eraseLater = (ctx: OpCtx<Principal>, org: string, at: number): Promise<void> => objectOf(ctx.env, org).eraseLater(callOf(ctx, org), at);

/** Tell an organization's object whether anyone may see it, and if so when to make the page they read (null: only members may). */
export const show = (ctx: OpCtx<Principal>, org: string, at: number | null): Promise<void> => objectOf(ctx.env, org).show(callOf(ctx, org), at);

const refusedBy = ({ error }: OrgRefusal): ApiError => {
  const detail = parseJson(error.detail_json);
  return new ApiError(error.code, error.message, isRecord(detail) ? detail : {});
};

/**
 * Do something for an organization that costs the instance something, charged to whoever pays there.
 * It is charged for first, so that it is not done unpaid (unless it is to be even so), and the
 * charge taken back if there was no answer.
 */
export async function charged<T>(env: Env, org: string, payment: Payment, sku: Sku, evenUnpaid: boolean, what: () => Promise<T>): Promise<T> {
  const refused = await objectOf(env, org).charge(payment, sku);
  if (refused !== null && !evenUnpaid) throw refusedBy(refused);
  try {
    return await what();
  } catch (e) {
    if (refused === null && e instanceof ApiError && e.code === "unavailable") await objectOf(env, org).refund(payment, sku);
    throw e;
  }
}

/** Have the organization the input names run an operation. Answers its reply as the object sent it, as JSON. */
async function forward(name: OrgOperationName, ctx: OpCtx<Principal>, input: { organization: string }): Promise<string> {
  const org = input.organization;
  const reads = await readableTo(ctx.env.DB, ctx.principal, organizationsAwaited(input, org));
  const run = (approved: boolean) =>
    runWaiting(objectOf(ctx.env, org), { name, call: { ...callOf({ ...ctx, approved }, org), reads }, input, dryRun: ctx.dryRun, keyed: ctx.keyed }, async () => {
      const access = await ctx.standing();
      return access && callOf({ ...ctx, access, approved, now: Date.now() }, org);
    });
  let reply = await run(ctx.approved);
  // Only the organization knows which queues need an approval. It has changed nothing yet.
  if (!reply.ok && !ctx.approved && reply.error.code === "step_up_required") {
    const about = parseJson(reply.error.detail_json);
    await ctx.approve(isRecord(about) && typeof about.queue === "string" ? about.queue : DEFAULT_QUEUE);
    reply = await run(true);
  }
  if (!reply.ok) throw refusedBy(reply);
  return reply.json;
}

/** For the Worker's own handlers, which add something to what the organization does. */
export const orgHandler =
  <N extends OrgOperationName>(name: N): Handler<InputOf<N> & { organization: string }, OpCtx<Principal>, ReplyOf<N>> =>
  async (ctx, input) =>
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the object ran ORG_HANDLERS[name], which is typed to answer ReplyOf<N> (worker/src/org/ops.ts); RPC keeps only its JSON
    JSON.parse(await forward(name, ctx, input)) as ReplyOf<N>;

const namesOne = (input: unknown): input is { organization: string } => isRecord(input) && typeof input[ORGANIZATION_FIELD] === "string";

/** For an operation passed on as it is. The runner has checked that there is a principal, and an organization in the input. */
export const forwarded =
  (name: OrgOperationName): ErasedHandler =>
  async ({ principal, ...ctx }, input) => {
    if (principal === null || !namesOne(input)) throw new Error(`${name} came to no organization, or from nobody`);
    return JSON.parse(await forward(name, { ...ctx, principal }, input));
  };
