// Money (PLAN §10). One area of the operation list (spec/src/operations.ts).
import { MONTH, PRINCIPAL_ID } from "../fields.ts";
import { BUDGET_VIEW, PAYER_REPLY, PRICES_REPLY, USAGE_REPLY } from "../replies.ts";
import { s } from "../schema.ts";
import { op, organization, FREE } from "./shared.ts";

const PAYER_PATH = "/v1/organizations/{organization}/payer";

export const MONEY_OPERATIONS = [
  op({
    name: "get_prices",
    method: "GET",
    path: "/v1/prices",
    summary: "What calls cost on this instance, with what each price covers, the most it costs to provide and the margin left",
    scope: null,
    public: true,
    input: s.obj({}),
    reply: PRICES_REPLY,
    tags: ["billing"],
    readOnly: true,
  }),
  op({
    name: "get_usage",
    method: "GET",
    path: "/v1/organizations/{organization}/usage",
    summary: "What the organization spent in a month, by member and by what it was for, with its payer, budgets and prices",
    scope: "billing:read",
    input: s.obj({ organization, "month?": MONTH }),
    reply: USAGE_REPLY,
    links: { set_budget: {}, start_paying: {} },
    runsIn: "organization",
    free: FREE.money,
    tags: ["billing"],
    readOnly: true,
  }),
  op({
    name: "set_budget",
    method: "PUT",
    path: "/v1/organizations/{organization}/budget",
    summary: "Limit what the organization, or one member and their agents, may spend in a calendar month (UTC). Past it, what costs anything is refused until the next, but for finished work",
    scope: "admin:billing",
    input: s.obj({
      organization,
      "principal?": { ...PRINCIPAL_ID, description: "The member to limit; left out, the organization" },
      "monthly_microdollars?": s.int({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER, description: "In micro-dollars, a million to the US dollar; left out, no limit" }),
    }),
    reply: BUDGET_VIEW,
    links: { get_usage: {} },
    repeatable: true,
    runsIn: "organization",
    free: FREE.money,
    tags: ["billing"],
  }),
  op({
    name: "start_paying",
    method: "PUT",
    path: PAYER_PATH,
    summary: "Pay for the organization from your own account's allowance for todospace in tally, in place of whoever does now. Nobody can make another account pay",
    scope: "admin:billing",
    input: s.obj({ organization }),
    reply: PAYER_REPLY,
    links: { stop_paying: {} },
    repeatable: true,
    free: FREE.money,
    tags: ["billing"],
  }),
  op({
    name: "stop_paying",
    method: "DELETE",
    path: PAYER_PATH,
    summary: "Leave the organization with nobody paying: what costs anything is refused until an owner calls start_paying",
    scope: "admin:billing",
    input: s.obj({ organization }),
    reply: PAYER_REPLY,
    repeatable: true,
    free: FREE.money,
    tags: ["billing"],
  }),
] as const;
