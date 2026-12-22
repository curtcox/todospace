// What is said of a task (worker/src/org/notes.ts): notes on it, and what each attempt reported.
import { describe, expect, it } from "vitest";
import { eventsOf, newOrg, reply, run } from "./harness.ts";

const evidence = [{ kind: "url" as const, ref: "https://example.com/build/7" }];

describe("notes on a task", () => {
  it("are listed newest first, counted, and found by search, whatever the task's state", async () => {
    const org = newOrg();
    const [task = ""] = (await reply(org, "ana", "report_needed", { tasks: [{ title: "Fix the build" }] })).created.map((c) => c.id);
    const first = await reply(org, "bot", "add_note", { task, text: "The flake is in the linker", evidence });
    expect(first).toMatchObject({ by: "bot", text: "The flake is in the linker", evidence });
    await reply(org, "ana", "cancel_task", { task });
    await reply(org, "ana", "add_note", { task, text: "Not worth it" });
    expect(await reply(org, "mia", "get_task", { task })).toMatchObject({ state: "cancelled", notes: 2 });
    const page = await reply(org, "mia", "list_notes", { task, limit: 1 });
    expect(page.notes.map((n) => [n.by, n.text, n.evidence])).toEqual([["ana", "Not worth it", []]]);
    expect(await reply(org, "mia", "list_notes", { task, before: page.next! })).toEqual({ notes: [first], next: null });
    expect((await reply(org, "mia", "search_tasks", { text: "linker flake" })).tasks.map((t) => t.id)).toEqual([task]);
    expect((await eventsOf(org)).at(-1)).toMatchObject({ type: "task.noted", actor: "ana" });
  });

  it("are not kept on a dry run, nor on a task there is not", async () => {
    const org = newOrg();
    const [task = ""] = (await reply(org, "ana", "report_needed", { tasks: [{ title: "A" }] })).created.map((c) => c.id);
    expect((await run(org, "bot", "add_note", { task, text: "x" }, { dryRun: true })).ok).toBe(true);
    expect(await reply(org, "mia", "list_notes", { task })).toEqual({ notes: [], next: null });
    for (const [name, body] of [["add_note", { task: "tsk_none", text: "x" }], ["list_notes", { task: "tsk_none" }], ["list_attempts", { task: "tsk_none" }]] as const) {
      expect(await run(org, "bot", name, body), name).toMatchObject({ ok: false, error: { code: "not_found" } });
    }
  });
});

describe("attempts at a task", () => {
  it("say how each ended and what its worker reported, late reports too", async () => {
    const org = newOrg();
    const [task = ""] = (await reply(org, "ana", "report_needed", { tasks: [{ title: "A" }] })).created.map((c) => c.id);
    const ask = async (who: string) => {
      const given = await reply(org, who, "ask_for_work", {});
      if (given.outcome !== "task") throw new Error("nothing given");
      return { lease: given.lease.id, fence: given.lease.fence };
    };
    await reply(org, "bot", "release", { ...(await ask("bot")), reason: "no access" });
    const failure = { class: "environment" as const, detail: "no disk" };
    await reply(org, "bot", "report_done", { ...(await ask("bot")), outcome: "failed", failure, notes: "half way", evidence, effort_h: 0.5 });
    // Ready again at once, for the next worker.
    await reply(org, "ana", "edit_task", { task, not_before: null });
    const late = await ask("eve");
    expect(await reply(org, "mia", "list_attempts", { task, limit: 1 })).toMatchObject({ attempts: [{ number: 3, worker: "eve", ended_at: null, outcome: null }], next: 3 });
    await reply(org, "ana", "cancel_task", { task });
    expect((await run(org, "eve", "report_done", { ...late, outcome: "done", notes: "did it" })).ok).toBe(false);
    const { attempts, next } = await reply(org, "mia", "list_attempts", { task });
    expect(next).toBeNull();
    expect(attempts).toMatchObject([
      { number: 3, worker: "eve", outcome: "revoked", notes: null, evidence: [], failure: null, late_report: { report: { outcome: "done", notes: "did it" } } },
      { number: 2, worker: "bot", outcome: "failed", notes: "half way", evidence, failure, effort_h: 0.5, late_report: null },
      { number: 1, worker: "bot", outcome: "released", notes: "no access" },
    ]);
  });
});
