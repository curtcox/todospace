// Money (PLAN §10): who pays for an organization is kept in the directory; what it spends, and its
// budgets, in its own object.
import { PRICED_FOR, PRICES, keysOf } from "@todospace/spec";
import { changeOf } from "../directory/record.ts";
import { requireMemberRow } from "../directory/members.ts";
import { setPayer } from "../directory/organizations.ts";
import { ledgerOf } from "../providers/index.ts";
import { orgHandler } from "./org.ts";
import type { HandlerOf } from "./types.ts";

export const get_usage: HandlerOf<"get_usage"> = async (ctx, input) => {
  const usage = await orgHandler("get_usage")(ctx, input);
  const { env, principal } = ctx;
  // An allowance covers all an account pays for here, so it is told to nobody else.
  if (usage.payer !== principal.member) return usage;
  const allowance_microdollars = await ledgerOf(env)
    .allowance(usage.payer)
    .catch((e: unknown) => {
      console.warn("could not read an allowance", e);
      return null;
    });
  return { ...usage, allowance_microdollars };
};

export const set_budget: HandlerOf<"set_budget"> = async (ctx, input) => {
  if (input.principal !== undefined) await requireMemberRow(ctx.env.DB, input.organization, input.principal);
  return orgHandler("set_budget")(ctx, input);
};

export const get_prices: HandlerOf<"get_prices"> = async ({ env }) => ({
  operator: new URL(env.PUBLIC_URL).host,
  platform: PRICED_FOR,
  currency: "USD",
  unit: "microdollars",
  prices: keysOf(PRICES).map((sku) => {
    const { each, microdollars, read, written, cost, margin } = PRICES[sku];
    return { sku, each, microdollars, rows_read: read, rows_written: written, cost_microdollars: cost, margin };
  }),
});

/** Only the caller's own account: being an owner is no right to another's money. */
export const start_paying: HandlerOf<"start_paying"> = async (ctx, { organization }) => setPayer(ctx.env.DB, ctx.write, organization, ctx.principal.member, changeOf(ctx));

export const stop_paying: HandlerOf<"stop_paying"> = async (ctx, { organization }) => setPayer(ctx.env.DB, ctx.write, organization, null, changeOf(ctx));
