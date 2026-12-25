// Who pays, what it costs, and what was spent.
import { MONTH, PRINCIPAL_ID } from "../fields.ts";
import { SKUS } from "../prices.ts";
import { type Infer, s } from "../schema.ts";
import { count } from "./shared.ts";

const microdollars = s.int({ minimum: 0 });
const budget = s.nullable(microdollars, { description: "The most it may spend in a calendar month (UTC), in micro-dollars; null for no limit" });
/** Who pays for an organization (PLAN §10): a member with an allowance for todospace in tally. */
export const payer = s.nullable(PRINCIPAL_ID, { description: "Who pays; null for nobody, so what costs anything is refused" });
export const PAYER_REPLY = s.obj({ payer });

/** One limit on spending: the organization's, or a member's. */
export const BUDGET_VIEW = s.obj({ principal: s.nullable(PRINCIPAL_ID, { description: "The member it is for; null for the organization's" }), monthly_microdollars: budget });

/** get_prices (PRINCIPLES §4.2.4). */
export const PRICES_REPLY = s.obj({
  operator: s.str({ description: "Whose prices they are: this instance's address" }),
  platform: s.str({ description: "What it runs on, whose own prices these are worked out from" }),
  currency: s.enum(["USD"]),
  unit: s.enum(["microdollars"]),
  prices: s.arr(
    s.obj({
      sku: s.enum(SKUS),
      each: s.str({ description: "What one is charged for" }),
      microdollars,
      rows_read: s.int({ minimum: 0, description: "Rows of the organization's tables one covers reading; more are charged as more_read" }),
      rows_written: s.int({ minimum: 0, description: "Rows one covers writing; more are charged as more_written" }),
      cost_microdollars: s.num({ minimum: 0, description: "The most it is reckoned to cost to provide" }),
      margin: s.num({ description: "What is left, as a part of what is kept of the price after refunds" }),
    }),
  ),
});

/** get_usage: what a month's calls came to. */
export const USAGE_REPLY = s.obj({
  payer,
  allowance_microdollars: s.nullable(microdollars, { description: "What is left of the payer's allowance, as they alone are told; null for anyone else, or if it has no limit or cannot be read now" }),
  month: MONTH,
  spent_microdollars: microdollars,
  monthly_microdollars: budget,
  members: s.arr(s.obj({ principal: PRINCIPAL_ID, spent_microdollars: microdollars, monthly_microdollars: budget }), { description: "Those who spent or have a budget, most spent first. An agent's calls are its account's" }),
  by_sku: s.arr(s.obj({ sku: s.enum(SKUS), units: count, spent_microdollars: microdollars })),
  prices: s.arr(s.obj({ sku: s.enum(SKUS), microdollars, each: s.str({ description: "What one is charged for" }) })),
});
export type Usage = Infer<typeof USAGE_REPLY>;
