import { OPERATIONS } from "@todospace/spec";
import type { Env } from "./env.ts";
import { createApp } from "./http.ts";
import { HANDLERS } from "./ops/index.ts";

export { OrgDO } from "./durable/organization.ts";
export { FaultsDO } from "./durable/faults.ts";
export { PayerDO } from "./durable/payer.ts";
export { ReplayCacheDO } from "./providers/dba.ts";

export const app = createApp({ operations: OPERATIONS, handlers: HANDLERS });

export default {
  fetch: (request, env, ctx) => app.fetch(request, env, ctx),
} satisfies ExportedHandler<Env>;
