// What people who are no members may report to a public organization (worker/src/org/outsiders.ts), and
// having someone decide on it first. worker/test/public.test.ts has who may call, through the app.
import { describe, expect, it } from "vitest";
import { DAY_MS, FOR_MEMBERS, type NewTaskInput } from "@todospace/spec";
import { newOrg, parseReply, reply, run } from "./harness.ts";

const report = (org: string, who: string, tasks: NewTaskInput[], opts: { now?: number; dryRun?: boolean } = {}) => run(org, who, "report_needed", { tasks }, { ...opts, as: { outsider: true } });
const some = (n: number): NewTaskInput[] => Array.from({ length: n }, (_, i) => ({ title: `Task ${String(i)}` }));
const refused = async (r: ReturnType<typeof report>) => {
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
  it("says so, and can be worked on at once", async () => {
    const org = newOrg();
    const theirs = await idOf(report(org, "cy/laptop", [{ title: "Typo", needs: ["docs"], tags: ["web"] }]));
    expect(await get(org, theirs)).toMatchObject({ reported_by: "cy/laptop", by_outsider: true, view: "ready" });
    const { created } = await reply(org, "bo", "report_needed", { tasks: some(1) });
    expect(await get(org, created[0]!.id)).toMatchObject({ by_outsider: false });
  });

  it("is not how much it matters, nor what holds up or takes the place of other tasks", async () => {
    const org = newOrg();
    const [first] = (await reply(org, "bo", "report_needed", { tasks: some(1) })).created;
    const given: Required<Pick<NewTaskInput, (typeof FOR_MEMBERS)[number]>> = { importance: 5, value_curve: { kind: "standard" }, every: "1w", parent: first!.id, external: { source: "x", id: "1" } };
    for (const f of FOR_MEMBERS) expect(await refused(report(org, "cy", [{ title: "T", [f]: given[f] }])), f).toMatchObject({ code: "validation_failed", reason: "fields_for_members", fields: [f] });
    // It may wait for others, or be about one.
    expect(await get(org, await idOf(report(org, "cy", [{ title: "T", after: [first!.id], related_to: first!.id }])))).toMatchObject({ after: [first!.id], view: "blocked" });
  });

  it("is so many tasks a day, from each with all their agents and from all of them", async () => {
    const org = newOrg();
    const now = Date.now();
    await reply(org, "ana", "set_policy", { kind: "rule", outsider_a_day: 3, outsiders_a_day: 5 });
    await reply(org, "bo", "report_needed", { tasks: some(9) });
    expect(await refused(report(org, "cy", some(4), { now }))).toEqual({ code: "forbidden", reason: "outsider_limit", limit: 3 });
    await idOf(report(org, "cy/one", some(1), { now }));
    await idOf(report(org, "cy/two", some(2), { now: now + 60_000 }));
    expect(await refused(report(org, "cy", some(1), { now: now + 60_000 }))).toEqual({ code: "rate_limited", limit: 3, retry_after_s: DAY_MS / 1000 - 60 });
    expect(await refused(report(org, "cy", some(1), { now, dryRun: true }))).toMatchObject({ code: "rate_limited" });
    await idOf(report(org, "di", some(2), { now: now + 60_000 }));
    expect(await refused(report(org, "ed", some(1), { now: now + 60_000 }))).toMatchObject({ code: "rate_limited", limit: 5 });
    // A day after the first there is room for as many as it was.
    await idOf(report(org, "cy", some(1), { now: now + DAY_MS }));
    await reply(org, "ana", "set_policy", { kind: "rule", outsiders_a_day: 0 });
    expect(await refused(report(org, "ed", some(1), { now: now + 3 * DAY_MS }))).toMatchObject({ code: "forbidden", limit: 0 });
  });

  it("is nothing from those an owner has blocked, whichever agent they use", async () => {
    const org = newOrg();
    const before = await idOf(report(org, "cy/laptop", some(1)));
    expect(await reply(org, "ana", "block_reporter", { reporter: "cy/laptop", reason: "Spam" })).toMatchObject({ reporter: "cy", reason: "Spam", blocked_by: "ana" });
    for (const who of ["cy", "cy/phone"]) expect(await refused(report(org, who, some(1)))).toEqual({ code: "forbidden", reason: "reporter_blocked" });
    await idOf(report(org, "cyd", some(1)));
    expect((await reply(org, "ana", "list_blocked_reporters", {})).blocked.map((b) => b.reporter)).toEqual(["cy"]);
    expect((await get(org, before)).state).toBe("open");
    // Whoever has since become a member is not held to it.
    await reply(org, "cy", "report_needed", { tasks: some(1) });
    expect(await reply(org, "ana", "unblock_reporter", { reporter: "cy" })).toEqual({ unblocked: "cy" });
    await idOf(report(org, "cy", some(1)));
    expect(await run(org, "ana", "unblock_reporter", { reporter: "cy" })).toMatchObject({ ok: false, error: { code: "not_found" } });
  });
});

describe("deciding on what outsiders report", () => {
  const reviewer = { status: { capabilities: ["review"], max_tasks: 4 } };
  async function decided() {
    const org = newOrg();
    await reply(org, "ana", "set_policy", { kind: "rule", vet_outsiders: 1, max_task_h: 8, a_day: 0 });
    const task = await idOf(report(org, "cy", [{ title: "Rewrite it", queue: "docs", est: { p50: 40 } }]));
    const got = await reply(org, "bot", "ask_for_work", reviewer);
    if (got.outcome !== "task") throw new Error(got.reason);
    return { org, task, vet: got.task, on: { lease: got.lease.id, fence: got.lease.fence } };
  }

  it("comes first, for someone who offers review, though rules may add no more", async () => {
    const { org, task, vet, on } = await decided();
    expect(vet).toMatchObject({ title: "Decide on: Rewrite it", origin: "vet", related_to: task, queue: "docs", needs: ["review"], by_outsider: false });
    expect(await get(org, task)).toMatchObject({ view: "blocked", after: [vet.id] });
    await reply(org, "bot", "report_done", { ...on, outcome: "done" });
    expect(await get(org, task)).toMatchObject({ view: "ready" });
    const { created } = await reply(org, "bo", "report_needed", { tasks: some(1) });
    expect(await get(org, created[0]!.id)).toMatchObject({ view: "ready", after: [] });
  });

  it("lets whoever does it cancel the task, and nobody else", async () => {
    const { org, task, vet } = await decided();
    expect(await run(org, "sam", "cancel_task", { task })).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect(await run(org, "bot", "edit_task", { task, title: "Mine" })).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect(await reply(org, "bot", "cancel_task", { task, reason: "Not wanted" })).toEqual({ cancelled: [task, vet.id] });
    expect((await reply(org, "bot", "list_my_leases", {})).leases).toEqual([]);
  });

  it("comes before splitting it", async () => {
    const org = newOrg();
    await reply(org, "ana", "set_policy", { kind: "rule", vet_outsiders: 1, max_task_h: 8 });
    const task = await idOf(report(org, "cy", [{ title: "Rewrite it", est: { p50: 40 } }]));
    const [vet = "", split = ""] = (await get(org, task)).after;
    expect(await get(org, vet)).toMatchObject({ origin: "vet", view: "ready" });
    expect(await get(org, split)).toMatchObject({ origin: "decompose", after: [vet] });
    const { would_add } = await reply(org, "ana", "set_policy", { kind: "rule", vet_outsiders: 1 });
    expect(would_add).toEqual([{ id: task, title: "Rewrite it", rule: "vet" }]);
  });
});
