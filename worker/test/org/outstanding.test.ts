// What managers see is outstanding (worker/src/org/outstanding.ts, worker/src/analysis/outstanding.ts).
import { describe, expect, it } from "vitest";
import { DAY_MS } from "@todospace/spec";
import { newOrg, reply, run, type Body } from "./harness.ts";

const report = async (org: string, tasks: Body<"report_needed">["tasks"], who = "ana") => (await reply(org, who, "report_needed", { tasks })).created.map((c) => c.id);
const est = (p50: number) => ({ p50, p90: p50 });
/** Hours known for sure. */
const sure = (h: number, unestimated = 0) => ({ p50_h: h, p90_h: h, unestimated });

/** Two in docs, one waiting for the other; two in code, one later; and one leased by bot. */
async function seed(org: string): Promise<string[]> {
  return report(org, [
    { key: "a", title: "A", queue: "docs", est: est(1), needs: ["words"] },
    { title: "B", queue: "docs", after: ["a"], est: est(5), tags: ["x"] },
    { title: "C", queue: "code", importance: 4 },
    { title: "Later", queue: "code", est: est(3), not_before: new Date(Date.now() + DAY_MS).toISOString() },
  ]);
}

describe("get_outstanding", () => {
  it("counts tasks by state, and open ones with their hours by view, queue, needs, importance and age", async () => {
    const org = newOrg();
    await seed(org);
    await report(org, [{ title: "Held", queue: "held", est: est(7) }]);
    const asked = await reply(org, "bot", "ask_for_work", { queues: ["held"] });
    if (asked.outcome !== "task") throw new Error("expected a task");
    const o = await reply(org, "mia", "get_outstanding", {});
    expect(o.by_state.filter((s) => s.count > 0)).toEqual([{ state: "open", count: 4 }, { state: "leased", count: 1 }]);
    expect(o.open).toEqual({ ready: 2, blocked: 1, later: 1 });
    expect(o.effort).toEqual({ open: sure(9, 1), ready: sure(1, 1), blocked: sure(5), later: sure(3), leased: sure(7) });
    expect(o.by_queue).toEqual([
      { queue: "code", open: 2, ready: 1, effort: sure(3, 1) },
      { queue: "docs", open: 2, ready: 1, effort: sure(6) },
    ]);
    expect(o.by_needs).toEqual([
      { needs: [], open: 3, ready: 1, effort: sure(8, 1) },
      { needs: ["words"], open: 1, ready: 1, effort: sure(1) },
    ]);
    expect(o.by_importance.map((g) => [g.importance, g.open])).toEqual([[4, 1], [3, 3]]);
    expect(o.by_age.map((g) => [g.from_d, g.open])).toEqual([[0, 4]]);
    expect(o.leases).toEqual([expect.objectContaining({ id: asked.lease.id, title: "Held", worker: "bot", expires_at: asked.lease.expires_at })]);
    const later = await run(org, "mia", "get_outstanding", {}, { now: Date.now() + 8 * DAY_MS });
    expect(later.ok && (JSON.parse(later.json) as typeof o).by_age.map((g) => [g.from_d, g.open])).toEqual([[7, 4]]);
  });

  it("counts ready tasks that no worker about can do", async () => {
    const org = newOrg();
    await seed(org);
    expect((await reply(org, "mia", "get_outstanding", {})).unassignable).toBe(1);
    await reply(org, "bot", "ask_for_work", { queues: ["none"], status: { capabilities: ["words"] } });
    expect((await reply(org, "mia", "get_outstanding", {})).unassignable).toBe(0);
  });

  it("names what holds up the most work: directly, through others, or as a part", async () => {
    const org = newOrg();
    const [a = "", , whole = ""] = await report(org, [
      { key: "a", title: "A" },
      { key: "b", title: "B", after: ["a"], est: est(2) },
      { key: "w", title: "Whole", queue: "split" },
      { title: "C", after: ["b"], est: est(3) },
      { title: "D", after: ["w"], est: est(20) },
      { title: "Alone", est: est(99) },
    ]);
    const blockers = async (input: Body<"get_outstanding"> = {}) => (await reply(org, "mia", "get_outstanding", input)).blockers.map((b) => [b.title, b.holds_up, b.effort.p50_h]);
    expect(await blockers()).toEqual([["Whole", 1, 20], ["A", 2, 5]]);
    const asked = await reply(org, "bot", "ask_for_work", { queues: ["split"] });
    if (asked.outcome !== "task") throw new Error("expected a task");
    await reply(org, "bot", "report_done", { lease: asked.lease.id, fence: asked.lease.fence, outcome: "decomposed", parts: [{ title: "Part" }] });
    expect(await blockers()).toEqual([["Part", 1, 20], ["A", 2, 5]]);
    await reply(org, "ana", "cancel_task", { task: whole });
    expect(await blockers()).toEqual([["A", 2, 5]]);
    await reply(org, "ana", "cancel_task", { task: a });
    expect(await blockers()).toEqual([["B", 1, 3]]);
  });

  it("names what outside the organization holds up the most work, until it has happened", async () => {
    const org = newOrg();
    const [rain, parcel] = [{ source: "weather", id: "rain" }, { source: "post", id: "12" }];
    await report(org, [
      { key: "a", title: "A", queue: "docs", after_external: [rain], est: est(2) },
      { title: "B", queue: "code", after: ["a"], after_external: [parcel], est: est(3) },
      { title: "Free", est: est(50) },
    ]);
    const outside = async (input: Body<"get_outstanding"> = {}) => (await reply(org, "mia", "get_outstanding", input)).blockers_external.map((b) => [b.external, b.holds_up, b.effort.p50_h]);
    expect(await outside()).toEqual([[rain, 2, 5], [parcel, 1, 3]]);
    // No task is to blame for either.
    expect((await reply(org, "mia", "get_outstanding", {})).blockers).toEqual([]);
    expect(await outside({ queue: "docs" })).toEqual([[rain, 1, 2]]);
    await reply(org, "ana", "satisfy_external", { external: rain });
    expect(await outside()).toEqual([[parcel, 1, 3]]);
    expect((await reply(org, "mia", "get_outstanding", {})).blockers.map((b) => [b.title, b.holds_up])).toEqual([["A", 1]]);
  });

  it("is of the tasks asked about, but for what holds them up", async () => {
    const org = newOrg();
    const [a = ""] = await seed(org);
    const [whole = ""] = await report(org, [{ title: "Whole", queue: "split" }]);
    const split = await reply(org, "bot", "ask_for_work", { queues: ["split"] });
    if (split.outcome !== "task") throw new Error("expected a task");
    await reply(org, "bot", "report_done", { lease: split.lease.id, fence: split.lease.fence, outcome: "decomposed", parts: [{ title: "P1" }, { title: "P2" }] });
    await report(org, [{ title: "Other", queue: "code" }, { title: "Another", queue: "docs" }], "cy");
    const open = async (input: Body<"get_outstanding">) => {
      const o = await reply(org, "mia", "get_outstanding", input);
      return [o.open.ready + o.open.blocked + o.open.later, o.by_state.reduce((sum, s) => sum + s.count, 0), o.leases.length];
    };
    expect(await open({ queue: "docs" })).toEqual([3, 3, 0]);
    expect(await open({ within: whole })).toEqual([2, 3, 0]);
    expect(await open({ reported_by: "cy" })).toEqual([2, 2, 0]);
    expect(await open({ reported_by: "cy", queue: "code" })).toEqual([1, 1, 0]);
    const tagged = await reply(org, "mia", "get_outstanding", { tag: "x" });
    expect(tagged.open).toEqual({ ready: 0, blocked: 1, later: 0 });
    expect(tagged.blockers.map((x) => [x.task, x.holds_up])).toEqual([[a, 1]]);
    await reply(org, "bot", "ask_for_work", { queues: ["code"] });
    expect(await open({ worker: "bot" })).toEqual([0, 1, 1]);
    expect(await open({ worker: "eve" })).toEqual([0, 0, 0]);
    expect(await run(org, "mia", "get_outstanding", { within: "tsk_none" })).toMatchObject({ ok: false, error: { code: "not_found" } });
  });

  it("answers soon for many tasks", async () => {
    const org = newOrg();
    for (let i = 0; i < 4; i++) await report(org, Array.from({ length: 200 }, (_, n) => ({ key: `t${String(n)}`, title: `T${String(n)}`, est: { p50: 1 + (n % 5) }, ...(n > 0 ? { after: [`t${String(n - 1)}`] } : {}) })));
    const o = await reply(org, "mia", "get_outstanding", {});
    expect(o.open).toEqual({ ready: 4, blocked: 796, later: 0 });
    expect(o.blockers.map((b) => b.holds_up)).toEqual([199, 199, 199, 199]);
    // Not four times the 90th percentile of each.
    expect(o.effort.open.p90_h).toBeLessThan(o.effort.open.p50_h * 1.1);
  });
});
