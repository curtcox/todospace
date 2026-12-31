// An instance that goes by a name of its own at its issuer and its tally (NAMESPACE, from its instance file), as any
// but todospace.org must at the public ones: each gives a name to one site only.
import { createExecutionContext, env } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DISCOVERY_PATHS, NAMESPACE, SCOPES } from "@todospace/spec";
import { memoryStorage } from "../vendor/tally/index.js";
import type { Env } from "../src/env.ts";
import { app } from "../src/index.ts";
import { meterOf } from "../src/providers/tally.ts";
import { BASE, bearer } from "./dba-device.ts";

const OWN = "mytasks";
const named = { ...(env as unknown as Env), NAMESPACE: OWN };
const at = async (path: string, init: RequestInit = {}) => app.fetch(new Request(BASE + path, init), named, createExecutionContext());

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("an instance with a namespace of its own", () => {
  it("says it wherever it says what credentials are for, and nowhere the usual one", async () => {
    expect(await (await at("/v1/sign-in")).json()).toMatchObject({ audience: "todospace.test", namespace: OWN });
    const { audience } = (await (await at(DISCOVERY_PATHS.audience)).json()) as { audience: { namespace: string; catalog: { action: string }[]; connector: { default_actions: string[] } } };
    expect(audience.namespace).toBe(OWN);
    expect(audience.catalog.map((a) => a.action)).toEqual(SCOPES.map((scope) => `${OWN}:${scope}`));
    expect(audience.connector.default_actions).toContain(`${OWN}:work:ask`);
    for (const path of [DISCOVERY_PATHS.audience, DISCOVERY_PATHS.mcpResource, DISCOVERY_PATHS.openapi, DISCOVERY_PATHS.llms]) {
      const text = await (await at(path)).text();
      expect(text, path).toContain(`${OWN}:tasks:read`);
      expect(text, path).not.toMatch(new RegExp(`${NAMESPACE}:[a-z]`));
    }
  });

  it("takes credentials for its own actions, and none for another's", async () => {
    const mine = await bearer("ana", { grants: [{ actions: [`${OWN}:tasks:read`] }] });
    const other = await bearer("ana", { grants: [{ actions: [`${NAMESPACE}:*`] }] });
    expect(await (await at("/v1/me", { headers: mine.headers })).json()).toMatchObject({ scopes: ["tasks:read"] });
    expect(await (await at("/v1/me", { headers: other.headers })).json()).toMatchObject({ scopes: [] });
    const refused = await at("/v1/organizations/org_1/tasks", { method: "POST", headers: mine.headers, body: JSON.stringify({ tasks: [{ title: "x" }] }) });
    expect(await refused.json()).toMatchObject({ error: { code: "forbidden", reason: "missing_scope", scope: `${OWN}:tasks:report` } });
  });

  it("settles at tally as the service of that name", async () => {
    const settled: string[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const body = (await new Request(input, init).json()) as { account?: string; items?: { settlement_id: string; account: string; amount_microdollars: number }[] };
      const view = (account: string) => ({ account, held_microdollars: 9000, leased_microdollars: 9000, lease_expires_at: Date.now() + 86_400_000, withdrawal_pending: false });
      if (body.items === undefined) return Response.json(view(body.account ?? ""));
      settled.push(...body.items.map((i) => i.settlement_id));
      return Response.json({ results: body.items.map((i) => ({ status: 200, accepted_microdollars: i.amount_microdollars, rejected_microdollars: 0, ...view(i.account) })) });
    });
    const meter = meterOf(named, memoryStorage());
    await meter.reserve("acct_a", 1000, { id: "f1" });
    await meter.commit({ id: "f1", account: "acct_a" }, 1000);
    await meter.flush("acct_a");
    expect(settled).toEqual([expect.stringMatching(/^mytasks-/)]);
  });
});
