// Handlers for operations on one organization: each forwards to that organization's Durable
// Object, which runs it in one transaction (worker/src/org/ops.ts). The runner has already
// authenticated, checked the scope and validated the input.
import { isRecord, type InputOf, type OrgOperationName } from "@todospace/spec";
import type { Principal } from "../auth/principal.ts";
import { ApiError } from "../errors.ts";
import type { Handler, OpCtx } from "./types.ts";

/** Checked where it is used: each table entry must match its own operation's handler type. */
export function orgHandler<N extends OrgOperationName>(name: N): Handler<InputOf<N> & { organization: string }, OpCtx<Principal>> {
  return async (ctx, input) => {
    const org = input.organization;
    const stub = ctx.env.ORG.get(ctx.env.ORG.idFromName(org));
    const reply = await stub.run(name, { org, actor: ctx.principal.id, now: ctx.now }, input, ctx.dryRun);
    if (!reply.ok) {
      const detail: unknown = JSON.parse(reply.error.detail_json);
      throw new ApiError(reply.error.code, reply.error.message, isRecord(detail) ? detail : {});
    }
    const value: unknown = JSON.parse(reply.json);
    return value;
  };
}
