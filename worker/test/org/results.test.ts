// What came of tasks, and how it reaches whoever does what waits for them (worker/src/org/results.ts):
// questions and their answers, a task's inputs, and what only a person may answer.
import { describe, expect, it } from "vitest";
import { MOST, computeCid, type OrgOperationName } from "@todospace/spec";
import type { OrgCall } from "../../src/org/db.ts";
import { newOrg, reply, run, type Body } from "./harness.ts";

const PERSON: { as: Partial<OrgCall> } = { as: { person: true } };

/** Why a call is refused. */
async function refused<N extends OrgOperationName>(org: string, actor: string, name: N, body: Body<N>, opts: { as?: Partial<OrgCall>; dryRun?: boolean } = {}): Promise<Record<string, unknown>> {
  const r = await run(org, actor, name, body, opts);
  return r.ok ? { ok: true } : { code: r.error.code, message: r.error.message, ...(JSON.parse(r.error.detail_json) as object) };
}

async function report(org: string, tasks: Body<"report_needed">["tasks"]): Promise<string[]> {
  return (await reply(org, "ana", "report_needed", { tasks })).created.map((c) => c.id);
}

async function given(org: string, actor: string, body: Body<"ask_for_work"> = {}) {
  const r = await reply(org, actor, "ask_for_work", body);
  if (r.outcome !== "task") throw new Error(r.reason);
  return { task: r.task, on: { lease: r.lease.id, fence: r.lease.fence } };
}

const CHOICES = ["Postgres", "SQLite", "Files"];

describe("a task that asks something", () => {
  it("is done only with an answer, which goes to whoever does what waits for it", async () => {
    const org = newOrg();
    const [which, build] = await report(org, [
      { key: "which", title: "Which database?", asks: { choices: CHOICES } },
      { title: "Build it", after: ["which"] },
    ]);
    expect((await reply(org, "curt", "list_questions", {})).questions).toMatchObject([{ id: which, asks: { choices: CHOICES } }]);
    expect(await refused(org, "curt", "finish_task", { task: which! })).toMatchObject({ code: "validation_failed", reason: "answer_needed", choices: CHOICES });
    expect(await refused(org, "curt", "finish_task", { task: which!, result: {} })).toMatchObject({ reason: "answer_needed" });
    expect(await refused(org, "curt", "finish_task", { task: which!, result: { choice: "Oracle" } })).toMatchObject({ reason: "not_a_choice" });
    await reply(org, "curt", "finish_task", { task: which!, result: { choice: "SQLite", text: "One file is enough" } });
    expect((await reply(org, "curt", "list_questions", {})).questions).toEqual([]);

    const { task } = await given(org, "bot");
    expect(task).toMatchObject({
      id: build,
      asks: null,
      inputs: [{ id: which, title: "Which database?", state: "done", part_of: null, by: "curt", result: { choice: "SQLite", text: "One file is enough" }, notes: null, evidence: [] }],
      inputs_cut: false,
    });
    expect((await reply(org, "bot", "list_my_leases", {})).leases[0]?.task.inputs).toEqual(task.inputs);
    expect((await reply(org, "mia", "list_attempts", { task: which! })).attempts[0]?.result).toEqual({ choice: "SQLite", text: "One file is enough" });
    expect((await reply(org, "mia", "search_tasks", { text: "one file" })).tasks.map((t) => t.id)).toEqual([which]);
  });

  it("takes an answer of one's own, in words, and a worker's in its report", async () => {
    const org = newOrg();
    const [which, why] = await report(org, [{ title: "Which?", asks: { choices: CHOICES } }, { title: "Why?", asks: {} }]);
    await reply(org, "curt", "finish_task", { task: which!, result: { text: "None: ask again in May" } });
    const { task, on } = await given(org, "bot");
    expect(task.id).toBe(why);
    expect(await refused(org, "bot", "report_done", { ...on, outcome: "done", notes: "Done" })).toMatchObject({ reason: "answer_needed" });
    // The lease is still theirs, to report it as it should be.
    expect(await reply(org, "bot", "report_done", { ...on, outcome: "done", result: { text: "Because" } })).toMatchObject({ outcome: "done" });
  });

  it("asks what its reporter last said, each choice once, and again when it repeats", async () => {
    const org = newOrg();
    expect(await refused(org, "ana", "report_needed", { tasks: [{ title: "Which?", asks: { choices: ["a", "a"] } }] })).toMatchObject({ reason: "duplicate_choice" });
    const [task] = await report(org, [{ title: "Go on?", every: "1w" }]);
    expect((await reply(org, "ana", "edit_task", { task: task!, asks: { choices: ["yes", "no"] } })).asks).toEqual({ choices: ["yes", "no"] });
    expect((await reply(org, "ana", "edit_task", { task: task!, asks: null })).asks).toBeNull();
    await reply(org, "ana", "edit_task", { task: task!, asks: { choices: ["yes", "no"] } });
    await reply(org, "curt", "finish_task", { task: task!, result: { choice: "yes" } });
    const next = (await reply(org, "ana", "get_task", { task: task! })).next;
    expect((await reply(org, "ana", "get_task", { task: next! })).asks).toEqual({ choices: ["yes", "no"] });
  });

  it("is split only if one of its parts asks", async () => {
    const org = newOrg();
    await report(org, [{ title: "Which?", asks: {} }]);
    const { on } = await given(org, "bot");
    expect(await refused(org, "bot", "report_done", { ...on, outcome: "decomposed", parts: [{ title: "Look" }] })).toMatchObject({ reason: "answer_needed" });
    expect(await reply(org, "bot", "report_done", { ...on, outcome: "decomposed", parts: [{ key: "look", title: "Look" }, { title: "Choose", asks: {}, after: ["look"] }] })).toMatchObject({ outcome: "decomposed" });
  });
});

describe("a task's inputs", () => {
  it("are what came of all it waited for, its parent's and their parts, and of nothing unfinished", async () => {
    const org = newOrg();
    const [first, second, , later] = await report(org, [
      { key: "first", title: "First", queue: "a" },
      { key: "second", title: "Second", queue: "b" },
      { title: "Whole", queue: "c", after: ["first", "second"] },
      { title: "Later", queue: "d" },
    ]);
    const split = await given(org, "bot", { queues: ["a"] });
    const { parts } = (await reply(org, "bot", "report_done", { ...split.on, outcome: "decomposed", notes: "Two", parts: [{ title: "One half" }, { title: "Other half" }] })) as { parts: string[] };
    await reply(org, "bot", "finish_task", { task: parts[0]!, result: { text: "Left" }, notes: "Easy" });
    await reply(org, "bot", "finish_task", { task: parts[1]! });
    await reply(org, "ana", "cancel_task", { task: second! });
    const whole = await given(org, "bot", { queues: ["c"] });
    const { parts: inner } = (await reply(org, "bot", "report_done", { ...whole.on, outcome: "decomposed", parts: [{ title: "Part" }] })) as { parts: string[] };
    const { task } = await given(org, "eve", { queues: ["c"] });
    expect(task.id).toBe(inner[0]);
    const all = (await reply(org, "eve", "list_inputs", { task: task.id })).inputs;
    expect(all.map((i) => [i.title, i.state, i.part_of, i.by, i.result, i.notes])).toEqual([
      ["First", "done", null, "bot", null, "Two"],
      ["Second", "cancelled", null, null, null, null],
      ["One half", "done", first, "bot", { text: "Left" }, "Easy"],
      ["Other half", "done", first, "bot", null, null],
    ]);
    // What somebody said a result of comes first in what goes with the task.
    expect(task.inputs.map((i) => i.title)).toEqual(["One half", "First", "Second", "Other half"]);
    const page = await reply(org, "eve", "list_inputs", { task: task.id, limit: 3 });
    expect((await reply(org, "eve", "list_inputs", { task: task.id, after: page.next! })).inputs.map((i) => i.title)).toEqual(["Other half"]);
    expect((await reply(org, "eve", "list_inputs", { task: later! })).inputs).toEqual([]);
    expect(await refused(org, "eve", "list_inputs", { task: "tsk_none" })).toMatchObject({ code: "not_found" });
  });

  it("are cut to what there is room for, which the task says, and whole in list_inputs", async () => {
    const org = newOrg();
    const n = MOST.inputs + 2;
    const ids = await report(org, [...Array.from({ length: n }, (_, i) => ({ key: `k${String(i)}`, title: `T${String(i)}` })), { title: "Last", after: Array.from({ length: n }, (_, i) => `k${String(i)}`) }]);
    for (const task of ids.slice(0, n)) await reply(org, "bot", "finish_task", { task, result: { text: "r".repeat(1000) }, notes: "n".repeat(1000), evidence: [{ kind: "url", ref: "https://example.com/1" }] });
    const { task } = await given(org, "bot");
    expect(task.inputs).toHaveLength(MOST.inputs);
    expect(task.inputs_cut).toBe(true);
    expect(JSON.stringify(task.inputs).length).toBeLessThan(MOST.inputs_characters * 2);
    const { inputs } = await reply(org, "bot", "list_inputs", { task: task.id });
    expect(inputs).toHaveLength(n);
    expect(inputs.every((i) => i.result?.text?.length === 1000 && i.notes?.length === 1000)).toBe(true);
  });

  it("have the last result of a task that was opened and done again", async () => {
    const org = newOrg();
    const [first] = await report(org, [{ key: "a", title: "A" }, { title: "B", after: ["a"] }]);
    await reply(org, "bot", "finish_task", { task: first!, result: { text: "wrong" } });
    await reply(org, "ana", "reopen_task", { task: first! });
    await reply(org, "bot", "finish_task", { task: first!, result: { text: "right" } });
    expect((await given(org, "bot")).task.inputs).toMatchObject([{ result: { text: "right" } }]);
  });

  it("show what a short 256t link holds, and no CID that names nothing is taken", async () => {
    const org = newOrg();
    const [first] = await report(org, [{ key: "a", title: "A" }, { title: "B", after: ["a"] }]);
    const cid = await computeCid("port 8443");
    const long = await computeCid("x".repeat(100));
    const bad = { evidence: [{ kind: "cid" as const, ref: long.slice(0, 40) }] };
    expect(await refused(org, "bot", "finish_task", { task: first!, ...bad })).toMatchObject({ code: "validation_failed", reason: "bad_cid" });
    expect(await refused(org, "bot", "add_note", { task: first!, text: "See", ...bad })).toMatchObject({ reason: "bad_cid" });
    const evidence = [{ kind: "cid" as const, ref: `t256:${cid}.txt` }, { kind: "cid" as const, ref: long }];
    await reply(org, "bot", "finish_task", { task: first!, evidence });
    expect((await given(org, "bot")).task.inputs[0]?.evidence).toEqual([{ ...evidence[0], text: "port 8443" }, { ...evidence[1], text: null }]);
  });

  it("go with the note a rule's task leaves on the one it is about", async () => {
    const org = newOrg();
    await reply(org, "ana", "set_policy", { kind: "rule", research_after: 1 } as Body<"set_policy">);
    const [task] = await report(org, [{ title: "Hard" }]);
    const { on } = await given(org, "bot");
    const failed = await reply(org, "bot", "report_done", { ...on, outcome: "failed", failure: { class: "blocked_by_missing_info" } });
    if (failed.outcome !== "failed" || failed.added[0] === undefined) throw new Error("nothing was added");
    await reply(org, "ria", "finish_task", { task: failed.added[0].id, result: { text: "It is on port 8443" } });
    expect((await reply(org, "bot", "list_notes", { task: task! })).notes[0]?.text).toContain("It is on port 8443");
  });
});

describe("a capability for people only", () => {
  it("is offered, and what needs it done, by a person and no agent, whatever implies it", async () => {
    const org = newOrg();
    await reply(org, "ana", "set_capability", { capability: "decides", also_called: ["owner"], people_only: true });
    await reply(org, "ana", "set_capability", { capability: "all", implies: ["decides", "ts"] });
    const [which] = await report(org, [{ title: "Which?", needs: ["owner"], asks: {} }, { title: "Types", needs: ["ts"] }]);
    const agent = { reason: "people_only", code: "forbidden" };
    expect(await refused(org, "curt/laptop", "ask_for_work", { status: { capabilities: ["decides"] } })).toMatchObject({ ...agent, people_only: ["decides"] });
    expect(await refused(org, "curt/laptop", "finish_task", { task: which!, result: { text: "Mine" } })).toMatchObject(agent);
    expect((await reply(org, "curt/laptop", "list_questions", {})).questions).toEqual([]);
    expect((await given(org, "curt/laptop", { status: { capabilities: ["all"], max_tasks: 5 } })).task.title).toBe("Types");
    expect(await reply(org, "curt/laptop", "ask_for_work", { status: { capabilities: ["all"], max_tasks: 5 } })).toMatchObject({ outcome: "try_again_later" });

    const seen = await run(org, "curt", "list_questions", {}, PERSON);
    expect(seen.ok && (JSON.parse(seen.json) as { questions: { id: string }[] }).questions.map((q) => q.id)).toEqual([which]);
    // Granted other things only, they may not either.
    expect(await refused(org, "curt", "finish_task", { task: which!, result: { text: "Yes" } }, { as: { person: true, capabilities: ["ts"] } })).toMatchObject({ reason: "capability_not_granted" });
    expect(await refused(org, "curt", "finish_task", { task: which!, result: { text: "Yes" } }, PERSON)).toEqual({ ok: true });
  });

  it("is another's than an agent's own account, where an owner names the members who have it", async () => {
    const org = newOrg();
    await reply(org, "ana", "set_capability", { capability: "curt-decides", also_called: ["owner"], only_members: ["curt", "curt"] });
    await reply(org, "ana", "set_capability", { capability: "all", implies: ["curt-decides", "ts"] });
    const [which] = await report(org, [{ title: "Which?", needs: ["owner"], asks: {} }, { title: "Types", needs: ["ts"] }]);
    const theirs = { code: "forbidden", reason: "members_only" };
    // Duet has an account of its own, is limited to nothing, and passes for a person by its device.
    const answer = { task: which!, result: { text: "Mine" } };
    expect(await refused(org, "duet", "finish_task", answer, PERSON)).toMatchObject(theirs);
    expect(await refused(org, "duet", "ask_for_work", { status: { capabilities: ["curt-decides"] } }, PERSON)).toMatchObject({ ...theirs, members_only: ["curt-decides"] });
    expect(await refused(org, "duet/phone", "finish_task", answer)).toMatchObject(theirs);
    expect((await reply(org, "duet", "list_questions", {})).questions).toEqual([]);
    const offering = { status: { capabilities: ["all"], max_tasks: 5 } };
    expect((await given(org, "duet", offering)).task.title).toBe("Types");
    expect(await reply(org, "duet", "ask_for_work", offering)).toMatchObject({ outcome: "try_again_later" });

    expect((await reply(org, "curt", "list_questions", {})).questions.map((q) => q.id)).toEqual([which]);
    expect((await reply(org, "mia", "list_capabilities", {})).capabilities.map((c) => c.only_members)).toEqual([null, ["curt"]]);
    // With both, an agent on Curt's own account may not either.
    await reply(org, "ana", "set_capability", { capability: "curt-decides", also_called: ["owner"], only_members: ["curt"], people_only: true });
    expect(await refused(org, "curt/laptop", "finish_task", answer)).toMatchObject({ reason: "people_only" });
    expect(await refused(org, "duet", "finish_task", answer, PERSON)).toMatchObject(theirs);
    expect(await refused(org, "curt", "finish_task", answer, PERSON)).toEqual({ ok: true });
  });

  it("is kept from an agent that held such work when it became so", async () => {
    const org = newOrg();
    await report(org, [{ title: "Which?", needs: ["decides"] }]);
    const { on } = await given(org, "curt/laptop", { status: { capabilities: ["decides"] } });
    await reply(org, "ana", "set_capability", { capability: "decides", people_only: true });
    expect(await refused(org, "curt/laptop", "report_done", { ...on, outcome: "done" })).toMatchObject({ reason: "people_only" });
    expect(await reply(org, "curt/laptop", "report_done", { ...on, outcome: "failed", failure: { class: "wrong_capability" } })).toMatchObject({ outcome: "failed" });
  });
});
