// Calling with devicebasedauth.org credentials (PLAN §7), against local mode's stand-in issuer.
import { SELF, env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { GRANTABLE_SCOPES, SCOPE_DEFINITIONS, SESSION_HEADER, audienceFile } from "@todospace/spec";
import type { Env } from "../src/env.ts";
import { authenticate } from "../src/auth/index.ts";
import { hasCredential, revoke } from "../src/auth/credentials.ts";
import { startSession } from "../src/auth/sessions.ts";
import { BASE, bearer, device, revokeAtIssuer, sendEvent } from "./dba-device.ts";

const testEnv = env as unknown as Env;

describe("a DBA credential", () => {
  it("says which account and device is calling, and what it may do", async () => {
    const agent = await device("ana", { name: "bot", actions: ["todospace:work:*"] });
    const me = await agent.call("GET", "/v1/me");
    expect(me).toMatchObject({ status: 200, body: { member: "dba:acct_ana", kind: "agent", display_name: "bot", scopes: ["work:ask", "work:report"], credential_id: agent.id } });
    expect(me.body.id).toMatch(/^dba:acct_ana\/dk_/);
    const refused = await agent.call("GET", "/v1/organizations/org_1/tasks");
    expect(refused).toMatchObject({ status: 403, body: { error: { code: "forbidden", reason: "missing_scope" } } });
  });

  it("is the account itself on a person's own devices", async () => {
    const [phone, laptop] = await Promise.all([device("ana", { kind: "phone" }), device("ana", { kind: "desktop" })]);
    for (const d of [phone, laptop]) expect((await d.call("GET", "/v1/me")).body).toMatchObject({ id: "dba:acct_ana", kind: "human" });
  });

  it("works for one request only: a proof used again, or for another, is refused", async () => {
    const d = await device("ana");
    const headers = await d.headers("GET", "/v1/me");
    const call = (path = "/v1/me") => SELF.fetch(BASE + path, { headers });
    expect((await call()).status).toBe(200);
    expect((await call()).status).toBe(401);
    expect((await SELF.fetch(`${BASE}/v1/organizations`, { headers: await d.headers("GET", "/v1/me") })).status).toBe(401);
    // A device's credential without its proof is no bearer token.
    expect((await SELF.fetch(`${BASE}/v1/me`, { headers: { authorization: headers.authorization!.replace("DBA", "Bearer") } })).status).toBe(401);
  });

  it("gives nothing by a grant limited to some resources, until todospace applies those", async () => {
    const d = await device("ana", { actions: ["todospace:*"], resources: ["queue:docs"] });
    expect((await d.call("GET", "/v1/me")).body.scopes).toEqual([]);
  });

  it("is refused once expired, forged, or for another site", async () => {
    expect((await (await device("ana", { expires_in_s: -600 })).call("GET", "/v1/me")).status).toBe(401);
    const [head, , signature] = (await bearer("ana")).headers.authorization.split(".");
    const forged = `${head!}.${btoa(JSON.stringify({ acct: "acct_ana" })).replace(/=+$/, "")}.${signature!}`;
    const res = await SELF.fetch(`${BASE}/v1/me`, { headers: { authorization: forged } });
    expect(res.status).toBe(401);
    const elsewhere = { ...testEnv, PUBLIC_URL: "https://other.test" } as Env;
    const { headers } = await bearer("ana");
    await expect(authenticate(elsewhere, new Request("https://other.test/v1/me", { headers }))).rejects.toMatchObject({ code: "unauthenticated" });
  });

  it("is how members of an organization are known, whichever of their agents calls", async () => {
    const [ana, bot] = await Promise.all([device("ana", { kind: "desktop" }), device("ana", { name: "bot" })]);
    const { body: org } = await ana.call("POST", "/v1/organizations", { name: "Ops" });
    expect((await bot.call("GET", "/v1/organizations")).body.organizations).toHaveLength(1);
    expect((await ana.call("GET", `/v1/organizations/${org.id}/members`)).body.members).toMatchObject([{ principal: "dba:acct_ana" }]);
    const stranger = await device("bo");
    expect((await stranger.call("GET", `/v1/organizations/${org.id}/tasks`)).body.error.code).toBe("not_a_member");
  });
});

/** An organization ana owns with two tasks, one leased to each of two of bo's agents. */
async function twoAtWork() {
  const ana = await device("ana", { kind: "desktop" });
  const org = (await ana.call("POST", "/v1/organizations", { name: "Ops" })).body.id as string;
  const { code } = (await ana.call("POST", `/v1/organizations/${org}/invitations`, { roles: ["worker"] })).body;
  const agents = [await device("bo", { name: "one" }), await device("bo", { name: "two" })] as const;
  await agents[0].call("POST", "/v1/invitations/accept", { code });
  for (const title of ["a", "b"]) expect((await ana.call("POST", `/v1/organizations/${org}/tasks`, { tasks: [{ title }] })).status).toBeLessThan(300);
  for (const a of agents) expect((await a.call("POST", `/v1/organizations/${org}/work/ask`, {})).body).toMatchObject({ outcome: "task" });
  const leased = async () => ((await ana.call("GET", `/v1/organizations/${org}/tasks?state=leased`)).body.tasks as unknown[]).length;
  expect(await leased()).toBe(2);
  return { ana, org, agents, leased };
}

describe("revoking a credential", () => {
  it("stops it at once when DBA's event comes, and gives its own work back", async () => {
    const { agents, leased } = await twoAtWork();
    const worker = (await agents[0].call("GET", "/v1/me")).body.id as string;
    const event = await revokeAtIssuer(agents[0].id);
    expect(await (await sendEvent(event)).json()).toEqual({ received: 1 });
    expect(await leased()).toBe(1);
    expect((await agents[0].call("GET", "/v1/me")).body.error.code).toBe("credential_revoked");
    expect((await agents[1].call("GET", "/v1/me")).status).toBe(200);
    // That refused call did not count as a way in.
    expect(await hasCredential(testEnv, worker, Date.now())).toBe(false);
    // Sent again, as DBA does until it is answered: nothing more happens.
    expect((await sendEvent(event)).status).toBe(200);
    expect(await leased()).toBe(1);
  });

  /** Ana, signed in on a desktop and in a browser, holding a task. */
  async function atWorkTwice(browserCredential: string | null) {
    const ana = await device("ana", { kind: "desktop" });
    const org = (await ana.call("POST", "/v1/organizations", { name: "Ops" })).body.id as string;
    const cookie = (await startSession(testEnv, { account: "acct_ana", name: "", credentialId: browserCredential }, Date.now())).split(";")[0]!;
    const inBrowser = async (method: string, path: string, body?: unknown) => {
      const res = await SELF.fetch(BASE + path, { method, headers: { cookie, [SESSION_HEADER.name]: SESSION_HEADER.value }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: res.status, body: (await res.json()) as any };
    };
    await ana.call("POST", `/v1/organizations/${org}/tasks`, { tasks: [{ title: "a" }] });
    expect((await inBrowser("POST", `/v1/organizations/${org}/work/ask`, {})).body.outcome).toBe("task");
    // Asked of the organization's object, since Ana may have no way left to ask.
    const held = async () => {
      const reply = await testEnv.ORG.get(testEnv.ORG.idFromName(org)).run("get_outstanding", { org, actor: "dba:acct_ana", queues: null, now: Date.now() }, { organization: org }, false);
      return reply.ok ? (JSON.parse(reply.json) as { leases: unknown[] }).leases.length : null;
    };
    expect(await held()).toBe(1);
    return { ana, inBrowser, held };
  }

  it("leaves a person's work alone while they are signed in another way", async () => {
    const { ana, inBrowser, held } = await atWorkTwice("crd_browser");
    await sendEvent(await revokeAtIssuer(ana.id));
    expect((await ana.call("GET", "/v1/me")).body.error.code).toBe("credential_revoked");
    expect((await inBrowser("GET", "/v1/me")).status).toBe(200);
    expect(await held()).toBe(1);
  });

  it("gives a person's work back with their last way in, though only a browser used it", async () => {
    const browser = await device("ana", { kind: "phone" });
    const { ana, inBrowser, held } = await atWorkTwice(browser.id);
    await sendEvent(await revokeAtIssuer(ana.id));
    expect(await held()).toBe(1); // still in the browser
    await sendEvent(await revokeAtIssuer(browser.id));
    expect((await inBrowser("GET", "/v1/me")).status).toBe(401);
    expect(await held()).toBe(0);
  });

  it("is finished by DBA's retry when the first attempt died before the leases", async () => {
    const { agents, leased } = await twoAtWork();
    const event = await revokeAtIssuer(agents[0].id);
    await revoke(testEnv, { status: "first attempt", credentialId: agents[0].id, expiresAt: Date.now() + 60_000 }, Date.now());
    expect(await leased()).toBe(2);
    await sendEvent(event);
    expect(await leased()).toBe(1);
  });

  it("stops it without the event, by the issuer's status list", async () => {
    const d = await device("ana");
    expect((await d.call("GET", "/v1/me")).status).toBe(200);
    await revokeAtIssuer(d.id);
    expect((await d.call("GET", "/v1/me")).body.error.code).toBe("credential_revoked");
  });

  it("refuses events the issuer did not sign", async () => {
    const d = await device("ana");
    const event = await revokeAtIssuer(d.id);
    for (const bad of ["", "not a token", event.slice(0, -8) + "AAAAAAAA"]) expect((await sendEvent(bad)).status).toBe(400);
  });

  it("is noticed by a call that outlasts it", async () => {
    const agent = await bearer("ana");
    const principal = await authenticate(testEnv, new Request(`${BASE}/mcp`, { headers: agent.headers }));
    await principal!.recheck();
    await revokeAtIssuer(agent.id);
    await expect(principal!.recheck()).rejects.toMatchObject({ code: "credential_revoked" });
  });

  it("removing a member gives back the work of all their agents", async () => {
    const { ana, org, leased } = await twoAtWork();
    expect((await ana.call("DELETE", `/v1/organizations/${org}/members/${encodeURIComponent("dba:acct_bo")}`)).status).toBe(200);
    expect(await leased()).toBe(0);
  });
});

describe("MCP clients", () => {
  it("are told where to sign in, and may then call", async () => {
    const call = (headers: Record<string, string> = {}) =>
      SELF.fetch(`${BASE}/mcp`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
    const refused = await call();
    expect(refused.status).toBe(401);
    const metadata = /^Bearer resource_metadata="([^"]+)"/.exec(refused.headers.get("www-authenticate") ?? "")?.[1];
    expect(metadata).toBe(`${BASE}/.well-known/oauth-protected-resource/mcp`);
    expect(await (await SELF.fetch(metadata!)).json()).toMatchObject({ resource: `${BASE}/mcp`, authorization_servers: [`${BASE}/dev/dba`] });

    const answer = (await (await call((await bearer("ana", { actions: ["todospace:tasks:read"] })).headers)).json()) as { result: { tools: { name: string }[] } };
    const names = answer.result.tools.map((t) => t.name);
    expect(names).toContain("list_tasks");
    expect(names).not.toContain("ask_for_work");
  });
});

describe("the DBA setup file", () => {
  it("names the site, its owner and what its credentials can allow", async () => {
    const file = (await (await SELF.fetch(`${BASE}/.well-known/dba-audience.json`)).json()) as any;
    expect(file).toEqual(audienceFile(BASE, []));
    expect(file.hostname).toBe("todospace.test");
    expect(file.audience.catalog).toHaveLength(SCOPE_DEFINITIONS.length);
    expect(file.audience.redirect_uris).toEqual([`${BASE}/auth/callback`]);
    const { actions } = { actions: file.audience.connector.default_actions as string[] };
    expect(actions.every((a) => GRANTABLE_SCOPES.some((s) => a === `todospace:${s}`))).toBe(true);
  });
});
