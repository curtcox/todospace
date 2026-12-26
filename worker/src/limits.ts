// How much one caller or organization may do (PLAN §11), so that one cannot spend what serves the
// rest. Two kinds: calls in a minute, counted by Cloudflare's rate limiter (near enough: each of
// its locations counts for itself), at the rates in worker/wrangler.jsonc; and how much may pile up.
// Local mode has none of these, nor a limit on new tasks: its fuzz and load runs are one caller.
import { environmentDefinition } from "@todospace/spec";
import type { Principal } from "./auth/principal.ts";
import type { Env } from "./env.ts";
import { ApiError } from "./errors.ts";

/** What may pile up. */
const QUOTAS = {
  /** Organizations one account has made. */
  organizations: 50,
  /** Invitations open at once in an organization. */
  invitations: 200,
} as const;

const applies = (env: Env): boolean => environmentDefinition(env.ENVIRONMENT).limits;

/** Rates are for a minute (`period` in worker/wrangler.jsonc). */
const PERIOD_S = 60;

async function count(env: Env, limiter: RateLimit, who: string): Promise<void> {
  // Instances in one account share the counters, so each counts under its own address.
  if (!applies(env) || (await limiter.limit({ key: `${env.PUBLIC_URL} ${who}` })).success) return;
  throw new ApiError("rate_limited", `too many calls by ${who}: try again in a minute`, { retry_after_s: PERIOD_S });
}

/** Count a request by a caller, on any surface. Throws rate_limited when there were too many. */
export const countCaller = (env: Env, principal: Principal): Promise<void> => count(env, env.CALLER_RATE, principal.id);

/** Count a call to an organization, whoever makes it: those by people who are no members apart, so that they cannot use up what members have. */
export const countOrganization = (env: Env, organization: string, outsider: boolean): Promise<void> => count(env, env.ORGANIZATION_RATE, outsider ? `those who are no members of ${organization}` : organization);

/** Count a request by a visitor, whom nobody is known to be, by the address it comes from. */
export const countVisitor = (env: Env, req: Request | null): Promise<void> => count(env, env.VISITOR_RATE, `visitors from ${req?.headers.get("cf-connecting-ip") ?? "an unknown address"}`);

/** Refuse one more of something there may be only so many of. `have` is asked only where quotas apply. */
export async function requireRoom(env: Env, what: keyof typeof QUOTAS, have: () => Promise<number>): Promise<void> {
  const limit = QUOTAS[what];
  if (applies(env) && (await have()) >= limit) throw new ApiError("conflict", `there may be at most ${String(limit)} ${what} here`, { reason: "quota_reached", limit });
}
