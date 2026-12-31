// Uses of a credential that take more than holding it (PLAN §7, step-up): owners' changes, queues
// where finishing needs an approval, and grants only the issuer can decide.
import { SELF, env } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import { SCOPE_DEFINITIONS, SESSION_HEADER, audienceFile } from "@todospace/spec";
import type { Env } from "../src/env.ts";
import { authenticate } from "../src/auth/index.ts";
import { FRESH_MS, startSession } from "../src/auth/sessions.ts";
import { BASE, answerApproval, bearer, device, ownerDevice, OWNER_GRANTS } from "./dba-device.ts";

const testEnv = env as unknown as Env;
const STEP_UP = { step_up: true };

/** An organization ana owns, with a path in it, and ana's device whose calls wait for the owner. */
async function owned() {
  const ana = await ownerDevice("ana");
  const org = (await ana.call("POST", "/v1/organizations", { name: "Ops" })).body.id as string;
  return { ana, org, at: (path: string) => `/v1/organizations/${org}/${path}`, asking: await device("ana", { kind: "desktop", grants: OWNER_GRANTS }) };
}

const PENDING = { code: "step_up_required", reason: "approval_pending", retry_after_s: 5 };

describe("an owner's change, from a device", () => {
  it("waits for an approval, which is for that call and for once", async () => {
    const { asking, at } = await owned();
    const pause = () => asking.call("PUT", at("pause"), { reason: "Audit" });
    const first = await pause();
    expect(first).toMatchObject({ status: 403, body: { error: PENDING } });
    expect(first.headers.get("retry-after")).toBe("5");
    // Asked again, it is the same approval that is waited for.
    expect((await pause()).body.error.approve_url).toBe(first.body.error.approve_url);
    await answerApproval(first.body.error);
    // Not for another call,
    const other = await asking.call("PUT", at("pause"), { reason: "Other" });
    expect(other.body.error).toMatchObject(PENDING);
    expect(other.body.error.approve_url).not.toBe(first.body.error.approve_url);
    expect((await pause()).body).toMatchObject({ paused: { reason: "Audit" } });
    // nor for the same one twice.
    expect((await pause()).body.error).toMatchObject(PENDING);
  });

  it("is refused when that is the answer, and changes nothing", async () => {
    const { asking, at } = await owned();
    await answerApproval((await asking.call("PUT", at("pause"), {})).body.error, "deny");
    expect((await asking.call("PUT", at("pause"), {})).body.error).toMatchObject({ code: "forbidden", reason: "gate_denied" });
    expect((await asking.call("GET", at("outstanding"))).body.paused).toBeNull();
  });

  it("is refused to a grant that names nobody to approve it, though it may read and try a dry run", async () => {
    const { at } = await owned();
    const free = await device("ana", { actions: ["todospace:*"] });
    expect((await free.call("POST", at("invitations"), { roles: ["owner"] })).body.error).toMatchObject({ code: "forbidden", reason: "approval_not_asked_for" });
    expect((await free.call("GET", at("invitations"))).body).toEqual({ invitations: [] });
    expect((await free.call("GET", at("members"))).status).toBe(200);
    expect((await free.call("PUT", `${at("queues/docs")}?dry_run=true`, {})).body).toMatchObject({ queue: "docs" });
  });

  it("answers a retry with the same key without another approval", async () => {
    const { asking, at } = await owned();
    const invite = async () => {
      const path = at("invitations");
      const res = await SELF.fetch(BASE + path, { method: "POST", headers: { ...(await asking.headers("POST", path)), "idempotency-key": "k1" }, body: JSON.stringify({ roles: ["worker"] }) });
      return (await res.json()) as any;
    };
    await answerApproval((await invite()).error);
    const made = await invite();
    expect(made.code).toMatch(/^inv/);
    expect(await invite()).toEqual(made);
  });

  it("waits the same way for an MCP client, whichever request asks", async () => {
    const { org } = await owned();
    const client = await bearer("ana", { grants: OWNER_GRANTS });
    const pause = async (id: number) => (await client.call("POST", "/mcp", { jsonrpc: "2.0", id, method: "tools/call", params: { name: "pause_organization", arguments: { organization: org } } })).body.result;
    const { error } = JSON.parse((await pause(1)).content[0].text) as any;
    expect(error).toMatchObject(PENDING);
    await answerApproval(error);
    expect((await pause(2)).structuredContent).toMatchObject({ paused: { by: expect.stringContaining("acct_ana") as string } });
  });
});

describe("an owner's change, in a browser", () => {
  const signedInAt = async (ms: number) => {
    const cookie = (await startSession(testEnv, { account: "acct_ana", name: "", credentialId: null }, ms)).split(";")[0]!;
    return async (method: string, path: string, body?: unknown) =>
      (await (await SELF.fetch(BASE + path, { method, headers: { cookie, [SESSION_HEADER.name]: SESSION_HEADER.value }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })).json()) as any;
  };

  it("needs someone who signed in just now", async () => {
    const { at } = await owned();
    const [stale, fresh] = [await signedInAt(Date.now() - FRESH_MS), await signedInAt(Date.now() - FRESH_MS + 60_000)];
    expect((await stale("PUT", at("pause"), {})).error).toEqual({ code: "step_up_required", reason: "sign_in_again", sign_in: "/auth/signin", message: expect.any(String) as string });
    expect((await stale("GET", at("members"))).members).toHaveLength(1);
    expect(await fresh("PUT", at("pause"), {})).toMatchObject({ paused: {} });
  });
});

describe("a queue where finishing needs an approval", () => {
  /** A task in it, leased to a device of ana's with these grants; and asking to finish it. */
  async function leasedTo(grants: unknown[]) {
    const { ana, org, at } = await owned();
    expect((await ana.call("PUT", at("queues/deploy"), { needs_approval: true })).body).toMatchObject({ needs_approval: true });
    await ana.call("PUT", at("queues/docs"), {});
    // Described again, it still does.
    expect((await ana.call("PUT", at("queues/deploy"), { description: "Live" })).body).toMatchObject({ description: "Live", needs_approval: true });
    const task = (await ana.call("POST", at("tasks"), { tasks: [{ title: "Ship", queue: "deploy" }] })).body.created[0].id as string;
    const bot = await device("ana", { grants: JSON.parse(JSON.stringify(grants).replaceAll("ORG", org)) as unknown[] });
    const { lease } = (await bot.call("POST", at("work/ask"), {})).body;
    const report = (outcome: object) => bot.call("POST", at(`leases/${lease.id}/report`), { fence: lease.fence, ...outcome });
    return { ana, at, bot, task, report };
  }
  const GATED = [{ actions: ["todospace:work:*"], resources: ["org:ORG/*"] }, { actions: ["todospace:work:report"], resources: ["queue:ORG/deploy"], require: STEP_UP }];

  it("keeps the task leased until someone approves the report", async () => {
    const { ana, at, task, report } = await leasedTo(GATED);
    const waiting = (await report({ outcome: "done" })).body.error;
    expect(waiting).toMatchObject(PENDING);
    expect(await (await SELF.fetch(waiting.approve_url)).text()).toMatch(/acct_ana asks to use todospace:work:report on queue:org_\w+\/deploy/);
    expect((await ana.call("GET", at(`tasks/${task}`))).body.state).toBe("leased");
    expect((await report({ outcome: "decomposed", parts: [{ title: "a" }] })).body.error).toMatchObject(PENDING);
    await answerApproval(waiting);
    expect((await report({ outcome: "done" })).body).toMatchObject({ outcome: "done" });
  });

  it("answers a retry with the same key as before, once approved", async () => {
    const { ana, org, at } = await owned();
    await ana.call("PUT", at("queues/deploy"), { needs_approval: true });
    await ana.call("POST", at("tasks"), { tasks: [{ title: "Ship", queue: "deploy" }] });
    // The only grant for reporting asks for an approval, so the issuer is asked before the organization is.
    const bot = await device("ana", { grants: [{ actions: ["todospace:work:ask"] }, { actions: ["todospace:work:report"], resources: [`queue:${org}/deploy`], require: STEP_UP }] });
    const { lease } = (await bot.call("POST", at("work/ask"), {})).body;
    const report = async () => {
      const path = at(`leases/${lease.id}/report`);
      const res = await SELF.fetch(BASE + path, { method: "POST", headers: { ...(await bot.headers("POST", path)), "idempotency-key": "r1" }, body: JSON.stringify({ fence: lease.fence, outcome: "done" }) });
      return (await res.json()) as any;
    };
    await answerApproval((await report()).error);
    const reported = await report();
    expect(reported).toMatchObject({ outcome: "done" });
    await answerApproval((await report()).error);
    expect(await report()).toEqual(reported);
  });

  it("takes a failure without one, and refuses a worker whose grant names nobody to ask", async () => {
    const { report } = await leasedTo([{ actions: ["todospace:work:*"] }]);
    expect((await report({ outcome: "done" })).body.error).toMatchObject({ code: "forbidden", reason: "approval_not_asked_for" });
    expect((await report({ outcome: "failed", failure: { class: "other" } })).body).toMatchObject({ outcome: "failed" });
  });

  it("does not let a task be moved out without one", async () => {
    const { ana, at, bot, task, report } = await leasedTo([{ actions: ["todospace:*"] }]);
    await report({ outcome: "failed", failure: { class: "other" } });
    expect((await bot.call("PATCH", at(`tasks/${task}`), { queue: "docs" })).body.error).toMatchObject({ reason: "approval_not_asked_for" });
    expect((await bot.call("PATCH", at(`tasks/${task}`), { title: "Ship it" })).body).toMatchObject({ title: "Ship it", queue: "deploy" });
    expect((await ana.call("GET", at(`tasks/${task}`))).body.queue).toBe("deploy");
  });

  it("asks nobody where a name is all it takes", async () => {
    const call = async (method: string, path: string, body: unknown) => (await (await SELF.fetch(BASE + path, { method, headers: { authorization: "LocalDev ana" }, body: JSON.stringify(body) })).json()) as any;
    const org = (await call("POST", "/v1/organizations", { name: "Ops" })).id as string;
    await call("PUT", `/v1/organizations/${org}/queues/deploy`, { needs_approval: true });
    await call("POST", `/v1/organizations/${org}/tasks`, { tasks: [{ title: "Ship", queue: "deploy" }] });
    const { lease } = await call("POST", `/v1/organizations/${org}/work/ask`, {});
    expect(await call("POST", `/v1/organizations/${org}/leases/${lease.id}/report`, { fence: lease.fence, outcome: "done" })).toMatchObject({ outcome: "done" });
  });
});

describe("a grant only the issuer can decide", () => {
  it("is good for as many uses as it says", async () => {
    const { at } = await owned();
    const twice = await device("ana", { grants: [{ actions: ["todospace:tasks:read"], limits: { uses: { count: 2, per: "total" } } }] });
    expect((await twice.call("GET", "/v1/me")).body).toMatchObject({ scopes: ["tasks:read"], online_scopes: ["tasks:read"], limits: [] });
    for (const _ of [1, 2]) expect((await twice.call("GET", at("tasks"))).status).toBe(200);
    expect((await twice.call("GET", at("tasks"))).body.error).toMatchObject({ code: "forbidden", reason: "uses_exhausted" });
  });

  it("does not let a dry run show what no use has been asked for", async () => {
    const { asking, at } = await owned();
    const gated = await device("ana", { grants: [{ actions: ["todospace:admin:policies"], require: STEP_UP }] });
    expect((await gated.call("PUT", `${at("queues/docs")}?dry_run=true`, {})).body.error).toMatchObject({ reason: "dry_run_undecided" });
    expect((await asking.call("PUT", `${at("queues/docs")}?dry_run=true`, {})).status).toBe(200);
  });

  it("reaches only what it names, and one queue at a time", async () => {
    const [mine, other] = [await owned(), await owned()];
    const once = { limits: { uses: { count: 1, per: "total" } } };
    const here = await device("ana", { grants: [{ actions: ["todospace:tasks:read"], resources: [`org:${mine.org}`], ...once }] });
    expect((await here.call("GET", other.at("tasks"))).body.error).toMatchObject({ reason: "grant_limited", resources: [`org:${mine.org}`] });
    expect((await here.call("GET", mine.at("tasks"))).status).toBe(200);
    const queues = (...names: string[]) => device("ana", { grants: [{ actions: ["todospace:work:ask"], resources: names.map((n) => `queue:${mine.org}/${n}`), ...once }] });
    expect((await (await queues("a", "b")).call("POST", mine.at("work/ask"), {})).body.error).toMatchObject({ reason: "several_queues" });
    const one = await queues("a");
    expect((await one.call("POST", mine.at("work/ask"), {})).body).toMatchObject({ outcome: "try_again_later" });
    expect((await one.call("POST", mine.at("work/ask"), {})).body.error).toMatchObject({ reason: "uses_exhausted" });
  });

  /** What comes of an owner's change where another issuer is asked, which answers so; and how often it was. */
  async function askedElsewhere(answer: () => Promise<Response>, more: Partial<Env> = { DBA_API_KEY: "k" }) {
    const asked = vi.fn(answer);
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      return url.endsWith("/authorize") ? asked() : SELF.fetch(url, init);
    });
    try {
      const { headers } = await bearer("ana", { grants: OWNER_GRANTS });
      const principal = await authenticate({ ...testEnv, DBA_ISSUER: `${BASE}/dev/dba`, ...more } as Env, new Request(`${BASE}/v1/me`, { headers }));
      const refused = await principal!.confirm({ scope: "admin:policies", resource: "org:x", request: "r", approved: true, charged: (ask) => ask() }).then(() => null, (e: unknown) => e as { code: string; detail: { reason: string } });
      return { refused: refused && [refused.code, refused.detail.reason], asked: asked.mock.calls.length };
    } finally {
      vi.unstubAllGlobals();
    }
  }
  const allowed = (by: string) => async () => Response.json({ allow: true, code: "ok", cost_microdollars: 18, gates: [{ kind: "owner", by }] });

  it("gives nothing unless the issuer says so, and someone did", async () => {
    expect(await askedElsewhere(allowed("answer"))).toEqual({ refused: null, asked: 1 });
    expect(await askedElsewhere(allowed("timeout"))).toEqual({ refused: ["forbidden", "approval_not_asked_for"], asked: 1 });
    expect(await askedElsewhere(allowed("answer"), {})).toEqual({ refused: ["forbidden", "online_not_set_up"], asked: 0 });
    // The site's own key refused is no word on the caller.
    expect(await askedElsewhere(async () => Response.json({ code: "invalid_api_key", error: "no" }, { status: 401 }))).toEqual({ refused: ["unavailable", "issuer_did_not_decide"], asked: 1 });
    expect((await askedElsewhere(() => {
        throw new Error("down");
      })).refused).toEqual(["unavailable", "issuer_unreachable"]);
  });
});

describe("the DBA setup file", () => {
  it("has DBA want an approver for each action that needs one, and no answer be no approval", () => {
    const { audience } = audienceFile(BASE, [], "todospace") as { audience: { catalog: { action: string; gates?: object }[] } };
    const gated = audience.catalog.filter((a) => a.gates !== undefined);
    expect(gated.map((a) => a.action)).toEqual(["todospace:admin:members", "todospace:admin:policies", "todospace:admin:delete", "todospace:admin:billing"]);
    expect(gated[0]!.gates).toEqual({ require: true, fail_open: false });
    expect(gated).toHaveLength(SCOPE_DEFINITIONS.filter((d) => "stepUp" in d).length);
  });
});
