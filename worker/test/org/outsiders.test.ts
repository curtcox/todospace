// What people who are no members may report to a public organization (worker/src/org/outsiders.ts), and
// having someone decide on it first. worker/test/public.test.ts has who may call, through the app.
import { describe, expect, it } from "vitest";
import { DAY_MS, FROM_OUTSIDERS, OPERATION_BY_NAME, keysOf, type NewTaskInput, type OrgOperationName } from "@todospace/spec";
import { newOrg as anyOrg, parseReply, reply, run, type Body } from "./harness.ts";

/** One whose default queue is open to people who are no members. */
async function newOrg(): Promise<string> {
  const org = anyOrg();
  await reply(org, "ana", "create_queue", { queue: "default", outsiders: true });
  return org;
}
const outside = <N extends OrgOperationName>(org: string, who: string, name: N, body: Body<N>) => run(org, who, name, body, { as: { outsider: true } });
const report = (org: string, who: string, tasks: NewTaskInput[], opts: { now?: number; dryRun?: boolean } = {}) => run(org, who, "report_needed", { tasks }, { ...opts, as: { outsider: true } });
const some = (n: number): NewTaskInput[] => Array.from({ length: n }, (_, i) => ({ title: `Task ${String(i)}` }));
const refused = async (r: ReturnType<typeof run>) => {
  const a = await r;
  if (a.ok) throw new Error("it was not refused");
  return { code: a.error.code, ...(JSON.parse(a.error.detail_json) as Record<string, unknown>) };
};
const idOf = async (r: ReturnType<typeof report>): Promise<string> => {
  const a = await r;
  if (!a.ok) throw new Error(a.error.message);
  return parseReply("report_needed", a.json).created[0]!.id;
};
const get = (org: string, task: string) => reply(org, "ana", "get_task", { task });

describe("what outsiders report", () => {
  it("waits for an owner to accept it, and is then given out like any other", async () => {
    const org = await newOrg();
    const theirs = await idOf(report(org, "cy/laptop", [{ title: "Typo", body: "In the docs" }]));
    expect(await get(org, theirs)).toMatchObject({ state: "reported", view: null, reported_by: "cy/laptop", by_outsider: true, body: "In the docs" });
    expect(await reply(org, "bot", "ask_for_work", {})).toMatchObject({ outcome: "try_again_later" });
    expect(await refused(run(org, "bot", "finish_task", { task: theirs }))).toMatchObject({ code: "conflict", reason: "not_accepted" });
    const { by_state } = await reply(org, "ana", "get_outstanding", {});
    expect(by_state.find((s) => s.state === "reported")?.count).toBe(1);
    // Nor does it say when work will be done; what waits for it can't either.
    await reply(org, "bo", "report_needed", { tasks: [{ title: "Later", after: [theirs] }] });
    expect(await reply(org, "ana", "forecast", {})).toMatchObject({ tasks: 0, left_out: 1 });

    expect(await reply(org, "ana", "accept_task", { task: theirs, importance: 5 })).toMatchObject({ id: theirs, state: "open", view: "ready", importance: 5, by_outsider: true });
    expect(await reply(org, "bot", "ask_for_work", {})).toMatchObject({ outcome: "task", task: { id: theirs } });
    expect(await refused(run(org, "ana", "accept_task", { task: theirs }))).toMatchObject({ code: "conflict", reason: "not_waiting", state: "leased" });
    expect((await reply(org, "ana", "list_events", { task: theirs })).events.map((e) => e.type)).toEqual(expect.arrayContaining(["task.reported", "task.accepted"]));
    const { created } = await reply(org, "bo", "report_needed", { tasks: some(1) });
    expect(await get(org, created[0]!.id)).toMatchObject({ state: "open", by_outsider: false });
  });

  it("wakes whoever waits for work once it is accepted", async () => {
    const org = await newOrg();
    const task = await idOf(report(org, "cy", some(1)));
    const asked = run(org, "bot", "ask_for_work", { wait_s: 10 });
    await reply(org, "ana", "accept_task", { task });
    const got = await asked;
    expect(got.ok && parseReply("ask_for_work", got.json)).toMatchObject({ outcome: "task", task: { id: task } });
  });

  it("is a title and what goes with it, one at a time, and no hint of what is there", async () => {
    const org = await newOrg();
    const { created } = await reply(org, "bo", "report_needed", { tasks: [{ title: "Typo" }] });
    const other = created[0]!.id;
    const given: Required<Omit<NewTaskInput, (typeof FROM_OUTSIDERS)[number]>> = { needs: ["x"], importance: 5, value_curve: { kind: "standard" }, not_before: "2030-01-01T00:00:00Z", every: "1w", est: { p50: 1 }, after: [other], after_external: [{ source: "x", id: "1" }], parent: other, related_to: other, external: { source: "x", id: "1" }, tags: ["x"], asks: {} };
    for (const f of keysOf(given)) expect(await refused(report(org, "cy", [{ title: "T", [f]: given[f] }])), f).toMatchObject({ code: "validation_failed", reason: "fields_for_members", fields: [f] });
    expect(await refused(report(org, "cy", some(2)))).toMatchObject({ code: "validation_failed", reason: "one_at_a_time" });
    const same = await report(org, "cy", [{ title: "Typo" }]);
    expect(same.ok && parseReply("report_needed", same.json).created[0]).toMatchObject({ state: "reported", possible_duplicate_of: null });
  });

  it("goes only to the queues an owner has opened, none at first", async () => {
    const org = anyOrg();
    expect(await refused(report(org, "cy", some(1)))).toMatchObject({ code: "forbidden_queue", queues: [] });
    await reply(org, "ana", "create_queue", { queue: "default", outsiders: true });
    // Declaring default leaves the others as free as they were.
    await reply(org, "bo", "report_needed", { tasks: [{ title: "T", queue: "anything" }] });
    await reply(org, "ana", "create_queue", { queue: "docs" });
    expect(await refused(report(org, "cy", [{ title: "T", queue: "docs" }]))).toMatchObject({ code: "forbidden_queue", queue: "docs", queues: ["default"] });
    await reply(org, "ana", "create_queue", { queue: "docs", outsiders: true });
    await idOf(report(org, "cy", [{ title: "T", queue: "docs" }]));
    // Described again without saying, it stays open.
    expect(await reply(org, "ana", "create_queue", { queue: "docs", description: "Docs" })).toMatchObject({ outsiders: true });
    await reply(org, "ana", "create_queue", { queue: "docs", outsiders: false });
    expect(await refused(report(org, "cy", [{ title: "T", queue: "docs" }]))).toMatchObject({ code: "forbidden_queue" });
  });

  it("is theirs to read, and to cancel until it is accepted, with any of their agents", async () => {
    const org = await newOrg();
    const { created } = await reply(org, "bo", "report_needed", { tasks: some(1) });
    const [mine, yours, taken] = [await idOf(report(org, "cy/one", some(1))), await idOf(report(org, "di", some(1))), await idOf(report(org, "cy", some(1)))];
    const list = await outside(org, "cy/two", "list_tasks", {});
    expect(list.ok && parseReply("list_tasks", list.json).tasks.map((t) => t.id)).toEqual([taken, mine]);
    expect((await outside(org, "cy/two", "get_task", { task: mine })).ok).toBe(true);
    for (const task of [created[0]!.id, yours, "tsk_00000000000000000000000000"]) {
      expect(await refused(outside(org, "cy", "get_task", { task })), task).toMatchObject({ code: "not_found" });
      expect(await refused(outside(org, "cy", "cancel_task", { task })), task).toMatchObject({ code: "not_found" });
    }
    await reply(org, "ana", "accept_task", { task: taken });
    expect(await refused(outside(org, "cy", "cancel_task", { task: taken }))).toMatchObject({ code: "conflict", reason: "accepted" });
    const cancelled = await outside(org, "cy/two", "cancel_task", { task: mine });
    expect(cancelled.ok && parseReply("cancel_task", cancelled.json)).toEqual({ cancelled: [mine] });
    expect(await refused(outside(org, "cy", "cancel_task", { task: mine }))).toMatchObject({ reason: "finished" });
    expect(await reply(org, "ana", "cancel_task", { task: yours, reason: "Not wanted" }).catch(() => null)).toBeNull();
    expect((await run(org, "ana", "cancel_task", { task: yours }, { as: { others: true } })).ok).toBe(true);
  });

  it("is so many tasks a day, from each with all their agents and from all of them", async () => {
    const org = await newOrg();
    const now = Date.now();
    await reply(org, "ana", "set_policy", { kind: "rule", outsider_a_day: 2, outsiders_a_day: 3 });
    await reply(org, "bo", "report_needed", { tasks: some(9) });
    await idOf(report(org, "cy/one", some(1), { now }));
    await idOf(report(org, "cy/two", some(1), { now: now + 60_000 }));
    expect(await refused(report(org, "cy", some(1), { now: now + 60_000 }))).toEqual({ code: "rate_limited", limit: 2, retry_after_s: DAY_MS / 1000 - 60 });
    expect(await refused(report(org, "cy", some(1), { now, dryRun: true }))).toMatchObject({ code: "rate_limited" });
    await idOf(report(org, "di", some(1), { now: now + 60_000 }));
    expect(await refused(report(org, "ed", some(1), { now: now + 60_000 }))).toMatchObject({ code: "rate_limited", limit: 3 });
    // A day after the first there is room for as many as it was.
    await idOf(report(org, "cy", some(1), { now: now + DAY_MS }));
    await reply(org, "ana", "set_policy", { kind: "rule", outsiders_a_day: 0 });
    expect(await refused(report(org, "ed", some(1), { now: now + 3 * DAY_MS }))).toMatchObject({ code: "forbidden", limit: 0 });
  });

  it("is nothing from those an owner has blocked, whichever agent they use", async () => {
    const org = await newOrg();
    const before = await idOf(report(org, "cy/laptop", some(1)));
    expect(await reply(org, "ana", "block_reporter", { reporter: "cy/laptop", reason: "Spam" })).toMatchObject({ reporter: "cy", reason: "Spam", blocked_by: "ana" });
    for (const who of ["cy", "cy/phone"]) expect(await refused(report(org, who, some(1)))).toEqual({ code: "forbidden", reason: "reporter_blocked" });
    await idOf(report(org, "cyd", some(1)));
    expect((await reply(org, "ana", "list_blocked_reporters", {})).blocked.map((b) => b.reporter)).toEqual(["cy"]);
    expect((await get(org, before)).state).toBe("reported");
    // Whoever has since become a member is not held to it.
    await reply(org, "cy", "report_needed", { tasks: some(1) });
    expect(await reply(org, "ana", "unblock_reporter", { reporter: "cy" })).toEqual({ unblocked: "cy" });
    await idOf(report(org, "cy", some(1)));
    expect(await run(org, "ana", "unblock_reporter", { reporter: "cy" })).toMatchObject({ ok: false, error: { code: "not_found" } });
  });
});

describe("accepting", () => {
  it("is for owners", () => {
    expect(OPERATION_BY_NAME.get("accept_task")).toMatchObject({ scope: "admin:tasks" });
  });
});
