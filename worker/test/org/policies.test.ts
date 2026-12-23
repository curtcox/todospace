// The organization's policies, and what explains the order of its tasks.
import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { POLICY_DEFAULTS } from "@todospace/spec";
import { withMembers } from "../members.ts";
import { eventsOf, inOrg, newOrg, reply, run } from "./harness.ts";

const DAY_MS = 24 * 3_600_000;
const SMALL_AND_BIG = [{ title: "Unknown" }, { title: "Small", est: { p50: 1 } }];

describe("policies", () => {
  it("are the defaults until one is set, which replaces all of its kind", async () => {
    const org = newOrg();
    const unset = { version: 0, set_by: null, set_at: null };
    expect((await reply(org, "bo", "list_policies", {})).policies).toEqual((["scoring", "wip", "lease", "rule", "detector"] as const).map((kind) => ({ kind, ...unset, settings: POLICY_DEFAULTS[kind] })));

    await reply(org, "ana", "set_policy", { kind: "wip", per_worker: 2 });
    const set = await reply(org, "ana", "set_policy", { kind: "wip", per_worker_max: 9 });
    expect(set).toEqual({ kind: "wip", version: 2, settings: { per_worker: 1, per_worker_max: 9 }, set_by: "ana", set_at: expect.any(String), first: [], would_add: [], would_alert: [] });
    const { first: _first, would_add: _would_add, would_alert: _would_alert, ...view } = set;
    expect((await reply(org, "bo", "list_policies", {})).policies[1]).toEqual(view);
    expect((await eventsOf(org)).map((e) => e.type)).toEqual(["policy.set", "policy.set"]);
  });

  it("apply to the next call: a WIP limit, a lease's length", async () => {
    const org = newOrg();
    await reply(org, "ana", "report_needed", { tasks: [{ title: "A" }, { title: "B" }] });
    await reply(org, "ana", "set_policy", { kind: "wip", per_worker: 2 });
    await reply(org, "ana", "set_policy", { kind: "lease", default_s: 90, min_s: 60 });
    for (let i = 0; i < 2; i++) expect(await reply(org, "bot", "ask_for_work", {})).toMatchObject({ outcome: "task", resumed: false, lease: { heartbeat_every_s: 30 } });
  });

  it("for scoring change the order, and a dry run says how without changing it", async () => {
    const org = newOrg();
    await reply(org, "ana", "report_needed", { tasks: [...SMALL_AND_BIG, { title: "Blocked", after: [] }, { title: "Later", not_before: new Date(Date.now() + DAY_MS).toISOString() }] });
    const titles = (first: readonly { title: string }[]) => first.map((t) => t.title);
    const policy = { kind: "scoring", default_p50_h: 0.25 } as const;
    const tried = await run(org, "ana", "set_policy", policy, { dryRun: true });
    if (!tried.ok) throw new Error(tried.error.message);
    const { first } = JSON.parse(tried.json) as { first: { title: string; why: string }[] };
    expect(titles(first)).toEqual(["Unknown", "Blocked", "Small"]);
    expect((await reply(org, "bo", "list_policies", {})).policies[0]?.version).toBe(0);
    expect(await reply(org, "one", "ask_for_work", {})).toMatchObject({ task: { title: "Small" } });

    // Small, held while the policy changed, comes back to its place under the new one.
    expect(titles((await reply(org, "ana", "set_policy", policy)).first)).toEqual(["Unknown", "Blocked"]);
    const held = (await reply(org, "one", "list_my_leases", {})).leases[0]!.lease;
    await reply(org, "one", "release", { lease: held.id, fence: held.fence });
    const got = [];
    for (const who of ["two", "three", "four"]) got.push(await reply(org, who, "ask_for_work", {}));
    expect(got.map((g) => (g.outcome === "task" ? g.task.title : g.reason))).toEqual(["Unknown", "Blocked", "Small"]);
  });

  it("are refused when a minimum is above its maximum, counting the defaults", async () => {
    const org = newOrg();
    for (const policy of [{ kind: "wip", per_worker: 5 }, { kind: "lease", min_s: 120, max_s: 60 }, { kind: "lease", backoff_max_s: 30 }] as const) {
      expect(await run(org, "ana", "set_policy", policy), JSON.stringify(policy)).toMatchObject({ ok: false, error: { code: "validation_failed" } });
    }
    expect((await reply(org, "ana", "list_policies", {})).policies.map((p) => p.version)).toEqual([0, 0, 0, 0, 0]);
    expect((await run(org, "ana", "set_policy", { kind: "wip", per_worker: 5, per_worker_max: 5 })).ok).toBe(true);
  });

  it("are set by owners only, in numbers that can work", async () => {
    const org = newOrg();
    await withMembers(org, ["bot"]);
    const set = async (who: string, kind: string, body: object) => {
      const res = await SELF.fetch(`https://todospace.test/v1/organizations/${org}/policies`, { method: "POST", headers: { authorization: `LocalDev ${who}`, "content-type": "application/json" }, body: JSON.stringify({ kind, ...body }) });
      return { status: res.status, body: await res.json() };
    };
    expect(await set("owner", "scoring", { aging_days: 7 })).toMatchObject({ status: 200, body: { version: 1, settings: { ...POLICY_DEFAULTS.scoring, aging_days: 7 } } });
    expect(await set("bot", "scoring", { aging_days: 7 })).toMatchObject({ status: 403 });
    for (const [kind, body] of [["scoring", { aging_days: 0 }], ["scoring", { per_worker: 1 }], ["wip", { per_worker: 0 }], ["rule", { review: 2 }], ["other", {}]] as const) expect(await set("owner", kind, body), kind).toMatchObject({ status: 422 });
  });
});

describe("explain_task", () => {
  it("says why a task is or is not ready, and what it waits for", async () => {
    const org = newOrg();
    const ids = (await reply(org, "ana", "report_needed", { tasks: [{ key: "a", title: "A", needs: ["ts"], queue: "docs" }, { title: "B", after: ["a"] }, { title: "C", not_before: new Date(Date.now() + DAY_MS).toISOString() }] })).created.map((c) => c.id);
    const [a, b, c] = [ids[0]!, ids[1]!, ids[2]!];
    const explain = (task: string) => reply(org, "ana", "explain_task", { task });
    expect(await explain(a)).toMatchObject({ view: "ready", because: "it is ready, for a worker in the queue docs who offers ts", waits_for: [], score: { why: "importance 3, 1 waiting for it, no estimate", changes_at: null } });
    expect(await explain(b)).toMatchObject({ view: "blocked", because: "it waits for 1 unfinished task", waits_for: [{ id: a, title: "A", state: "open" }] });
    expect((await explain(c)).because).toMatch(/^it is not to start before 2/);

    const asked = await reply(org, "bot", "ask_for_work", { status: { capabilities: ["ts"] } });
    if (asked.outcome !== "task") throw new Error("no task");
    expect(await explain(a)).toMatchObject({ state: "leased", because: expect.stringMatching(/^bot holds it, until /), score: null });
    await reply(org, "bot", "report_done", { lease: asked.lease.id, fence: asked.lease.fence, outcome: "done" });
    expect(await explain(a)).toMatchObject({ because: "it is done", score: null });
    expect(await explain(b)).toMatchObject({ view: "ready", waits_for: [] });
    expect(await run(org, "ana", "explain_task", { task: "tsk_none" })).toMatchObject({ ok: false, error: { code: "not_found" } });
  });

  it("gives a score that grows with waiting, and stays a number however long that is", async () => {
    const org = newOrg();
    const id = (await reply(org, "ana", "report_needed", { tasks: [{ title: "A", est: { p50: 2 } }] })).created[0]!.id;
    const value = async (days: number) => {
      const r = await run(org, "ana", "explain_task", { task: id }, { now: Date.now() + days * DAY_MS });
      return r.ok ? (JSON.parse(r.json) as { score: { value: number } }).score.value : null;
    };
    // Importance 3 costs 4 an hour, over 2 hours of work.
    expect(await value(0)).toBeCloseTo(2, 3);
    expect(await value(POLICY_DEFAULTS.scoring.aging_days)).toBeCloseTo(4, 3);
    await inOrg(org, (db) => db.run("UPDATE tasks SET created_at = 0"));
    await reply(org, "ana", "set_policy", { kind: "scoring", aging_days: 1 });
    expect(await value(0)).toBe(Number.MAX_VALUE);
  });
});
