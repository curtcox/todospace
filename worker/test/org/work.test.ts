// ask_for_work inside the organization's object (worker/src/org/work.ts) and through the app:
// leases issued and resumed, WIP limits, capabilities, and the long poll.
import { SELF, env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { ASK_LIMITS, type InputOf } from "@todospace/spec";
import type { OrgDO } from "../../src/durable/organization.ts";
import type { Env } from "../../src/env.ts";
import { withMembers } from "../members.ts";
import { OrgDb, type OrgCall } from "../../src/org/db.ts";
import { insertTasks, type NewTask } from "../../src/org/graph.ts";
import { issueLease } from "../../src/org/leases.ts";
import { ensureOrganization } from "../../src/org/ops.ts";
import { myLeases } from "../../src/org/views.ts";
import { askForWork } from "../../src/org/work.ts";
import { parseReply } from "./replies.ts";

const orgs = (env as unknown as Env).ORG;
const newOrg = () => `org_${crypto.randomUUID()}`;
const stubOf = (org: string) => orgs.get(orgs.idFromName(org));

async function inOrg<T>(org: string, f: (db: OrgDb, call: OrgCall) => T): Promise<T> {
  return runInDurableObject(stubOf(org), (_o: OrgDO, state) => {
    const db = new OrgDb(state.storage.sql);
    const call = { org, actor: "ana", now: Date.now() };
    ensureOrganization(db, call);
    return f(db, call);
  });
}

const seed = (org: string, tasks: NewTask[]) => inOrg(org, (db, call) => insertTasks(db, call, tasks));

type Ask = Omit<InputOf<"ask_for_work">, "organization">;
async function ask(org: string, actor: string, input: Ask = {}): Promise<Record<string, unknown>> {
  const reply = await stubOf(org).run("ask_for_work", { org, actor, now: Date.now() }, { organization: org, ...input }, false);
  if (!reply.ok) throw new Error(reply.error.message);
  return parseReply("ask_for_work", reply.json);
}

describe("ask_for_work", () => {
  it("leases the most important ready task, then gives it back while the worker is at its limit", async () => {
    const org = newOrg();
    expect(await ask(org, "bot")).toEqual({ outcome: "try_again_later", reason: "no_ready_work", retry_after_s: ASK_LIMITS.retry_after_s });

    const [low = "", high = "", blocked = ""] = await seed(org, [
      { title: "Low", importance: 2 },
      { key: "high", title: "High", importance: 4, needs: ["TS"], est: { p50: 1 } },
      { title: "Blocked", importance: 5, after: ["high"] },
    ]);
    const first = await ask(org, "bot", { status: { capabilities: ["ts"] } });
    expect(first).toMatchObject({ outcome: "task", resumed: false, lease: { fence: 1, heartbeat_every_s: (2 * 2 * 3600) / 3 }, task: { id: high, title: "High", needs: ["ts"], est: { p50_h: 1, p90_h: null } } });
    expect(String((first.task as { why: string }).why)).toMatch(/importance 4/);

    // At its limit of one, the worker gets the same lease back, not another task.
    expect(await ask(org, "bot")).toMatchObject({ outcome: "task", resumed: true, lease: first.lease, task: { id: high } });
    // With room for two, it gets the next ready task; the blocked one waits for High.
    expect(await ask(org, "bot", { status: { max_tasks: 2 } })).toMatchObject({ outcome: "task", resumed: false, task: { id: low } });
    expect(await ask(org, "other")).toMatchObject({ outcome: "try_again_later", reason: "no_ready_work" });
    expect(blocked).not.toBe("");
  });

  it("tells a worker when only capabilities hold it back, and when work becomes ready", async () => {
    const org = newOrg();
    await seed(org, [{ title: "GPU", needs: ["gpu"] }]);
    expect(await ask(org, "bot", { status: { capabilities: ["ts"] } })).toMatchObject({ outcome: "try_again_later", reason: "no_matching_capability" });
    await seed(org, [{ title: "Later", not_before: Date.now() + 10_000 }]);
    expect(await ask(org, "bot", { status: { capabilities: ["ts"] } })).toMatchObject({ outcome: "try_again_later", retry_after_s: 10 });
    expect(await ask(org, "bot", { status: { available_until: new Date(Date.now() - 1000).toISOString() } })).toMatchObject({ reason: "outside_availability" });
  });

  it("does not give back a lease past its time, even before the alarm has expired it", async () => {
    const org = newOrg();
    const [t = ""] = await seed(org, [{ title: "T" }]);
    const g = await inOrg(org, (db, call) => issueLease(db, { ...call, actor: "bot" }, t));
    const late = { org, actor: "bot", now: Date.parse(g.expires_at) };
    await inOrg(org, (db) => {
      expect(askForWork(db, { ...late, now: late.now - 1 }, { organization: org })).toMatchObject({ resumed: true });
      expect(askForWork(db, late, { organization: org })).toMatchObject({ outcome: "try_again_later", reason: "no_ready_work" });
      expect(myLeases(db, late)).toEqual({ leases: [] });
    });
  });

  it("caps the worker's own limit at the organization's wip policy", async () => {
    const org = newOrg();
    await seed(org, [{ title: "A" }, { title: "B" }, { title: "C" }]);
    await inOrg(org, (db, call) => db.run("INSERT INTO policies (kind, version, body_json, set_by, set_at) VALUES ('wip', 1, ?, 'ana', ?)", JSON.stringify({ per_worker_max: 2 }), call.now));
    const leased = [];
    for (let i = 0; i < 3; i++) leased.push(await ask(org, "bot", { status: { max_tasks: 3 } }));
    expect(leased.map((r) => r.resumed)).toEqual([false, false, true]);
  });

  it("holds a long poll until wait_s passes", async () => {
    const org = newOrg();
    const started = Date.now();
    expect(await ask(org, "bot", { wait_s: 1 })).toMatchObject({ outcome: "try_again_later", reason: "no_ready_work" });
    expect(Date.now() - started).toBeGreaterThanOrEqual(1000);
  });

  it("answers a long poll as soon as a change makes work ready", async () => {
    const org = newOrg();
    await seed(org, []);
    const [t = ""] = await seed(org, [{ title: "T" }]);
    const held = await ask(org, "first");
    const lease = (held.lease as { id: string }).id;

    const started = Date.now();
    const waiting = ask(org, "second", { wait_s: 20 });
    await new Promise((r) => setTimeout(r, 200));
    const released = await stubOf(org).run("release", { org, actor: "first", now: Date.now() }, { organization: org, lease, fence: 1 }, false);
    expect(released.ok).toBe(true);
    expect(await waiting).toMatchObject({ outcome: "task", resumed: false, task: { id: t }, lease: { fence: 2 } });
    expect(Date.now() - started).toBeLessThan(5000);
  });
});

describe("ask_for_work through the app", () => {
  const post = (org: string, body: unknown) =>
    SELF.fetch(`https://todospace.test/v1/organizations/${org}/work/ask`, {
      method: "POST",
      headers: { authorization: "LocalDev bot-1", "x-localdev-kind": "agent", "x-localdev-scopes": "work:ask", "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  it("leases a task, and checks the request", async () => {
    const org = newOrg();
    await withMembers(org, ["bot-1"]);
    const [t = ""] = await seed(org, [{ title: "T", queue: "docs" }]);
    const res = await post(org, { queues: ["docs"], status: { capabilities: [], load: 0.5 } });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ outcome: "task", task: { id: t, queue: "docs", reported_by: "ana" } });
    expect((await post(org, { wait_s: ASK_LIMITS.max_wait_s + 1 })).status).toBe(422);
    expect((await post(org, { status: { available_until: "tomorrow" } })).status).toBe(422);
  });
});
