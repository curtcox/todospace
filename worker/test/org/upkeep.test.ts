// What a reporter or an owner may put right (worker/src/org/upkeep.ts): what becomes of the task, its
// parts, its holder and what waits for it, and who may.
import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { OrgOperationName } from "@todospace/spec";
import { checkGraph } from "../../src/org/graph.ts";
import { withMembers } from "../members.ts";
import { eventsOf, inOrg, newOrg, reply, run, stubOf, type Body } from "./harness.ts";

const report = async (org: string, who: string, tasks: Body<"report_needed">["tasks"]) => (await reply(org, who, "report_needed", { tasks })).created.map((c) => c.id);
const look = async (org: string, task: string) => {
  const { state, view } = await reply(org, "mia", "get_task", { task });
  return view ?? state;
};
const refused = async <N extends OrgOperationName>(org: string, who: string, name: N, body: Body<N>) => {
  const r = await run(org, who, name, body);
  return r.ok ? null : { code: r.error.code, reason: (JSON.parse(r.error.detail_json) as { reason?: string }).reason };
};
const sound = async (org: string) => expect(await inOrg(org, (db) => checkGraph(db, Date.now()))).toEqual([]);

/** Take the one ready task and split it in two, keeping the first. */
async function split(org: string, who: string) {
  const given = await reply(org, who, "ask_for_work", {});
  if (given.outcome !== "task") throw new Error("nothing to split");
  const done = await reply(org, who, "report_done", { lease: given.lease.id, fence: given.lease.fence, outcome: "decomposed", parts: [{ title: "P1" }, { title: "P2" }], keep_first: true });
  if (done.outcome !== "decomposed" || !done.lease) throw new Error("not split");
  return { parts: done.parts, lease: done.lease };
}

describe("cancel_task", () => {
  it("frees what waited for the task, takes it from its holder, and keeps their late report", async () => {
    const org = newOrg();
    const [a = "", b = ""] = await report(org, "ana", [{ key: "a", title: "A" }, { title: "B", after: ["a"] }]);
    const given = await reply(org, "bot", "ask_for_work", {});
    if (given.outcome !== "task") throw new Error("nothing given");
    expect(await reply(org, "ana", "cancel_task", { task: a, reason: "reported twice" })).toEqual({ cancelled: [a] });
    expect([await look(org, a), await look(org, b)]).toEqual(["cancelled", "ready"]);
    const { id: lease, fence } = given.lease;
    expect(await refused(org, "bot", "heartbeat", { lease, fence })).toMatchObject({ code: "lease_lost" });
    expect(await refused(org, "bot", "report_done", { lease, fence, outcome: "done" })).toMatchObject({ code: "lease_lost" });
    expect((await eventsOf(org)).map((e) => e.type).slice(-3)).toEqual(["lease.revoked", "task.cancelled", "report.late"]);
    expect(await refused(org, "ana", "cancel_task", { task: a })).toEqual({ code: "conflict", reason: "finished" });
    await sound(org);
  });

  it("cancels the unfinished parts of a split task, and does not call it done", async () => {
    const org = newOrg();
    const [a = ""] = await report(org, "ana", [{ title: "A" }]);
    const { parts, lease } = await split(org, "bot");
    await reply(org, "bot", "report_done", { lease: lease.id, fence: lease.fence, outcome: "done" });
    // The parts are the worker's reports, but parts of ana's task.
    expect(await reply(org, "ana", "cancel_task", { task: a })).toEqual({ cancelled: [a, parts[1]] });
    expect(await Promise.all([a, ...parts].map((t) => look(org, t)))).toEqual(["cancelled", "done", "cancelled"]);
    await sound(org);
  });

  it("changes nothing on a dry run, and wakes an ask waiting for what it frees", async () => {
    const org = newOrg();
    const [a = "", b = ""] = await report(org, "ana", [{ key: "a", title: "A", needs: ["ops"] }, { title: "B", after: ["a"] }]);
    expect((await run(org, "ana", "cancel_task", { task: a }, { dryRun: true })).ok).toBe(true);
    expect(await look(org, a)).toBe("ready");
    const waiting = reply(org, "bot", "ask_for_work", { wait_s: 20 });
    await reply(org, "ana", "cancel_task", { task: a });
    expect(await waiting).toMatchObject({ outcome: "task", task: { id: b } });
  });
});

describe("reopen_task", () => {
  it("blocks again what waits for the task, which can be given out", async () => {
    const org = newOrg();
    const [a = "", b = ""] = await report(org, "ana", [{ key: "a", title: "A" }, { title: "B", after: ["a"] }]);
    expect(await refused(org, "ana", "reopen_task", { task: a })).toEqual({ code: "conflict", reason: "not_finished" });
    await reply(org, "ana", "cancel_task", { task: a });
    expect(await reply(org, "ana", "reopen_task", { task: a })).toEqual({ reopened: [a] });
    expect([await look(org, a), await look(org, b)]).toEqual(["ready", "blocked"]);
    expect(await reply(org, "bot", "ask_for_work", {})).toMatchObject({ task: { id: a } });
    await sound(org);
  });

  it("opens a split task by its parts, whether it was done or cancelled", async () => {
    const org = newOrg();
    const [a = "", b = ""] = await report(org, "ana", [{ key: "a", title: "A" }, { title: "B", after: ["a"] }]);
    const { parts } = await split(org, "bot");
    const [p = "", q = ""] = parts;
    await reply(org, "ana", "cancel_task", { task: a });
    expect(await refused(org, "ana", "reopen_task", { task: a })).toEqual({ code: "conflict", reason: "has_parts" });
    expect(await reply(org, "ana", "reopen_task", { task: q })).toEqual({ reopened: [q, a] });
    expect(await Promise.all([a, b, p, q].map((t) => look(org, t)))).toEqual(["decomposed", "blocked", "cancelled", "ready"]);
    // Its last open part finishes it, and reopening one opens it again.
    const given = await reply(org, "bot", "ask_for_work", {});
    if (given.outcome !== "task") throw new Error("nothing given");
    await reply(org, "bot", "report_done", { lease: given.lease.id, fence: given.lease.fence, outcome: "done" });
    expect([await look(org, a), await look(org, b)]).toEqual(["done", "ready"]);
    await reply(org, "bot", "reopen_task", { task: q });
    expect([await look(org, a), await look(org, b)]).toEqual(["decomposed", "blocked"]);
    await sound(org);
  });
});

describe("reopening a part of a cancelled task", () => {
  it("is for whoever reported the whole, not only the part", async () => {
    const org = newOrg();
    const [a = ""] = await report(org, "ana", [{ title: "A" }]);
    const { parts } = await split(org, "bot");
    const [p = ""] = parts;
    await reply(org, "bot", "cancel_task", { task: p });
    // The whole still stands, so the part's own reporter may bring it back.
    expect(await reply(org, "bot", "reopen_task", { task: p })).toEqual({ reopened: [p] });
    await reply(org, "ana", "cancel_task", { task: a });
    expect(await refused(org, "bot", "reopen_task", { task: p })).toEqual({ code: "forbidden", reason: "not_your_task" });
    expect(await look(org, a)).toBe("cancelled");
    expect(await reply(org, "ana", "reopen_task", { task: p })).toEqual({ reopened: [p, a] });
    await sound(org);
  });
});

describe("edit_task", () => {
  const events = async (org: string) => (await reply(org, "mia", "list_events", {})).events;
  const found = async (org: string, text: string) => (await reply(org, "mia", "search_tasks", { text })).tasks.map((t) => t.id);

  it("changes only the fields given, and what the task is found by", async () => {
    const org = newOrg();
    const [a = ""] = await report(org, "ana", [{ title: "Paint the shed", body: "Green, twice", tags: ["garden"], est: { p50: 2, p90: 3 }, needs: ["paint"] }]);
    const before = await reply(org, "mia", "get_task", { task: a });
    const due = "2030-01-02T00:00:00.000Z";
    const now = await reply(org, "ana", "edit_task", { task: a, title: "Paint the fence", tags: ["wood"], value_curve: { kind: "deadline", due } });
    expect(now).toEqual({ ...before, title: "Paint the fence", tags: ["wood"], value_curve: { kind: "deadline", due }, due });
    expect(await Promise.all(["shed", "fence", "green"].map((w) => found(org, w)))).toEqual([[], [a], [a]]);
    const tagged = async (tag: string) => (await reply(org, "mia", "list_tasks", { tag })).tasks.length;
    expect([await tagged("garden"), await tagged("wood")]).toEqual([0, 1]);
    expect((await reply(org, "ana", "report_needed", { tasks: [{ title: "The fence: paint" }] })).created[0]?.possible_duplicate_of).toBe(a);
    expect((await events(org)).find((e) => e.type === "task.edited")?.data).toEqual({ changed: ["title", "value_curve", "tags"], was: { title: "Paint the shed", value_curve: { kind: "standard" }, tags: ["garden"] } });
  });

  it("takes away an estimate or a start with null, and says nothing when nothing changed", async () => {
    const org = newOrg();
    const [a = ""] = await report(org, "ana", [{ title: "A", body: "long", est: { p50: 2 }, needs: ["Go", "ts"], not_before: "2099-01-01T00:00:00Z" }]);
    expect(await reply(org, "ana", "edit_task", { task: a, est: null, not_before: null, body: "short" })).toMatchObject({ est: null, not_before: null, view: "ready", body: "short" });
    const [last] = await events(org);
    expect(last?.data).toEqual({ changed: ["body", "not_before", "est"], was: { not_before: "2099-01-01T00:00:00.000Z", est: { p50_h: 2, p90_h: null } } });
    await reply(org, "ana", "edit_task", { task: a, title: "A", needs: ["ts", "go"] });
    await reply(org, "ana", "edit_task", { task: a });
    expect((await events(org))[0]?.seq).toBe(last?.seq);
  });

  it("gives the task to whoever waits for one like it is now, in its new place", async () => {
    const org = newOrg();
    const [a = "", b = ""] = await report(org, "ana", [{ title: "A", importance: 1 }, { title: "B" }]);
    await reply(org, "ana", "edit_task", { task: b, needs: ["ops"] });
    await reply(org, "ana", "cancel_task", { task: a });
    const waiting = reply(org, "bot", "ask_for_work", { wait_s: 20 });
    await reply(org, "ana", "edit_task", { task: b, needs: [] });
    expect(await waiting).toMatchObject({ outcome: "task", task: { id: b } });
    const [c = "", d = ""] = await report(org, "ana", [{ title: "C" }, { title: "D", importance: 5 }]);
    // An ask works out every score, whatever it is for.
    expect((await reply(org, "eve", "ask_for_work", { queues: ["none"] })).outcome).toBe("try_again_later");
    await reply(org, "ana", "edit_task", { task: c, importance: 5, value_curve: { kind: "expedite" } });
    expect(await reply(org, "eve", "ask_for_work", {})).toMatchObject({ task: { id: c } });
    expect(await look(org, d)).toBe("ready");
  });

  it("leaves alone what a holder was chosen by, a finished task, and an estimate the wrong way round", async () => {
    const org = newOrg();
    const [a = ""] = await report(org, "ana", [{ title: "A" }]);
    expect(await refused(org, "ana", "edit_task", { task: a, est: { p50: 3, p90: 1 } })).toMatchObject({ code: "validation_failed" });
    await reply(org, "bot", "ask_for_work", {});
    expect(await refused(org, "ana", "edit_task", { task: a, queue: "docs", title: "B" })).toEqual({ code: "conflict", reason: "task_held" });
    expect(await reply(org, "ana", "edit_task", { task: a, queue: "default", title: "B" })).toMatchObject({ title: "B", state: "leased" });
    expect(await refused(org, "bot", "edit_task", { task: a, title: "C" })).toEqual({ code: "forbidden", reason: "not_your_task" });
    await reply(org, "ana", "cancel_task", { task: a });
    expect(await refused(org, "ana", "edit_task", { task: a, title: "C" })).toEqual({ code: "conflict", reason: "finished" });
  });

  it("moves a task only to a queue the caller may work in", async () => {
    const org = newOrg();
    const [task = ""] = await report(org, "ana", [{ title: "A", queue: "docs" }]);
    const r = await stubOf(org).run("edit_task", { org, actor: "ana", credential: null, queues: ["docs"], capabilities: null, now: Date.now() }, { organization: org, task, queue: "build" }, false);
    expect(r).toMatchObject({ ok: false, error: { code: "forbidden_queue" } });
  });
});

describe("waiting for something outside", () => {
  const merged = { source: "github.com/example/app", id: "pull/7" };

  it("holds a task and its parts until it is said to have happened, and what is reported later not at all", async () => {
    const org = newOrg();
    const [a = ""] = await report(org, "ana", [{ title: "A", after_external: [merged, merged] }]);
    expect(await reply(org, "ana", "get_task", { task: a })).toMatchObject({ view: "blocked", unmet: 1 });
    const why = await reply(org, "ana", "explain_task", { task: a });
    expect(why).toMatchObject({ because: "it waits for 1 thing outside the organization", waits_for: [], waits_for_external: [{ external: merged }] });
    const [b = ""] = await report(org, "ana", [{ title: "B", after: [a] }]);
    expect(await reply(org, "ana", "add_external_edge", { task: b, external: merged })).toMatchObject({ unmet: 2 });
    expect((await reply(org, "ana", "explain_task", { task: b })).because).toBe("it waits for 1 unfinished task and 1 thing outside the organization");

    expect(await reply(org, "ana", "satisfy_external", { external: merged })).toMatchObject({ waited: 2 });
    expect(await reply(org, "ana", "satisfy_external", { external: merged })).toMatchObject({ waited: 0 });
    expect(await reply(org, "ana", "get_task", { task: a })).toMatchObject({ view: "ready", unmet: 0 });
    expect(await reply(org, "ana", "get_task", { task: b })).toMatchObject({ unmet: 1 });
    const [c = ""] = await report(org, "ana", [{ title: "C", after_external: [merged] }]);
    expect(await reply(org, "ana", "get_task", { task: c })).toMatchObject({ view: "ready", unmet: 0 });
    expect((await eventsOf(org)).map((e) => e.type).filter((t) => t.startsWith("external."))).toEqual(["external.satisfied"]);
  });

  it("stops by the id explain_task gives, which another task can wait for too", async () => {
    const org = newOrg();
    const [a = ""] = await report(org, "ana", [{ title: "A", after_external: [merged] }]);
    const [b = ""] = await report(org, "ana", [{ title: "B" }]);
    const id = (await reply(org, "ana", "explain_task", { task: a })).waits_for_external[0]?.id ?? "";
    expect(await reply(org, "ana", "add_edge", { task: b, after: id })).toMatchObject({ unmet: 1 });
    expect(await reply(org, "ana", "remove_edge", { task: a, after: id })).toMatchObject({ view: "ready", unmet: 0 });
    expect(await reply(org, "ana", "satisfy_external", { external: merged })).toMatchObject({ waited: 1 });
  });
});

describe("add_edge and remove_edge", () => {
  it("block a task and free it, waking who waits, and refuse a cycle", async () => {
    const org = newOrg();
    const [a = "", b = ""] = await report(org, "ana", [{ title: "A", needs: ["ops"] }, { title: "B" }]);
    expect(await reply(org, "ana", "add_edge", { task: b, after: a })).toMatchObject({ view: "blocked", unmet: 1 });
    expect(await reply(org, "ana", "add_edge", { task: b, after: a })).toMatchObject({ unmet: 1 });
    expect(await refused(org, "ana", "add_edge", { task: a, after: b })).toEqual({ code: "conflict", reason: "cycle" });
    expect(await refused(org, "ana", "add_edge", { task: a, after: a })).toEqual({ code: "conflict", reason: "cycle" });
    expect(await refused(org, "ana", "add_edge", { task: a, after: "tsk_01JFM3Z8Q4T5V6W7X8Y9ZABCDE" })).toEqual({ code: "not_found", reason: "unknown_task" });
    const waiting = reply(org, "bot", "ask_for_work", { wait_s: 20 });
    expect(await reply(org, "ana", "remove_edge", { task: b, after: a })).toMatchObject({ view: "ready", unmet: 0 });
    expect(await waiting).toMatchObject({ outcome: "task", task: { id: b } });
    expect(await refused(org, "ana", "remove_edge", { task: b, after: a })).toEqual({ code: "not_found", reason: "no_edge" });
    expect((await eventsOf(org)).map((e) => e.type).filter((t) => t.startsWith("edge."))).toEqual(["edge.added", "edge.removed"]);
    await sound(org);
  });

  it("reach the parts of a split task, but for what a part waits for itself", async () => {
    const org = newOrg();
    const [a = "", b = ""] = await report(org, "ana", [{ title: "A", importance: 5 }, { title: "B", importance: 1 }]);
    const { parts } = await split(org, "bot");
    const [p = "", q = ""] = parts;
    const unmet = async () => (await Promise.all([a, p, q].map((task) => reply(org, "mia", "get_task", { task })))).map((t) => t.unmet);
    await reply(org, "bot", "add_edge", { task: q, after: b });
    await reply(org, "ana", "add_edge", { task: a, after: b });
    expect(await unmet()).toEqual([1, 1, 1]);
    expect(await refused(org, "bot", "remove_edge", { task: p, after: b })).toEqual({ code: "conflict", reason: "inherited" });
    // The part's own goes, and what it waits for through the whole stays; then the whole's goes.
    await reply(org, "bot", "remove_edge", { task: q, after: b });
    expect(await unmet()).toEqual([1, 1, 1]);
    await reply(org, "bot", "add_edge", { task: q, after: b });
    await reply(org, "ana", "remove_edge", { task: a, after: b });
    expect(await unmet()).toEqual([0, 0, 1]);
    expect(await refused(org, "ana", "add_edge", { task: a, after: p })).toEqual({ code: "conflict", reason: "cycle" });
    await sound(org);
  });
});

describe("who may", () => {
  it("is the reporter, a person for their agents, or an owner", async () => {
    const org = "org_01JFM3Z8Q4T5V6W7X8Y9ZABCDE";
    await withMembers(org, ["ana", "bot"]);
    const post = async (as: string, path: string, body: object, scopes?: string) => {
      const res = await SELF.fetch(`https://todospace.test/v1/organizations/${org}/tasks${path}`, { method: "POST", headers: { authorization: `LocalDev ${as}`, "content-type": "application/json", ...(scopes === undefined ? {} : { "x-localdev-scopes": scopes }) }, body: JSON.stringify(body) });
      return { status: res.status, body: (await res.json()) as any };
    };
    const { id } = (await post("ana", "", { tasks: [{ title: "A" }] })).body.created[0];
    expect(await post("bot", `/${id}/cancel`, {})).toMatchObject({ status: 403, body: { error: { reason: "not_your_task" } } });
    // An owner's credential must hold the scope too.
    expect((await post("owner", `/${id}/cancel`, {}, "tasks:report")).status).toBe(403);
    expect((await post("ana", `/${id}/cancel`, {})).status).toBe(200);
    expect((await post("bot", `/${id}/reopen`, {})).status).toBe(403);
    expect((await post("owner", `/${id}/reopen`, {})).status).toBe(200);

    const theirs = newOrg();
    const [task = ""] = await report(theirs, "dba:acct_ana/device1", [{ title: "A" }]);
    expect(await refused(theirs, "dba:acct_ana/device2", "cancel_task", { task })).toEqual({ code: "forbidden", reason: "not_your_task" });
    expect(await refused(theirs, "dba:acct_an", "cancel_task", { task })).toEqual({ code: "forbidden", reason: "not_your_task" });
    expect(await refused(theirs, "dba:acct_ana", "cancel_task", { task })).toBeNull();
  });

  it("and only in the queues they may work in", async () => {
    const org = newOrg();
    const [task = ""] = await report(org, "ana", [{ title: "A", queue: "docs" }]);
    const r = await stubOf(org).run("cancel_task", { org, actor: "ana", credential: null, queues: ["build"], capabilities: null, now: Date.now() }, { organization: org, task }, false);
    expect(r).toMatchObject({ ok: false, error: { code: "forbidden_queue" } });
  });
});
