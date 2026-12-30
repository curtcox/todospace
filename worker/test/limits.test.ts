// How much one caller or organization may do (worker/src/limits.ts and the organization's object).
import { createExecutionContext, env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { ENVIRONMENTS } from "@todospace/spec";
import { HELD_PER_CALLER } from "../src/durable/organization.ts";
import { createOrganization } from "../src/directory/organizations.ts";
import { invite } from "../src/directory/invitations.ts";
import type { Env } from "../src/env.ts";
import { plainWrite } from "../src/idempotency.ts";
import { app } from "../src/index.ts";
import { TASKS_A_MINUTE } from "../src/org/db.ts";
import { newWaiter, nextChange, runWaiting } from "../src/ops/waiting.ts";
import { newOrg, reply, run, stubOf } from "./org/harness.ts";

const testEnv = env as unknown as Env;
/** A rate limiter that refuses everyone, and says who it counted. */
const refusing = () => {
  const keys: string[] = [];
  return { keys, limiter: { limit: async ({ key }: { key: string }) => ({ success: keys.push(key) === 0 }) } as unknown as RateLimit };
};
const call = async (over: Partial<Env>, path: string, init: RequestInit = {}) => {
  const req = new Request(`https://todospace.test${path}`, { ...init, headers: { authorization: "LocalDev ana", ...(init.headers as Record<string, string>) } });
  const res = await app.fetch(req, { ...testEnv, ...over }, createExecutionContext());
  return { status: res.status, retry: res.headers.get("retry-after"), body: (await res.json()) as any };
};
const post = (path: string, body: unknown, over: Partial<Env> = {}) => call(over, path, { method: "POST", body: JSON.stringify(body) });

describe("call rates", () => {
  it("count a caller on every surface, and an organization whoever calls", async () => {
    const { body: org } = await post("/v1/organizations", { name: "Ops" });
    const caller = refusing();
    const limited = { status: 429, retry: "60", body: { error: { code: "rate_limited", retry_after_s: 60 } } };
    expect(await call({ CALLER_RATE: caller.limiter }, "/v1/me")).toMatchObject(limited);
    expect(await post("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" }, { CALLER_RATE: caller.limiter })).toMatchObject(limited);
    expect(caller.keys).toEqual(Array(2).fill("https://todospace.test local:ana"));

    const organization = refusing();
    expect(await call({ ORGANIZATION_RATE: organization.limiter }, `/v1/organizations/${org.id}/tasks`)).toMatchObject(limited);
    expect((await call({ ORGANIZATION_RATE: organization.limiter }, "/v1/me")).status).toBe(200);
    // Someone who is no member costs the organization nothing.
    expect((await call({ ORGANIZATION_RATE: organization.limiter }, "/v1/organizations/org_other/tasks")).status).toBe(403);
    expect(organization.keys).toEqual([`https://todospace.test ${org.id}`]);
  });

  it("count a visitor by address, and nobody who is known", async () => {
    const visitor = refusing();
    const visit = (headers: Record<string, string>) => app.fetch(new Request("https://todospace.test/v1/prices", { headers }), { ...testEnv, VISITOR_RATE: visitor.limiter }, createExecutionContext());
    expect((await visit({ "cf-connecting-ip": "192.0.2.1" })).status).toBe(429);
    expect((await visit({ authorization: "LocalDev ana" })).status).toBe(200);
    expect(visitor.keys).toEqual(["https://todospace.test visitors from 192.0.2.1"]);
  });

  it("are Cloudflare's to keep, with the bindings the configuration declares", async () => {
    // The count starts over each minute, so calls that straddle that need as many again to pass it. The local stand-in
    // writes each call to disk: usually half a second in all, and over Vitest's five where something else keeps the disk busy.
    let refused = false;
    for (let i = 0; i < 2 * 601 && !refused; i++) refused = !(await testEnv.CALLER_RATE.limit({ key: "someone" })).success;
    expect(refused).toBe(true);
    expect((await testEnv.CALLER_RATE.limit({ key: "someone else" })).success).toBe(true);
  }, 30_000);

  it("do not apply in local mode, and apply everywhere else", async () => {
    for (const ENVIRONMENT of ENVIRONMENTS) {
      const { limiter, keys } = refusing();
      await call({ ENVIRONMENT, CALLER_RATE: limiter }, "/v1/me");
      // Deployed environments refuse LocalDev before anyone is known, so nothing is counted for it.
      expect(keys.length, ENVIRONMENT).toBe(ENVIRONMENT === "test" ? 1 : 0);
    }
  });
});

describe("quotas", () => {
  it("limit the organizations an account makes, and the invitations open in one", async () => {
    const [db, now] = [testEnv.DB, Date.now()];
    const { body: org } = await post("/v1/organizations", { name: "First" });
    const ana = { id: "local:ana", kind: "human", displayName: "ana", pays: true } as const;
    const change = { by: ana.id, credential: "localdev", now };
    await Promise.all(Array.from({ length: 49 }, () => createOrganization(db, plainWrite(db), ana, "x", change)));
    expect((await post("/v1/organizations", { name: "One more" })).body.error).toMatchObject({ code: "conflict", reason: "quota_reached", limit: 50 });

    const open = await Promise.all(Array.from({ length: 200 }, () => invite(db, plainWrite(db), org.id, { roles: ["worker"], queues: null, capabilities: null }, now + 60_000, change)));
    const another = () => post(`/v1/organizations/${org.id}/invitations`, { roles: ["worker"] });
    expect((await another()).body.error).toMatchObject({ reason: "quota_reached", limit: 200 });
    expect((await call({}, `/v1/organizations/${org.id}/invitations/${open[0]!.id}`, { method: "DELETE" })).status).toBe(200);
    expect((await another()).status).toBe(200);
  });
});

const PAYS = { payer: "local:ana", member: "local:ana" };

describe("one organization", () => {
  it("takes only so many new tasks a minute", async () => {
    const org = newOrg();
    const now = Math.floor(Date.now() / 60_000) * 60_000 + 15_000;
    const report = (n: number, at = now) => run(org, "ana", "report_needed", { tasks: Array.from({ length: n }, () => ({ title: "T" })) }, { now: at });
    const full = { tasks: Array.from({ length: 100 }, () => ({ title: "T" })) };
    // Neither a dry run nor a refused call makes any, however many there are.
    for (let tried = 0; tried < TASKS_A_MINUTE; tried += 100) {
      expect((await run(org, "ana", "report_needed", full, { now, dryRun: true })).ok).toBe(true);
      expect((await run(org, "ana", "report_needed", { tasks: full.tasks.map((t) => ({ ...t, after: ["none"] })) }, { now })).ok).toBe(false);
    }
    for (let made = 0; made < TASKS_A_MINUTE; made += 100) expect((await report(100)).ok).toBe(true);
    const refused = await report(1);
    expect(refused).toMatchObject({ ok: false, error: { code: "rate_limited" } });
    expect(JSON.parse(refused.ok ? "" : refused.error.detail_json)).toMatchObject({ retry_after_s: 45 });
    expect((await report(1, now + 60_000)).ok).toBe(true);
  });

  it("holds only so many calls and streams for one caller", async () => {
    const org = newOrg();
    const ask = (who: string) => reply(org, who, "ask_for_work", { wait_s: 2 });
    const held = Array.from({ length: HELD_PER_CALLER }, () => ask("bot"));
    const started = Date.now();
    expect(await ask("bot")).toMatchObject({ outcome: "try_again_later", reason: "rate_limited" });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(await ask("other")).toMatchObject({ reason: "no_ready_work" });
    for (const r of await Promise.all(held)) expect(r).toMatchObject({ reason: "no_ready_work" });

    // Streams are counted apart from asks, and end when they are over.
    const change = (who: string, since: number, wait_ms: number) => nextChange(stubOf(org), who, PAYS, { waiter: newWaiter(), since, wait_ms, apart_ms: 100, gone: new AbortController().signal });
    const at = (await change("bot", 0, 0)) ?? 0;
    const watching = Array.from({ length: HELD_PER_CALLER - 1 }, () => change("bot", at, 1000));
    expect(await change("bot", at, 1000)).toBeNull();
    expect(await change("other", at, 0)).toBe(at);
    expect(await Promise.all(watching)).toEqual(watching.map(() => at));
  });

  it("tells those watching of a change only when there is one", async () => {
    const org = newOrg();
    await reply(org, "ana", "report_needed", { tasks: [{ title: "T" }] });
    const got = await reply(org, "bot", "ask_for_work", {});
    if (got.outcome !== "task") throw new Error("expected a task");
    const lease = { lease: got.lease.id, fence: got.lease.fence };
    const change = async () => (await stubOf(org).look({ id: "w", caller: "mia" }))?.change ?? 0;
    const at = await change();
    await reply(org, "bot", "heartbeat", lease);
    await reply(org, "bot", "list_tasks", {});
    await run(org, "bot", "report_needed", { tasks: [{ title: "U" }] }, { dryRun: true });
    expect(await change()).toBe(at);
    const told = nextChange(stubOf(org), "mia", PAYS, { waiter: newWaiter(), since: at, wait_ms: 5000, apart_ms: 50, gone: new AbortController().signal });
    await reply(org, "bot", "release", lease);
    expect(await told).toBeGreaterThan(at);
  });

  it("is looked in on by those who wait, and keeps no timer or call that would bill it for their time", async () => {
    const org = newOrg();
    const asked: string[] = [];
    const object = new Proxy(stubOf(org), {
      get: (stub, name: "run" | "look") => async (...args: never[]) => {
        const started = Date.now();
        const answer = await (stub[name] as (...a: never[]) => Promise<unknown>)(...args);
        asked.push(name);
        expect(Date.now() - started, name).toBeLessThan(900);
        return answer;
      },
    });
    const call = { org, actor: "bot", credential: null, queues: null, capabilities: null, now: Date.now() };
    const ask = { name: "ask_for_work", call, input: { organization: org, wait_s: 3 }, dryRun: false, keyed: null } as const;
    expect(await runWaiting(object, ask, async () => call)).toMatchObject({ ok: true });
    expect(asked).toEqual(["run", "look", "look", "run"]);
    // Someone who has lost their place gets the answer there was, and is not asked for again.
    asked.length = 0;
    expect(await runWaiting(object, { ...ask, input: { organization: org, wait_s: 1 } }, async () => null)).toMatchObject({ ok: true });
    expect(asked).toEqual(["run"]);
  });
});
