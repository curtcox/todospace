// The tasks the system adds about others (worker/src/org/rules.ts).
import { describe, expect, it } from "vitest";
import { DAY_MS, LEASE_POLICY_DEFAULTS, LONGEST, MOST, SYSTEM_ACTOR, type NewTaskInput } from "@todospace/spec";
import { checkGraph } from "../../src/org/graph.ts";
import { onAlarm } from "../../src/org/ops.ts";
import { inOrg, newOrg, parseReply, reply, run, type Body } from "./harness.ts";

const ALL = ["decompose", "research", "experiment", "review"];
type Held = { lease: string; fence: number };

async function add(org: string, tasks: NewTaskInput[]): Promise<string[]> {
  return (await reply(org, "ana", "report_needed", { tasks })).created.map((c) => c.id);
}
/** What a worker is given at a time, or null. */
async function ask(org: string, actor: string, { now = Date.now(), capabilities = ALL }: { now?: number; capabilities?: string[] } = {}) {
  const r = await run(org, actor, "ask_for_work", { status: { capabilities, max_tasks: 4 } }, { now });
  if (!r.ok) throw new Error(r.error.message);
  const a = parseReply("ask_for_work", r.json);
  return a.outcome === "task" ? { task: a.task, on: { lease: a.lease.id, fence: a.lease.fence } } : null;
}
type Report = Omit<Extract<Body<"report_done">, { outcome: "failed" }>, "lease" | "fence">;
async function fail(org: string, actor: string, on: Held, report: Omit<Report, "outcome">, now = Date.now()) {
  const r = await run(org, actor, "report_done", { ...on, outcome: "failed", ...report }, { now });
  if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
  const a = parseReply("report_done", r.json);
  if (a.outcome !== "failed") throw new Error(a.outcome);
  return a;
}
const get = (org: string, task: string) => reply(org, "ana", "get_task", { task });
const sound = async (org: string) => expect(await inOrg(org, (db, c) => checkGraph(db, c.now))).toEqual([]);

describe("a task that failed", () => {
  it("as too large gets another to split it, whose parts become its own", async () => {
    const org = newOrg();
    const [big = "", after = ""] = await add(org, [{ key: "b", title: "Big", needs: ["ts"], importance: 4 }, { title: "After", after: ["b"] }]);
    const first = await ask(org, "bot", { capabilities: ["ts"] });
    const { added } = await fail(org, "bot", first!.on, { failure: { class: "too_large" } });
    expect(added).toEqual([{ id: expect.any(String), rule: "decompose" }]);
    const splitter = await get(org, added[0]!.id);
    expect(splitter).toMatchObject({ title: "Split: Big", needs: ["decompose", "ts"], importance: 4, related_to: big, origin: "decompose", reported_by: SYSTEM_ACTOR, view: "ready" });

    // The original goes on meanwhile, and whoever has it loses it to its parts.
    const on = await ask(org, "sam", { capabilities: ["ts"], now: Date.now() + LEASE_POLICY_DEFAULTS.backoff_base_s * 1000 });
    expect(on?.task.id).toBe(big);
    const got = await ask(org, "eve", { capabilities: ["decompose", "ts"] });
    expect(got?.task.id).toBe(splitter.id);
    const done = await reply(org, "eve", "report_done", { ...got!.on, outcome: "decomposed", parts: [{ key: "1", title: "One" }, { title: "Two", after: ["1"] }], keep_first: true });
    if (done.outcome !== "decomposed") throw new Error(done.outcome);
    expect(done.task).toBe(big);
    expect(done.lease).not.toBeNull();
    expect(await get(org, done.parts[1]!)).toMatchObject({ parent: big, needs: ["ts"], importance: 4 });
    expect([(await get(org, big)).state, (await get(org, splitter.id)).state]).toEqual(["decomposed", "done"]);
    expect(await run(org, "sam", "report_done", { ...on!.on, outcome: "done" })).toMatchObject({ ok: false, error: { code: "lease_lost" } });
    await reply(org, "eve", "report_done", { lease: done.lease!.id, fence: done.lease!.fence, outcome: "done" });
    const two = await ask(org, "eve", { capabilities: ["ts"] });
    await reply(org, "eve", "report_done", { ...two!.on, outcome: "done" });
    expect([(await get(org, big)).state, (await get(org, after)).view]).toEqual(["done", "ready"]);
    await sound(org);
  });

  it("for want of information gets research, whose findings are noted on it", async () => {
    const org = newOrg();
    const [t = ""] = await add(org, [{ title: "Vague" }]);
    const { added } = await fail(org, "bot", (await ask(org, "bot"))!.on, { failure: { class: "blocked_by_missing_info", detail: "Which one?" } });
    expect(added.map((a) => a.rule)).toEqual(["research"]);
    const research = await ask(org, "bot");
    expect(research?.task).toMatchObject({ id: added[0]!.id, title: "Research: Vague" });
    await reply(org, "bot", "report_done", { ...research!.on, outcome: "done", notes: "The blue one", evidence: [{ kind: "url", ref: "https://example.com/blue" }] });
    expect((await reply(org, "ana", "list_notes", { task: t })).notes).toMatchObject([{ by: "bot", text: expect.stringContaining("The blue one"), evidence: [{ kind: "url", ref: "https://example.com/blue" }] }]);
  });

  it("twice for a bug gets an experiment, which is cancelled once the task is done anyway", async () => {
    const org = newOrg();
    const [t = ""] = await add(org, [{ title: "Flaky" }]);
    let now = Date.now();
    expect((await fail(org, "bot", (await ask(org, "bot", { now }))!.on, { failure: { class: "bug" } }, now)).added).toEqual([]);
    now += 3_600_000;
    const { added } = await fail(org, "bot", (await ask(org, "bot", { now }))!.on, { failure: { class: "bug" } }, now);
    expect(added.map((a) => a.rule)).toEqual(["experiment"]);
    now += 3_600_000;
    const again = await ask(org, "bot", { now, capabilities: [] });
    expect(again?.task.id).toBe(t);
    await run(org, "bot", "report_done", { ...again!.on, outcome: "done" }, { now });
    expect((await get(org, added[0]!.id)).state).toBe("cancelled");
    await sound(org);
  });

  it("is changed as its worker says for the next try, unless the policy says not to", async () => {
    const org = newOrg();
    const [t = ""] = await add(org, [{ title: "Render", body: "Make a film", needs: ["ts"], est: { p50: 1 } }]);
    const retry = { add_details: "It wants a graphics card.", add_needs: ["GPU"], est: { p50: 3, p90: 9 } };
    expect(await fail(org, "bot", (await ask(org, "bot", { capabilities: ["ts"] }))!.on, { failure: { class: "wrong_capability" }, retry })).toMatchObject({ changed: ["body", "needs", "est"], added: [] });
    expect(await get(org, t)).toMatchObject({ body: "Make a film\n\nIt wants a graphics card.", needs: ["gpu", "ts"], est: { p50_h: 3, p90_h: 9 }, state: "open", not_before: expect.any(String) });
    const { events } = await reply(org, "ana", "list_events", { task: t, limit: 1 });
    expect(events).toMatchObject([{ type: "task.edited", actor: "bot" }]);

    await reply(org, "ana", "set_policy", { kind: "rule", change_retries: 0 });
    const next = await ask(org, "bot", { capabilities: ["ts", "gpu"], now: Date.now() + 60_000 * 60 });
    expect(await fail(org, "bot", next!.on, { failure: { class: "wrong_capability" }, retry: { add_details: "No more" } })).toMatchObject({ changed: [] });
  });

  it("is changed only within what report_needed would take", async () => {
    const org = newOrg();
    const needs = Array.from({ length: MOST.needs }, (_, i) => `n${String(i).padStart(2, "0")}`);
    // Characters outside the BMP are two UTF-16 units each, and one character of the limit.
    const body = "🌍".repeat(LONGEST.body - 5);
    const [t = ""] = await add(org, [{ title: "Full", body, needs }]);
    const on = (await ask(org, "bot", { capabilities: needs }))!.on;
    const failure = { class: "wrong_capability" } as const;
    await expect(fail(org, "bot", on, { failure, retry: { add_details: "1234" } })).rejects.toThrow("retry.add_details");
    await expect(fail(org, "bot", on, { failure, retry: { add_needs: ["more"] } })).rejects.toThrow("retry.add_needs");
    expect(await fail(org, "bot", on, { failure, retry: { add_details: "123", add_needs: ["N00"] } })).toMatchObject({ changed: ["body"] });
    expect(await get(org, t)).toMatchObject({ body: `${body}\n\n123`, needs });
  });

  it("or was dropped often enough gets one to find the cause, and what the system added gets nothing", async () => {
    const org = newOrg();
    await reply(org, "ana", "set_policy", { kind: "rule", root_cause_after: 2 });
    const [t = ""] = await add(org, [{ title: "Dropped" }]);
    let now = Date.now();
    const drop = async (what: string, capabilities: string[]) => {
      expect((await ask(org, "bot", { now, capabilities }))?.task.id).toBe(what);
      now += 7 * DAY_MS;
      await inOrg(org, (db) => {
        onAlarm(db, now);
      });
      now += DAY_MS;
      return inOrg(org, (db) => db.all<{ id: string; origin: string }>("SELECT id, origin FROM tasks WHERE origin IS NOT NULL"));
    };
    expect(await drop(t, [])).toEqual([]);
    const added = await drop(t, []);
    expect(added).toMatchObject([{ origin: "root_cause" }]);
    await run(org, "ana", "cancel_task", { task: t }, { now });
    // It still says why, once the task is given up.
    for (let i = 0; i < 3; i++) expect(await drop(added[0]!.id, ["research"])).toHaveLength(1);
  });

  it("gets no more than a day's worth", async () => {
    const org = newOrg();
    await reply(org, "ana", "set_policy", { kind: "rule", a_day: 1 });
    await add(org, [{ title: "A" }, { title: "B" }]);
    const added = [];
    for (let i = 0; i < 2; i++) added.push(...(await fail(org, "bot", (await ask(org, "bot", { capabilities: [] }))!.on, { failure: { class: "too_large" } })).added);
    expect(added).toHaveLength(1);
  });

  it("may have what was added for it cancelled by its reporter, and with it", async () => {
    const org = newOrg();
    const ids = await add(org, [{ title: "A" }, { title: "B" }]);
    const added: string[] = [];
    for (let i = 0; i < 2; i++) added.push((await fail(org, "bot", (await ask(org, "bot", { capabilities: [] }))!.on, { failure: { class: "too_large" } })).added[0]!.id);
    expect(await reply(org, "ana", "cancel_task", { task: added[0]! })).toEqual({ cancelled: [added[0]] });
    expect(await run(org, "bot", "cancel_task", { task: added[1]! })).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect(await reply(org, "ana", "cancel_task", { task: ids[1]! })).toEqual({ cancelled: [ids[1], added[1]] });
  });
});

describe("a review", () => {
  it("of a part goes once when the whole is cancelled, though it is a part itself", async () => {
    const org = newOrg();
    const [whole = "", after = ""] = await add(org, [{ key: "w", title: "Whole" }, { title: "After", after: ["w"] }]);
    const done = await reply(org, "bot", "report_done", { ...(await ask(org, "bot"))!.on, outcome: "decomposed", parts: [{ title: "Part", tags: ["prod"] }, { title: "Other" }], keep_first: true });
    if (done.outcome !== "decomposed" || done.lease === null) throw new Error("not split");
    const [part = "", other = ""] = done.parts;
    await reply(org, "bot", "report_done", { lease: done.lease.id, fence: done.lease.fence, outcome: "done" });
    const review = (await reply(org, "ana", "list_tasks", { reported_by: SYSTEM_ACTOR })).tasks[0]!.id;
    await reply(org, "ana", "reopen_task", { task: part });
    const { cancelled } = await reply(org, "ana", "cancel_task", { task: whole });
    expect(cancelled).toHaveLength(4);
    expect(new Set(cancelled)).toEqual(new Set([whole, part, review, other]));
    expect((await get(org, after)).view).toBe("ready");
    await sound(org);
  });

  it("is a task of its own, for someone else, that what waited for the first one waits for too", async () => {
    const org = newOrg();
    const [t = "", after = ""] = await add(org, [{ key: "t", title: "Deploy", tags: ["#prod"], needs: ["ts"] }, { title: "After", after: ["t"] }]);
    const got = await ask(org, "bot", { capabilities: ["ts"] });
    await reply(org, "bot", "report_done", { ...got!.on, outcome: "done" });
    expect((await get(org, t)).state).toBe("done");
    expect(await get(org, after)).toMatchObject({ view: "blocked", unmet: 1 });
    expect(await ask(org, "bot")).toBeNull();
    const review = await ask(org, "eve");
    expect(review?.task).toMatchObject({ title: "Review: Deploy", origin: "review", related_to: t, needs: ["review"] });

    // What it finds wrong are parts of the review, so they hold up what waits as well.
    const wrong = await reply(org, "eve", "report_done", { ...review!.on, outcome: "decomposed", parts: [{ title: "Put it right" }] });
    if (wrong.outcome !== "decomposed") throw new Error(wrong.outcome);
    expect(await get(org, wrong.parts[0]!)).toMatchObject({ needs: ["ts"], parent: review!.task.id });
    expect((await get(org, after)).view).toBe("blocked");
    const fix = await ask(org, "bot", { capabilities: ["ts"] });
    expect(fix?.task.id).toBe(wrong.parts[0]);
    await reply(org, "bot", "report_done", { ...fix!.on, outcome: "done" });
    expect((await get(org, after)).view).toBe("ready");
    await sound(org);
  });

  it("of a part comes before the whole is done, and of a whole after its parts", async () => {
    const org = newOrg();
    const [whole = "", after = ""] = await add(org, [{ key: "w", title: "Whole", tags: ["security"] }, { title: "After", after: ["w"] }]);
    await reply(org, "bot", "report_done", { ...(await ask(org, "bot"))!.on, outcome: "decomposed", parts: [{ title: "Part", tags: ["migration"] }] });
    await reply(org, "bot", "report_done", { ...(await ask(org, "bot"))!.on, outcome: "done" });
    const reviewed = [];
    for (let r = await ask(org, "eve"); r !== null; r = await ask(org, "eve")) {
      expect((await get(org, whole)).state).toBe("decomposed");
      reviewed.push(r.task.title);
      await reply(org, "eve", "report_done", { ...r.on, outcome: "done" });
      if (reviewed.length === 2) break;
    }
    expect(reviewed).toEqual(["Review: Part", "Review: Whole"]);
    expect([(await get(org, whole)).state, (await get(org, after)).view]).toEqual(["done", "ready"]);
    await sound(org);
  });

  it("waits again when the task is opened again, and is not added twice", async () => {
    const org = newOrg();
    const [t = ""] = await add(org, [{ title: "Deploy", tags: ["prod"] }]);
    const does = async () => reply(org, "bot", "report_done", { ...(await ask(org, "bot"))!.on, outcome: "done" });
    await does();
    await reply(org, "ana", "reopen_task", { task: t });
    expect(await ask(org, "eve", { capabilities: ["review"] })).toMatchObject({ task: { id: t } });
    const held = (await reply(org, "eve", "list_my_leases", {})).leases[0]!.lease;
    await reply(org, "eve", "release", { lease: held.id, fence: held.fence });
    await does();
    const reviews = (await reply(org, "ana", "list_tasks", { reported_by: SYSTEM_ACTOR })).tasks;
    expect(reviews).toMatchObject([{ origin: "review", view: "ready" }]);
    await sound(org);
  });
});

describe("the rule policy", () => {
  it("has a task that would take too long wait to be split, but not its parts", async () => {
    const org = newOrg();
    await reply(org, "ana", "set_policy", { kind: "rule", max_task_h: 8 });
    const [vast = "", small = ""] = await add(org, [{ title: "Vast", est: { p50: 40 } }, { title: "Small", est: { p50: 8 } }]);
    expect([(await get(org, vast)).view, (await get(org, small)).view]).toEqual(["blocked", "ready"]);
    const split = await ask(org, "eve", { capabilities: ["decompose"] });
    const next = split?.task.id === small ? await ask(org, "eve", { capabilities: ["decompose"] }) : split;
    expect(next?.task.title).toBe("Split: Vast");
    const done = await reply(org, "eve", "report_done", { ...next!.on, outcome: "decomposed", parts: [{ title: "Half", est: { p50: 20 } }] });
    expect(done.task).toBe(vast);
    if (done.outcome === "decomposed") expect((await get(org, done.parts[0]!)).view).toBe("ready");
    await sound(org);
  });

  it("says in a dry run what it would add for tasks as they are", async () => {
    const org = newOrg();
    await reply(org, "ana", "set_policy", { kind: "rule", decompose_after: 0, review: 0 });
    const [failed = "", risky = "", vast = ""] = await add(org, [{ title: "Failed", importance: 5 }, { title: "Risky", tags: ["prod"] }, { title: "Vast", est: { p50: 40 } }]);
    await fail(org, "bot", (await ask(org, "bot"))!.on, { failure: { class: "too_large" } });
    const r = await run(org, "ana", "set_policy", { kind: "rule", max_task_h: 8 }, { dryRun: true });
    if (!r.ok) throw new Error(r.error.message);
    expect(parseReply("set_policy", r.json).would_add).toEqual([
      { id: failed, title: "Failed", rule: "decompose" },
      { id: vast, title: "Vast", rule: "decompose" },
      { id: risky, title: "Risky", rule: "review" },
    ]);
    expect((await reply(org, "ana", "list_tasks", { reported_by: SYSTEM_ACTOR })).tasks).toEqual([]);
  });
});
