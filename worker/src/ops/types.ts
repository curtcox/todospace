import type { Env } from "../env.ts";
import type { Principal } from "../auth/principal.ts";

export const VIAS = ["rest", "mcp"] as const;
export type Via = (typeof VIAS)[number];

/** What a handler receives besides its validated input. */
export interface OpCtx {
  env: Env;
  /** Null only for public operations called anonymously. */
  principal: Principal | null;
  now: number;
  dryRun: boolean;
  via: Via;
  req: Request | null;
}

export type Handler = (ctx: OpCtx, input: Record<string, unknown>) => Promise<unknown>;
