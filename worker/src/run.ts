// The operation runner: the one path every call takes, whatever the surface (REST now, MCP next).
// Authentication result in, then scope check, dry run, validation, idempotency and the handler.
import { qualify, validate, type Operation } from "@todospace/spec";
import { holds, type Principal } from "./auth/principal.ts";
import type { Env } from "./env.ts";
import { ApiError } from "./errors.ts";
import { checkKey, replay, requestHash, type IdempotencyStore } from "./idempotency.ts";
import type { Handler, OpCtx, Via } from "./ops/types.ts";

export interface RunOptions {
  env: Env;
  principal: Principal | null;
  via: Via;
  req: Request | null;
  /** Coerce strings into the declared types (query strings). */
  coerce: boolean;
  idempotencyKey: string | null;
  idempotency: IdempotencyStore;
  now?: number;
}

const truthy = (v: unknown): boolean => v === true || v === "1" || v === "true";

export async function runOperation(op: Operation, handler: Handler, raw: Record<string, unknown>, o: RunOptions): Promise<unknown> {
  const now = o.now ?? Date.now();
  const principal = o.principal;
  if (!principal && !op.public) throw new ApiError("unauthenticated", `${op.name} needs a credential`, { reason: "no_credential" });
  if (principal && op.scope && !holds(principal, op.scope)) {
    throw new ApiError("forbidden", `${op.name} needs ${qualify(op.scope)}, which this credential does not hold`, { reason: "missing_scope", scope: qualify(op.scope) });
  }

  const input = { ...raw };
  let dryRun = false;
  if ("dry_run" in input) {
    dryRun = truthy(input.dry_run);
    delete input.dry_run;
  }
  if (dryRun && !op.dryRun && !op.readOnly) throw new ApiError("bad_request", `${op.name} does not support dry_run`, { reason: "dry_run_unsupported" });

  const v = validate(op.input, input, { coerce: o.coerce });
  if (v.problems.length) {
    throw new ApiError("validation_failed", v.problems.map((p) => `${p.path} ${p.message}`).join("; "), { problems: v.problems });
  }
  const value = v.value as Record<string, unknown>;

  const key = o.idempotencyKey;
  const keyed = key !== null && !op.readOnly && !dryRun && principal !== null;
  let hash = "";
  if (keyed) {
    checkKey(key);
    hash = await requestHash(op.name, value);
    const prior = await replay(o.idempotency, principal.id, key, op.name, hash, now);
    if (prior) return prior.response;
  }

  const ctx: OpCtx = { env: o.env, principal, now, dryRun, via: o.via, req: o.req };
  const result = await handler(ctx, value);

  if (keyed) await o.idempotency.put(principal.id, key, { operation: op.name, requestHash: hash, response: result }, now);
  return result;
}
