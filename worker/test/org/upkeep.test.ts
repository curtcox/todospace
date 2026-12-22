// cancel_task and reopen_task (worker/src/org/upkeep.ts): what becomes of the task, its parts, its
// holder and what waits for it, and who may.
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
    const r = await stubOf(org).run("cancel_task", { org, actor: "ana", credential: null, queues: ["build"], now: Date.now() }, { organization: org, task }, false);
    expect(r).toMatchObject({ ok: false, error: { code: "forbidden_queue" } });
  });
});
