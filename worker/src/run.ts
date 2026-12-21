// The operation runner: the one path every call takes, whatever the surface (REST now, MCP next).
// Authentication result in, then scope check, dry run, validation, idempotency, the handler, and a
// check of its reply.
import { ORGANIZATION_FIELD, RESERVED_SCHEMA, acceptsDryRun, acceptsIdempotencyKey, isRecord, qualify, validate, type Operation, type SchemaProblem } from "@todospace/spec";
import { holds, type Principal } from "./auth/principal.ts";
import { requireMember } from "./directory.ts";
import type { Env } from "./env.ts";
import { ApiError } from "./errors.ts";
import { checkKey, replay, requestHash, type IdempotencyStore } from "./idempotency.ts";
import type { ErasedHandler, OpCtx, Via } from "./ops/types.ts";

export interface RunOptions {
  env: Env;
  principal: Principal | null;
  via: Via;
  req: Request | null;
  /** The reserved parameters (spec/src/wire.ts) as the surface received them, apart from the input. */
  reserved: Record<string, unknown>;
  idempotencyKey: string | null;
  idempotency: IdempotencyStore;
  now?: number;
}

function refuseProblems(problems: SchemaProblem[]): void {
  if (problems.length) throw new ApiError("validation_failed", problems.map((p) => `${p.path} ${p.message}`).join("; "), { problems });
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
  if (!principal && !op.public) throw new ApiError("unauthenticated", `${op.name} needs a credential`, { reason: "no_credential" });
  if (principal && op.scope && !holds(principal, op.scope)) {
    throw new ApiError("forbidden", `${op.name} needs ${qualify(op.scope)}, which this credential does not hold`, { reason: "missing_scope", scope: qualify(op.scope) });
  }

  const r = validate(RESERVED_SCHEMA, o.reserved);
  refuseProblems(r.problems);
  const dryRun = r.value.dry_run === true;
  if (dryRun && !acceptsDryRun(op)) throw new ApiError("bad_request", `${op.name} does not support dry_run`, { reason: "dry_run_unsupported" });

  const v = validate(op.input, raw);
  refuseProblems(v.problems);
  const value = v.value;

  // An operation naming an organization is open only to its members (PLAN §1, rule 4).
  const organization = organizationOf(op, value);
  if (organization !== null && principal) await requireMember(o.env.DB, organization, principal, op.scope);

  const key = o.idempotencyKey;
  // A malformed key is refused even where it would not be used (a dry run), so a client finds out.
  if (key !== null && acceptsIdempotencyKey(op)) checkKey(key);
  const keyed = key !== null && acceptsIdempotencyKey(op) && !dryRun && principal !== null;
  const hash = keyed ? await requestHash(op.name, value) : "";
  // An organization's object keeps its own replies, in the transaction that does the write.
  const keptByOrganization = op.runsIn === "organization";
  const keptHere = keyed && !keptByOrganization;
  if (keptHere) {
    const prior = await replay(o.idempotency, principal.id, key, op.name, hash, now);
    if (prior) return prior.response;
  }

  const ctx: OpCtx = { env: o.env, principal, now, dryRun, keyed: keyed && keptByOrganization ? { key, hash } : null, via: o.via, req: o.req };
  const result = await handler(ctx, value);
  checkReply(op, result);

  if (keptHere) await o.idempotency.put(principal.id, key, { operation: op.name, requestHash: hash, response: result }, now);
  return result;
}
