// How much one caller or organization may do (worker/src/limits.ts and the organization's object).
import { createExecutionContext, env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import { ENVIRONMENTS } from "@todospace/spec";
import { HELD_PER_CALLER, type OrgDO } from "../src/durable/organization.ts";
import { createOrganization, invite } from "../src/directory.ts";
import type { Env } from "../src/env.ts";
import { plainWrite } from "../src/idempotency.ts";
import { app } from "../src/index.ts";
import { TASKS_A_MINUTE } from "../src/org/db.ts";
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

  it("are Cloudflare's to keep, with the bindings the configuration declares", async () => {
    // The count starts over each minute, so calls that straddle that need as many again to pass it.
    let refused = false;
    for (let i = 0; i < 2 * 601 && !refused; i++) refused = !(await testEnv.CALLER_RATE.limit({ key: "someone" })).success;
    expect(refused).toBe(true);
    expect((await testEnv.CALLER_RATE.limit({ key: "someone else" })).success).toBe(true);
  });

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

    const at = (await stubOf(org).changes("bot", 0, 0, PAYS)) ?? 0;
    const watching = Array.from({ length: HELD_PER_CALLER }, () => stubOf(org).changes("bot", at, 1000, PAYS));
    expect(await stubOf(org).changes("bot", at, 1000, PAYS)).toBeNull();
    expect(await stubOf(org).changes("other", at, 0, PAYS)).toBe(at);
    expect(await Promise.all(watching)).not.toContain(null);
  });

  it("wakes those watching for a change only for one", async () => {
    const org = newOrg();
    await reply(org, "ana", "report_needed", { tasks: [{ title: "T" }] });
    const got = await reply(org, "bot", "ask_for_work", {});
    if (got.outcome !== "task") throw new Error("expected a task");
    const at = (await stubOf(org).changes("mia", 0, 0, PAYS)) ?? 0;
    const woken = await runInDurableObject(stubOf(org), async (o: OrgDO) => {
      const call = { org, actor: "bot", credential: null, queues: null, capabilities: null, now: Date.now() };
      const looks = vi.spyOn(o as unknown as { latestChange: () => number }, "latestChange");
      const change = o.changes("mia", at, 5000, PAYS);
      const after = async (what: () => Promise<unknown>) => {
        looks.mockClear();
        await what();
        await new Promise((resolve) => setTimeout(resolve, 10));
        return looks.mock.calls.length;
      };
      const lease = { organization: org, lease: got.lease.id, fence: got.lease.fence };
      const heartbeat = await after(() => o.run("heartbeat", call, lease, false));
      const read = await after(() => o.run("list_tasks", call, { organization: org }, false));
      const dryRun = await after(() => o.run("report_needed", call, { organization: org, tasks: [{ title: "U" }] }, true));
      const real = await after(() => o.run("release", call, lease, false));
      return { heartbeat, read, dryRun, real, at: await change };
    });
    expect(woken).toMatchObject({ heartbeat: 0, read: 0, dryRun: 0, real: 1 });
    expect(woken.at).toBeGreaterThan(at);
  });
});
