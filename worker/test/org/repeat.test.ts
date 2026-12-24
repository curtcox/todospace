// Repeating tasks (worker/src/org/repeat.ts): what comes after one that is done, however it was.
import { describe, expect, it } from "vitest";
import { DAY_MS, SYSTEM_ACTOR, type NewTaskInput } from "@todospace/spec";
import { checkGraph } from "../../src/org/graph.ts";
import { OrgDb } from "../../src/org/db.ts";
import { addRepeats } from "../../src/org/repeat.ts";
import { changeState } from "../../src/org/state.ts";
import { inOrg, newOrg, parseReply, reply, run, type Body } from "./harness.ts";

const add = async (org: string, tasks: NewTaskInput[]) => (await reply(org, "ana", "report_needed", { tasks })).created.map((c) => c.id);
const get = (org: string, task: string) => reply(org, "ana", "get_task", { task });
const all = async (org: string) => (await reply(org, "ana", "list_tasks", {})).tasks;
const iso = (ms: number) => new Date(ms).toISOString();

/** Take the next task there is and report it. Answers its id. */
async function work(org: string, report: Omit<Extract<Body<"report_done">, { outcome: "done" }>, "lease" | "fence"> | Omit<Extract<Body<"report_done">, { outcome: "failed" }>, "lease" | "fence">, now = Date.now()): Promise<string> {
  const r = await run(org, "bot", "ask_for_work", { status: { capabilities: ["ts", "review"] } }, { now });
  if (!r.ok) throw new Error(r.error.message);
  const a = parseReply("ask_for_work", r.json);
  if (a.outcome !== "task") throw new Error("nothing given");
  const done = await run(org, "bot", "report_done", { lease: a.lease.id, fence: a.lease.fence, ...report }, { now });
  if (!done.ok) throw new Error(done.error.message);
  return a.task.id;
}

describe("a repeating task", () => {
  it("is followed, once done, by one that says the same, later, and is its reporter's", async () => {
    const org = newOrg();
    const now = Date.now();
    const due = now + DAY_MS;
    const [about = ""] = await add(org, [{ title: "Garden", not_before: iso(now + 90 * DAY_MS) }]);
    const said = { title: "Water it", body: "All of it", needs: ["ts"], importance: 4, est: { p50: 1, p90: 2 }, tags: ["garden"], every: "1w", related_to: about };
    const [first = "", waits = ""] = await add(org, [{ ...said, key: "w", value_curve: { kind: "deadline", due: iso(due) }, external: { source: "file", id: "w" } }, { title: "Look", after: ["w"] }]);
    expect(await get(org, first)).toMatchObject({ every: "1w", next: null });
    expect(await work(org, { outcome: "done" })).toBe(first);

    const next = (await get(org, first)).next ?? "";
    const { est, ...same } = said;
    expect(await get(org, next)).toMatchObject({ ...same, est: { p50_h: est.p50, p90_h: est.p90 }, state: "open", view: "later", value_curve: { kind: "deadline", due: iso(due + 7 * DAY_MS) }, not_before: iso(due), reported_by: "ana", origin: null, external: null, next: null, attempts: 0 });
    expect((await get(org, waits)).view).toBe("ready");
    expect((await reply(org, "ana", "list_events", {})).events.find((e) => e.type === "task.reported" && e.subject === next)).toMatchObject({ actor: SYSTEM_ACTOR, data: { follows: first } });
    // Whoever reported the first may change it.
    expect(await reply(org, "ana", "edit_task", { task: next, title: "Water less" })).toMatchObject({ title: "Water less" });
    expect(await inOrg(org, (db, c) => checkGraph(db, c.now))).toEqual([]);
  });

  it("keeps to the start it was given, not to when it was to be tried again", async () => {
    const org = newOrg();
    const now = Date.now();
    const start = now - 2 * DAY_MS;
    const [first = ""] = await add(org, [{ title: "Report", not_before: iso(start), every: "1w" }]);
    await work(org, { outcome: "failed", failure: { class: "bug" } }, now);
    expect((await get(org, first)).not_before).not.toBe(iso(start));
    await reply(org, "ana", "edit_task", { task: first, title: "Reports" });
    await work(org, { outcome: "done" }, now + DAY_MS);
    expect(await get(org, (await get(org, first)).next ?? "")).toMatchObject({ title: "Reports", not_before: iso(start + 7 * DAY_MS) });
  });

  it("is followed when its last part finishes it, by one with no parts", async () => {
    const org = newOrg();
    const [whole = ""] = await add(org, [{ title: "Clean", every: "1d" }]);
    const asked = await reply(org, "bot", "ask_for_work", {});
    if (asked.outcome !== "task") throw new Error("nothing given");
    const split = await reply(org, "bot", "report_done", { lease: asked.lease.id, fence: asked.lease.fence, outcome: "decomposed", parts: [{ title: "Kitchen" }, { title: "Hall" }] });
    if (split.outcome !== "decomposed") throw new Error(split.outcome);
    await work(org, { outcome: "done" });
    expect((await get(org, whole)).next).toBeNull();
    // The other is not to be done after all, which finishes the whole too.
    const left = (await all(org)).find((t) => t.parent === whole && t.state === "open");
    await reply(org, "ana", "cancel_task", { task: left?.id ?? "" });
    const { state, next } = await get(org, whole);
    expect(state).toBe("done");
    expect(await get(org, next ?? "")).toMatchObject({ title: "Clean", state: "open", parent: null });
  });

  it("is followed once, though it is opened and done again", async () => {
    const org = newOrg();
    const [first = ""] = await add(org, [{ title: "Sweep", every: "1d" }]);
    await work(org, { outcome: "done" });
    const { next } = await get(org, first);
    await reply(org, "ana", "reopen_task", { task: first });
    expect(await work(org, { outcome: "done" })).toBe(first);
    expect((await get(org, first)).next).toBe(next);
    expect(await all(org)).toHaveLength(2);
  });

  it("ends when it is cancelled, or no longer repeats", async () => {
    const org = newOrg();
    const [a = "", b = ""] = await add(org, [{ title: "A", every: "1d" }, { title: "B", every: "1d" }]);
    await reply(org, "ana", "cancel_task", { task: a });
    expect(await reply(org, "ana", "edit_task", { task: b, every: null })).toMatchObject({ every: null });
    await work(org, { outcome: "done" });
    expect((await all(org)).map((t) => t.next)).toEqual([null, null]);
  });

  it("is reviewed each time, when its tags say so", async () => {
    const org = newOrg();
    const [first = ""] = await add(org, [{ title: "Ship", every: "1d", tags: ["prod"] }]);
    await work(org, { outcome: "done" });
    const second = (await get(org, first)).next ?? "";
    // The review of the first is not for whoever did it.
    expect(await work(org, { outcome: "done" }, Date.now() + 2 * DAY_MS)).toBe(second);
    const reviews = (await all(org)).filter((t) => t.origin === "review").map((t) => t.related_to);
    expect(reviews.sort()).toEqual([first, second].sort());
  });

  it("waits for room when too many tasks are new, and is followed then", async () => {
    const org = newOrg();
    const [first = ""] = await add(org, [{ title: "Dust", every: "1d" }]);
    const next = (db: OrgDb) => db.one<{ next: string | null }>("SELECT next FROM tasks WHERE id = ?", first)?.next;
    await inOrg(org, (db, call, state) => {
      changeState(db, call, first, "leased");
      changeState(db, call, first, "done");
      addRepeats(new OrgDb(state.storage.sql, 0), call);
      expect(next(db)).toBeNull();
    });
    // The next call that changes anything finds it.
    await reply(org, "ana", "add_note", { task: first, text: "Dusty again" });
    expect(await inOrg(org, next)).toMatch(/^tsk_/);
  });

  it("is not followed by a dry run", async () => {
    const org = newOrg();
    await add(org, [{ title: "Mop", every: "1d" }]);
    const asked = await reply(org, "bot", "ask_for_work", {});
    if (asked.outcome !== "task") throw new Error("nothing given");
    await run(org, "bot", "report_done", { lease: asked.lease.id, fence: asked.lease.fence, outcome: "done" }, { dryRun: true });
    expect(await all(org)).toHaveLength(1);
  });
});
