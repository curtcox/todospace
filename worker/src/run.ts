// The operation runner: the one path every call takes, whatever the surface (REST or MCP).
// Authentication result in, then scope check, dry run, validation, idempotency, the handler, and a
// check of its reply.
import { LEASE_FIELD, ORGANIZATION_FIELD, RESERVED_SCHEMA, acceptsDryRun, acceptsIdempotencyKey, isRecord, problemsText, qualify, validate, type Operation, type SchemaProblem } from "@todospace/spec";
import { NO_LIMITS } from "./analysis/capabilities.ts";
import { withoutSecrets } from "./analysis/secrets.ts";
import { holds, type Principal } from "./auth/principal.ts";
import { requireMember } from "./directory.ts";
import type { Env } from "./env.ts";
import { ApiError, noCredential } from "./errors.ts";
import { checkKey, keyedWrite, plainWrite, replay, requestHash, type Write } from "./idempotency.ts";
import { countOrganization } from "./limits.ts";
import type { ErasedHandler, Via } from "./ops/types.ts";
import type { KeyedRequest } from "./replay.ts";

export interface RunOptions {
  env: Env;
  principal: Principal | null;
  via: Via;
  req: Request | null;
  /** The reserved parameters (spec/src/wire.ts) as the surface received them, apart from the input. */
  reserved: Record<string, unknown>;
  idempotencyKey: string | null;
  /** Made by the server itself, to put right an earlier call: not counted against the organization's rate. */
  uncounted?: boolean;
  now?: number;
}

function refuseProblems(problems: SchemaProblem[]): void {
  if (problems.length) throw new ApiError("validation_failed", problemsText(problems), { problems });
}

/**
 * The input with no credentials in its text (PLAN §11), for operations that keep it. Reporting work
 * is refused; a call on a lease goes on with them removed, since refusing it could lose finished work.
 */
function safeText(op: Operation, input: unknown): unknown {
  if (op.runsIn !== "organization" || op.readOnly === true) return input;
  const { value, found } = withoutSecrets(input);
  if (found.length && op.input.properties?.[LEASE_FIELD] === undefined) {
    const problems = found.map((f) => ({ path: f.path, message: `looks like it holds a secret (${f.kind}): everyone in the organization could read it` }));
    throw new ApiError("validation_failed", problemsText(problems), { reason: "contains_secret", problems });
  }
  return value;
}

/** The organization an operation's input names, if its schema has that field. */
function organizationOf(op: Operation, value: unknown): string | null {
  if (op.input.properties?.[ORGANIZATION_FIELD] === undefined || !isRecord(value)) return null;
  const org = value[ORGANIZATION_FIELD];
  return typeof org === "string" ? org : null;
}

/**
 * A reply its schema does not allow is the server's mistake, not the caller's: it is never sent,
 * in any environment, so clients can rely on the published schemas. A Response (restOnly
 * operations) carries its own content.
 */
function checkReply(op: Operation, result: unknown): void {
  if (result instanceof Response) return;
  const { problems } = validate(op.reply, result);
  if (problems.length) {
    throw new ApiError("internal", `${op.name} produced a reply its schema does not allow`, { reason: "reply_invalid", problems });
  }
}

export async function runOperation(op: Operation, handler: ErasedHandler, raw: Record<string, unknown>, o: RunOptions): Promise<unknown> {
  const now = o.now ?? Date.now();
  const principal = o.principal;
  if (!principal && !op.public) throw noCredential(op.name);
  if (principal && op.scope && !holds(principal, op.scope)) {
    throw new ApiError("forbidden", `${op.name} needs ${qualify(op.scope)}, which this credential does not hold`, { reason: "missing_scope", scope: qualify(op.scope) });
  }

  const r = validate(RESERVED_SCHEMA, o.reserved);
  refuseProblems(r.problems);
  const dryRun = r.value.dry_run === true;
  if (dryRun && !acceptsDryRun(op)) throw new ApiError("bad_request", `${op.name} does not support dry_run`, { reason: "dry_run_unsupported" });

  const v = validate(op.input, raw);
  refuseProblems(v.problems);
  const value = safeText(op, v.value);

  // An operation naming an organization is open only to its members (PLAN §1, rule 4).
  const organization = organizationOf(op, value);
  const { queues, capabilities, others } = organization !== null && principal ? await requireMember(o.env.DB, organization, principal, op.scope, op.forOthers) : { ...NO_LIMITS, others: false };
  if (organization !== null && o.uncounted !== true) await countOrganization(o.env, organization);

  const key = o.idempotencyKey;
  // A malformed key is refused even where it would not be used (a dry run), so a client finds out.
  if (key !== null && acceptsIdempotencyKey(op)) checkKey(key);
  const keyed = key !== null && acceptsIdempotencyKey(op) && !dryRun ? { key, hash: await requestHash(op.name, value) } : null;
  const ctx = { env: o.env, principal, queues, capabilities, others, now, dryRun, via: o.via, req: o.req };
  // The reply to a keyed write is kept by whoever makes the write, in its transaction: an
  // organization's object, or ctx.write for the Worker's own operations.
  const result =
    keyed === null || principal === null || op.runsIn === "organization"
      ? await handler({ ...ctx, keyed, write: plainWrite(o.env.DB) }, value)
      : await runKeyed(op, principal, keyed, o.env.DB, now, (write) => handler({ ...ctx, keyed, write }, value));
  checkReply(op, result);
  return result;
}

/** Run a keyed write the Worker makes: once, however often and however close together it is asked. */
async function runKeyed(op: Operation, principal: Principal, keyed: KeyedRequest, db: D1Database, now: number, handle: (write: Write) => Promise<unknown>): Promise<unknown> {
  const first = () => replay(db, principal.id, op.name, keyed, now);
  const prior = await first();
  if (prior) return prior.response;
  const reply = { kept: false };
  const inner = keyedWrite(db, principal.id, op.name, keyed, now);
  let result: unknown;
  try {
    result = await handle(async (statements, body) => (reply.kept = await inner(statements, body)));
  } catch (e) {
    // An identical request at the same moment may have made the write first: this one gets its reply.
    const winner = await first();
    if (winner) return winner.response;
    throw e;
  }
  if (!reply.kept) throw new Error(`${op.name} answered an Idempotency-Key without ctx.write, so a retry would run it again`);
  return result;
}
