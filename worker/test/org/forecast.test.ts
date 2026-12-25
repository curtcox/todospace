// forecast (worker/src/org/forecast.ts), over an organization's own tasks, workers and history.
import { describe, expect, it } from "vitest";
import { DAY_MS, HOUR_MS, SCORING_POLICY_DEFAULTS, type OrgOperationName, type ReplyOf } from "@todospace/spec";
import { waitingFor } from "../../src/analysis/forecast/facts.ts";
import { scoreOf } from "../../src/analysis/score.ts";
import { edgesWaited } from "../../src/org/graph.ts";
import { ORDER_COLUMNS, REACH, readyTasks, scoredAs, type OrderRow } from "../../src/org/order.ts";
import { inOrg, newOrg, parseReply, run, type Body } from "./harness.ts";

/** A time to come: leases dated in the past would be ended by the object's own alarm. */
const START = Date.now() + 2 * DAY_MS;
const sure = (h: number) => ({ p50: h, p90: h });

/** An organization, called at so many hours from the start. */
function organization() {
  const org = newOrg();
  const at = async <N extends OrgOperationName>(h: number, who: string, name: N, body: Body<N>): Promise<ReplyOf<N>> => {
    const r = await run(org, who, name, body, { now: START + h * HOUR_MS });
    if (!r.ok) throw new Error(r.error.message);
    return parseReply(name, r.json);
  };
  const take = async (h: number, who: string, queue: string, capabilities: string[] = []) => {
    const asked = await at(h, who, "ask_for_work", { queues: [queue], status: { capabilities } });
    return asked.outcome === "task" ? { lease: asked.lease.id, fence: asked.lease.fence } : null;
  };
  const report = async (h: number, tasks: Body<"report_needed">["tasks"]) => (await at(h, "ana", "report_needed", { tasks })).created.map((c) => c.id);
  const forecast = async (h: number, input: Body<"forecast"> = {}) => {
    const f = await at(h, "mia", "forecast", input);
    const hours = (time: string | null | undefined) => (time == null ? null : (Date.parse(time) - START) / HOUR_MS);
    return { ...f, by: f.done_by && [hours(f.done_by.p50), hours(f.done_by.p95)], titles: f.chain.map((c) => c.title), kinds: f.notes.map((n) => [n.note, n.tasks]) };
  };
  return { org, at, take, report, forecast };
}

describe("forecast", () => {
  it("says when the work asked about is done, what drives that, and what it goes by", async () => {
    const { at, take, report, forecast } = organization();
    const [, , c = ""] = await report(0, [
      { key: "a", title: "A", queue: "docs", est: sure(1), importance: 5 },
      { title: "B", queue: "docs", after: ["a"], est: sure(2) },
      { title: "C", queue: "code", est: sure(4), importance: 5 },
    ]);
    // Nobody has asked for work yet.
    expect(await forecast(0)).toMatchObject({ tasks: 0, left_out: 3, by: null, chain: [], kinds: [["no_worker", 3]] });
    await take(0, "bot", "none");
    const all = await forecast(0);
    expect(all).toMatchObject({ tasks: 3, left_out: 0, by: [7, 7], kinds: [["estimates", 3]], learned_from: 0 });
    expect(all.from).toBe(new Date(START).toISOString());
    // With two, C is done beside the others.
    await take(0, "cat", "none");
    expect(await forecast(0)).toMatchObject({ by: [4, 4], titles: ["C"] });
    expect(await forecast(0, { queue: "docs" })).toMatchObject({ tasks: 2, by: [3, 3], titles: ["A", "B"] });
    expect((await forecast(0, { within: c })).chain).toEqual([{ task: c, title: "C", state: "open", share: 1, waits_h: 0, takes_h: 4 }]);
    // Being worked on, it has less to go.
    await take(0, "bot", "code");
    expect(await forecast(1, { within: c })).toMatchObject({ by: [4, 4] });
    await at(1, "ana", "cancel_task", { task: c });
    expect(await forecast(1, { within: c })).toMatchObject({ tasks: 0, left_out: 0, done_by: null, chain: [], notes: [] });
  });

  it("says what is left out, and why", async () => {
    const { at, take, report, forecast } = organization();
    await take(0, "bot", "none", ["words"]);
    await report(0, [
      { key: "gpu", title: "Train", needs: ["gpu", "python"] },
      { title: "Report on it", after: ["gpu"] },
      { title: "Fly", after_external: [{ source: "weather", id: "dry" }] },
      { title: "Write", needs: ["words"] },
    ]);
    await at(0, "ana", "pause_organization", {});
    const f = await forecast(0);
    expect(f).toMatchObject({ tasks: 1, left_out: 3, titles: ["Write"], kinds: [["paused", 1], ["no_worker", 1], ["waits", 2], ["guesses", 1]] });
    expect(f.notes.map((n) => n.text).join("\n")).toContain("no worker about offers gpu and python");
    // A day after it asked, the worker is not about.
    expect((await forecast(25)).notes.map((n) => n.text).join("\n")).toContain("no worker has asked for work in the last 24 h");
  });

  it("goes by how long tasks took, against their estimates", async () => {
    const { at, take, report, forecast } = organization();
    await report(0, Array.from({ length: 5 }, (_, i) => ({ title: `T${String(i)}`, queue: "docs", est: sure(1) })));
    for (let i = 0; i < 5; i++) {
      const lease = await take(2 * i, "bot", "docs");
      if (lease === null) throw new Error("expected a task");
      for (let h = 0.5; h < 2; h += 0.5) await at(2 * i + h, "bot", "heartbeat", lease);
      await at(2 * i + 2, "bot", "report_done", { ...lease, outcome: "done" });
    }
    await report(10, [{ title: "Next", queue: "docs", est: sure(3) }, { title: "Unknown", queue: "docs" }]);
    // Twice the estimate; and two hours, as the others took.
    expect(await forecast(10)).toMatchObject({ by: [18, 18], notes: [], learned_from: 5 });
  });

  it("takes tasks in the order they are given out in", async () => {
    const { org, report } = organization();
    await report(0, [
      { key: "a", title: "A", importance: 2 },
      { key: "b", title: "B", after: ["a"], value_curve: { kind: "deadline", due: new Date(START + 5 * DAY_MS).toISOString() } },
      { title: "C", after: ["b"], est: { p50: 9 } },
      { title: "D", value_curve: { kind: "expedite" } },
    ]);
    await inOrg(org, (db) => {
      readyTasks(db, START);
      const rows = db.all<OrderRow & { score_key: number; unmet: number }>(`SELECT ${ORDER_COLUMNS}, score_key, unmet FROM tasks ORDER BY id`);
      const waiting = waitingFor(rows.map((r) => ({ id: r.id, as: "open", parent: null })), edgesWaited(db), REACH);
      const ready = rows.flatMap((r, i) => (r.unmet === 0 ? [[r.score_key, scoreOf(scoredAs(r, waiting[i] ?? 0), SCORING_POLICY_DEFAULTS, START).key]] : []));
      expect(ready.length).toBe(2);
      for (const [stored, worked] of ready) expect(worked).toBe(stored);
    });
  });
});
