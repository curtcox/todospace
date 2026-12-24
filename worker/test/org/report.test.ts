// report_done and report_needed inside the organization's object (worker/src/org/report.ts) and
// through the app: outcomes, decomposition, late reports, dry runs and idempotent retries.
import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { IDEMPOTENCY_HEADER, LEASE_POLICY_DEFAULTS, type OrgOperationName } from "@todospace/spec";
import { withMembers } from "../members.ts";
import { checkGraph } from "../../src/org/graph.ts";
import { onAlarm } from "../../src/org/ops.ts";
import { REPLAY_TTL_MS } from "../../src/replay.ts";
import type { OrgCall } from "../../src/org/db.ts";
import { inOrg, newOrg, parseReply, run, type Body } from "./harness.ts";

type Reply = { ok: boolean; value: Record<string, any>; code?: string; kept?: boolean };

/** Call an operation on the organization's object as the given worker. */
async function call<N extends OrgOperationName>(org: string, actor: string, name: N, body: Body<N>, opts: { dryRun?: boolean; now?: number; as?: Partial<OrgCall> } = {}): Promise<Reply> {
  const r = await run(org, actor, name, body, opts);
  if (!r.ok) return { ok: false, value: JSON.parse(r.error.detail_json) as Record<string, any>, code: r.error.code, kept: r.kept === true };
  return { ok: true, value: parseReply(name, r.json) as Record<string, any> };
}

async function report(org: string, tasks: Body<"report_needed">["tasks"]): Promise<string[]> {
  const r = await call(org, "ana", "report_needed", { tasks });
  return (r.value.created as { id: string }[]).map((c) => c.id);
}

/** Ask for work and return the lease. */
async function lease(org: string, actor: string, opts: { capabilities?: string[]; now?: number } = {}): Promise<{ id: string; fence: number; task: string }> {
  const r = await call(org, actor, "ask_for_work", { status: { capabilities: opts.capabilities ?? [] } }, opts.now !== undefined ? { now: opts.now } : {});
  expect(r.value.outcome).toBe("task");
  return { id: r.value.lease.id, fence: r.value.lease.fence, task: r.value.task.id };
}

const stateOf = (org: string, id: string) => inOrg(org, (db) => db.one<{ state: string }>("SELECT state FROM tasks WHERE id = ?", id)?.state);

describe("report_needed", () => {
  it("creates tasks with dependencies by key, and a dry run creates nothing", async () => {
    const org = newOrg();
    const dry = await call(org, "ana", "report_needed", { tasks: [{ title: "A" }] }, { dryRun: true });
    expect(dry.value.created).toHaveLength(1);
    expect(await inOrg(org, (db) => db.all("SELECT id FROM tasks"))).toEqual([]);

    const r = await call(org, "ana", "report_needed", {
      tasks: [
        { key: "b", title: "B", after: ["a"], not_before: "2026-12-21T00:00:00Z", value_curve: { kind: "deadline", due: "2027-01-05T00:00:00Z" } },
        { key: "a", title: "A", queue: "docs", needs: ["Docs"], est: { p50: 2, p90: 6 }, tags: ["#bug"] },
      ],
    });
    expect(r.value.created).toEqual([expect.objectContaining({ key: "b" }), expect.objectContaining({ key: "a" })]);
    const [b, a] = (r.value.created as { id: string }[]).map((c) => c.id);
    expect(await inOrg(org, (db) => db.one("SELECT unmet, not_before, value_curve_json FROM tasks WHERE id = ?", b ?? ""))).toEqual({
      unmet: 1,
      not_before: Date.parse("2026-12-21T00:00:00Z"),
      value_curve_json: JSON.stringify({ kind: "deadline", due: "2027-01-05T00:00:00Z" }),
    });
    expect(await inOrg(org, (db) => db.one("SELECT queue, needs, est_p90_h, tags_json FROM tasks WHERE id = ?", a ?? ""))).toEqual({ queue: "docs", needs: "docs", est_p90_h: 6, tags_json: '["#bug"]' });
  });

  it("refuses an estimate or a window the wrong way round, and a related task there is not", async () => {
    const org = newOrg();
    const [from, until] = ["2027-01-02T00:00:00Z", "2027-01-01T23:00:00-02:00"];
    for (const task of [{ est: { p50: 2, p90: 1 } }, { value_curve: { kind: "window", from: until, until: from } }] as const) {
      expect(await call(org, "ana", "report_needed", { tasks: [{ title: "A" }, { title: "B", ...task }] })).toMatchObject({ ok: false, code: "validation_failed", value: { reason: "out_of_order", problems: [{ path: expect.stringMatching(/^tasks\[1\]\./) }] } });
    }
    expect(await call(org, "ana", "report_needed", { tasks: [{ title: "A", related_to: "tsk_01JFM3Z8Q4T5V6W7X8Y9ZABCDE" }] })).toMatchObject({ ok: false, code: "not_found", value: { reason: "unknown_task" } });
    const [a = ""] = await report(org, [{ title: "A", est: { p50: 1, p90: 1 }, value_curve: { kind: "window", from, until } }]);
    expect((await call(org, "ana", "report_needed", { tasks: [{ title: "B", related_to: a }] })).ok).toBe(true);
  });

  it("creates one task for an external reference, however often it is reported", async () => {
    const org = newOrg();
    const external = { source: "https://git.example.com/team/repo TASKS.md", id: "store" };
    const first = await call(org, "ana", "report_needed", { tasks: [{ title: "Store", external }] });
    const id = first.value.created[0].id as string;
    expect(first.value.created).toEqual([{ id, key: null, existing: false, state: "open", possible_duplicate_of: null }]);
    // Again, by someone else, with other fields, beside a task that waits for it by its key.
    const again = { tasks: [{ key: "s", title: "Store, renamed", importance: 5, after: ["no-such-task"], external }, { title: "Use it", after: ["s"], external: { ...external, id: "use" } }] };
    const before = await inOrg(org, (db) => db.one("SELECT * FROM tasks WHERE id = ?", id));
    const second = await call(org, "bea", "report_needed", again);
    expect(second.value.created).toEqual([{ id, key: "s", existing: true, state: "open", possible_duplicate_of: null }, expect.objectContaining({ existing: false })]);
    expect(await inOrg(org, (db) => db.one("SELECT * FROM tasks WHERE id = ?", id))).toEqual(before);
    const use = second.value.created[1].id as string;
    expect((await call(org, "ana", "get_task", { task: use })).value).toMatchObject({ unmet: 1, external: { ...external, id: "use" } });
    // The same id elsewhere is another task; the same reference twice in one call is a mistake.
    expect((await call(org, "ana", "report_needed", { tasks: [{ title: "Store", external: { ...external, source: "elsewhere" } }] })).value.created[0].existing).toBe(false);
    expect(await call(org, "ana", "report_needed", { tasks: [{ title: "A", external: { source: "x", id: "1" } }, { title: "B", external: { source: "x", id: "1" } }] })).toMatchObject({ code: "validation_failed", value: { reason: "duplicate_reference" } });
    // A finished task keeps its reference, and a part can't take one that is in use.
    const l = await lease(org, "bot");
    expect(await call(org, "bot", "report_done", { lease: l.id, fence: l.fence, outcome: "decomposed", parts: [{ title: "P", external: { ...external, id: "use" } }] })).toMatchObject({ code: "conflict", value: { reason: "reference_taken", task: use } });
    await call(org, "bot", "report_done", { lease: l.id, fence: l.fence, outcome: "done" });
    expect(l.task).toBe(id);
    expect((await call(org, "ana", "report_needed", { tasks: [{ title: "Store", external }] })).value.created).toEqual([expect.objectContaining({ id, existing: true, state: "done" })]);
    expect(await inOrg(org, (db, c) => checkGraph(db, c.now))).toEqual([]);
  });

  it("refuses a cycle and unknown references", async () => {
    const org = newOrg();
    expect(await call(org, "ana", "report_needed", { tasks: [{ key: "a", title: "A", after: ["b"] }, { key: "b", title: "B", after: ["a"] }] })).toMatchObject({ ok: false, code: "conflict", kept: false });
    expect(await call(org, "ana", "report_needed", { tasks: [{ title: "A", after: ["nope"] }] })).toMatchObject({ ok: false, code: "not_found" });
    expect(await inOrg(org, (db) => db.all("SELECT id FROM tasks"))).toEqual([]);
  });
});

describe("report_done", () => {
  it("done: the task is finished, the attempt keeps the report, and what waited is ready", async () => {
    const org = newOrg();
    const [t = "", u = ""] = await report(org, [{ key: "t", title: "T" }, { title: "U", after: ["t"] }]);
    const l = await lease(org, "bot");
    expect(l.task).toBe(t);
    const evidence = [{ kind: "commit" as const, ref: "abc123" }];
    expect((await call(org, "bot", "report_done", { lease: l.id, fence: l.fence, outcome: "done", effort_h: 1.5, notes: "fine", evidence })).value).toEqual({ outcome: "done", task: t });
    expect(await stateOf(org, t)).toBe("done");
    expect(await inOrg(org, (db) => db.one("SELECT outcome, effort_h, notes, evidence_json FROM attempts WHERE lease_id = ?", l.id))).toEqual({ outcome: "done", effort_h: 1.5, notes: "fine", evidence_json: JSON.stringify(evidence) });
    expect((await lease(org, "bot")).task).toBe(u);
  });

  it("decomposed: a part that is refused is named as the caller gave it", async () => {
    const org = newOrg();
    await report(org, [{ title: "Big" }]);
    const l = await lease(org, "bot");
    const split = (part: { title: string; est?: { p50: number; p90: number }; after?: string[]; external?: { source: string; id: string } }) =>
      run(org, "bot", "report_done", { lease: l.id, fence: l.fence, outcome: "decomposed", parts: [{ title: "Fine", external: { source: "s", id: "1" } }, part] });
    const refused = async (part: Parameters<typeof split>[0]) => {
      const r = await split(part);
      return r.ok ? "" : r.error.message;
    };
    expect(await refused({ title: "P", est: { p50: 5, p90: 1 } })).toContain("parts[1].est.p50");
    expect(await refused({ title: "P", after: ["nope"] })).toContain("parts[1].after");
    expect(await refused({ title: "P", external: { source: "s", id: "1" } })).toContain("parts[1].external");
  });

  it("decomposed: parts inherit, the first can be kept, and the task rolls up when they finish", async () => {
    const org = newOrg();
    const [t = ""] = await report(org, [{ title: "Big", queue: "build", needs: ["ts"], importance: 4 }]);
    const l = await lease(org, "bot", { capabilities: ["ts"] });
    const r = await call(org, "bot", "report_done", { lease: l.id, fence: l.fence, outcome: "decomposed", keep_first: true, parts: [{ key: "a", title: "A" }, { title: "B", after: ["a"], importance: 2 }] });
    expect(r.value).toMatchObject({ outcome: "decomposed", task: t, lease: { fence: 1 } });
    const [a = "", b = ""] = r.value.parts as string[];
    expect(await inOrg(org, (db) => db.all("SELECT title, queue, needs, importance, parent, state FROM tasks WHERE parent = ? ORDER BY title", t))).toEqual([
      { title: "A", queue: "build", needs: "ts", importance: 4, parent: t, state: "leased" },
      { title: "B", queue: "build", needs: "ts", importance: 2, parent: t, state: "open" },
    ]);
    expect(await stateOf(org, t)).toBe("decomposed");

    const kept = r.value.lease as { id: string; fence: number };
    await call(org, "bot", "report_done", { lease: kept.id, fence: kept.fence, outcome: "done" });
    const lb = await lease(org, "bot", { capabilities: ["ts"] });
    expect(lb.task).toBe(b);
    await call(org, "bot", "report_done", { lease: lb.id, fence: lb.fence, outcome: "done" });
    expect(await stateOf(org, t)).toBe("done");
    expect(await stateOf(org, a)).toBe("done");
    expect(await inOrg(org, (db) => checkGraph(db, Date.now()))).toEqual([]);
  });

  it("decomposed: a part has the task's urgency only when it says so", async () => {
    const org = newOrg();
    for (const value_curve of [{ kind: "deadline", due: "2027-01-05T00:00:00Z" }, { kind: "expedite" }, { kind: "decay" }] as const) {
      await report(org, [{ title: "Big", value_curve }]);
      const got = (await call(org, "bot", "ask_for_work", {})).value;
      expect(got.task.value_curve).toEqual(value_curve);
      const own = { kind: "deadline", due: "2027-02-01T00:00:00Z" } as const;
      const parts = [{ title: "Must" , keeps_urgency: true }, { title: "Can wait" }, { title: "Its own", keeps_urgency: true, value_curve: own }];
      const r = await call(org, "bot", "report_done", { lease: got.lease.id, fence: got.lease.fence, outcome: "decomposed", parts });
      const curves = await Promise.all((r.value.parts as string[]).map(async (task) => (await call(org, "ana", "get_task", { task })).value.value_curve));
      // A decay goes on from when the whole was reported.
      expect(curves).toEqual([value_curve.kind === "decay" ? { kind: "decay", start_by: got.task.created_at } : value_curve, { kind: "standard" }, own]);
      for (let l = await call(org, "bot", "ask_for_work", {}); l.value.outcome === "task"; l = await call(org, "bot", "ask_for_work", {})) await call(org, "bot", "report_done", { lease: l.value.lease.id, fence: l.value.lease.fence, outcome: "done" });
    }
  });

  it("failed: the task reopens after the backoff, and the failure is kept", async () => {
    const org = newOrg();
    const [t = ""] = await report(org, [{ title: "T" }]);
    const l = await lease(org, "bot");
    const now = Date.now();
    const r = await call(org, "bot", "report_done", { lease: l.id, fence: l.fence, outcome: "failed", failure: { class: "environment", detail: "no network" } }, { now });
    expect(r.value).toEqual({ outcome: "failed", task: t, not_before: new Date(now + LEASE_POLICY_DEFAULTS.backoff_base_s * 1000).toISOString(), changed: [], added: [] });
    expect(await stateOf(org, t)).toBe("open");
    expect(await inOrg(org, (db) => db.one("SELECT outcome, failure_json FROM attempts WHERE lease_id = ?", l.id))).toEqual({ outcome: "failed", failure_json: JSON.stringify({ class: "environment", detail: "no network" }) });
    expect(await call(org, "bot", "ask_for_work", {})).toMatchObject({ value: { outcome: "try_again_later", reason: "no_ready_work" } });
  });

  it("keeps a late report on its attempt, refused as lease_lost, and changes nothing else", async () => {
    const org = newOrg();
    const [t = ""] = await report(org, [{ title: "T" }]);
    const l = await lease(org, "bot");
    const expiry = Date.now() + LEASE_POLICY_DEFAULTS.default_s * 1000;
    await inOrg(org, (db) => onAlarm(db, expiry));

    expect(await call(org, "bot", "report_done", { lease: l.id, fence: l.fence, outcome: "done", notes: "late" })).toEqual({ ok: false, code: "lease_lost", kept: true, value: { reason: "no_lease", lease: l.id } });
    expect(await stateOf(org, t)).toBe("open");
    const attempt = await inOrg(org, (db) => db.one<{ outcome: string; late_report_json: string }>("SELECT outcome, late_report_json FROM attempts WHERE lease_id = ?", l.id));
    expect(attempt?.outcome).toBe("expired");
    expect(JSON.parse(attempt?.late_report_json ?? "null")).toMatchObject({ report: { outcome: "done", notes: "late" } });
    expect(await inOrg(org, (db) => db.all("SELECT type FROM events WHERE type = 'report.late'"))).toHaveLength(1);

    // Another worker's report on that lease is refused and not kept.
    expect(await call(org, "eve", "report_done", { lease: l.id, fence: l.fence, outcome: "done" })).toMatchObject({ ok: false, code: "lease_lost", kept: false });
    // On a live lease, another worker is forbidden; a stale fence is late.
    const l2 = await lease(org, "bot", { now: expiry + LEASE_POLICY_DEFAULTS.backoff_max_s * 1000 });
    expect(await call(org, "eve", "report_done", { lease: l2.id, fence: l2.fence, outcome: "done" })).toMatchObject({ ok: false, code: "forbidden", kept: false });
    expect(await call(org, "bot", "report_done", { lease: l2.id, fence: l2.fence - 1, outcome: "done" })).toMatchObject({ ok: false, code: "lease_lost", kept: true, value: { reason: "stale_fence" } });
    expect(await stateOf(org, t)).toBe("leased");
  });

  it("a dry run changes nothing", async () => {
    const org = newOrg();
    const [t = ""] = await report(org, [{ title: "T" }]);
    const l = await lease(org, "bot");
    expect((await call(org, "bot", "report_done", { lease: l.id, fence: l.fence, outcome: "done" }, { dryRun: true })).value).toEqual({ outcome: "done", task: t });
    expect(await stateOf(org, t)).toBe("leased");
  });
});

describe("reports through the app", () => {
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    SELF.fetch(`https://todospace.test${path}`, {
      method: "POST",
      headers: { authorization: "LocalDev bot-1", "x-localdev-kind": "agent", "x-localdev-scopes": "work:ask,work:report,tasks:report", "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });

  it("answers a retried report_needed with the first reply, creating the tasks once", async () => {
    const org = newOrg();
    await withMembers(org, ["bot-1"]);
    const key = { [IDEMPOTENCY_HEADER]: `k-${crypto.randomUUID()}` };
    const first = await post(`/v1/organizations/${org}/tasks`, { tasks: [{ title: "Once" }] }, key);
    expect(first.status).toBe(200);
    const again = await post(`/v1/organizations/${org}/tasks`, { tasks: [{ title: "Once" }] }, key);
    expect(await again.json()).toEqual(await first.json());
    expect(await inOrg(org, (db) => db.all("SELECT title FROM tasks"))).toEqual([{ title: "Once" }]);
  });

  it("does the work once for identical requests at the same moment, and refuses the key for another", async () => {
    const org = newOrg();
    await withMembers(org, ["bot-1"]);
    const key = { [IDEMPOTENCY_HEADER]: `k-${crypto.randomUUID()}` };
    const path = `/v1/organizations/${org}/tasks`;
    const replies = await Promise.all([1, 2, 3, 4].map(async () => (await post(path, { tasks: [{ title: "Once" }] }, key)).json()));
    expect(replies[0]).toMatchObject({ created: [{ key: null }] });
    for (const r of replies) expect(r).toEqual(replies[0]);
    expect(await inOrg(org, (db) => db.all("SELECT title FROM tasks"))).toEqual([{ title: "Once" }]);
    const other = await post(path, { tasks: [{ title: "Twice" }] }, key);
    expect(other.status).toBe(409);
    expect(await other.json()).toMatchObject({ error: { code: "conflict", reason: "idempotency_key_reused", operation: "report_needed" } });
  });

  it("keeps a reply for a day, then drops it; refusals and dry runs are not kept", async () => {
    const org = newOrg();
    const send = (key: string, title: string, now: number, dryRun = false) => run(org, "ana", "report_needed", { tasks: [{ title }] }, { now, dryRun, keyed: { key, hash: title } });
    const kept = () => inOrg(org, (db) => db.all<{ key: string }>("SELECT key FROM replies ORDER BY key").map((r) => r.key));
    const start = Date.now();
    await send("dry", "A", start, true);
    const refused = await run(org, "ana", "report_needed", { tasks: [{ title: "A", after: ["nope"] }] }, { now: start, keyed: { key: "refused", hash: "A" } });
    expect(refused.ok).toBe(false);
    expect(await kept()).toEqual([]);

    const first = await send("k1", "A", start);
    expect(await send("k1", "A", start + REPLAY_TTL_MS - 1)).toEqual(first);
    expect(await send("k2", "B", start + REPLAY_TTL_MS)).not.toEqual(first);
    expect(await kept()).toEqual(["k2"]);
  });

  it("refuses fields that belong to another outcome, before any lease is looked at", async () => {
    const path = `/v1/organizations/${newOrg()}/leases/ls_none/report`;
    for (const body of [
      { fence: 1, outcome: "done", parts: [{ title: "P" }] },
      { fence: 1, outcome: "done", failure: { class: "bug" } },
      { fence: 1, outcome: "failed", keep_first: true, failure: { class: "bug" } },
      { fence: 1, outcome: "decomposed" },
      { fence: 1, outcome: "failed" },
    ]) {
      const res = await post(path, body);
      expect(res.status, JSON.stringify(body)).toBe(422);
    }
    expect(await (await post(path, { fence: 1, outcome: "done", failure: { class: "bug" } })).json()).toMatchObject({ error: { code: "validation_failed", problems: [{ path: "failure", message: "is not allowed here" }] } });
  });

  it("reports a leased task done, and answers 409 to a late report", async () => {
    const org = newOrg();
    await withMembers(org, ["bot-1"]);
    await post(`/v1/organizations/${org}/tasks`, { tasks: [{ title: "T" }] });
    const asked = (await (await post(`/v1/organizations/${org}/work/ask`, {})).json()) as { lease: { id: string; fence: number } };
    const path = `/v1/organizations/${org}/leases/${asked.lease.id}/report`;
    const done = await post(path, { fence: asked.lease.fence, outcome: "done" });
    expect(done.status).toBe(200);
    const late = await post(path, { fence: asked.lease.fence, outcome: "done" });
    expect(late.status).toBe(409);
    expect(await late.json()).toMatchObject({ error: { code: "lease_lost", reason: "no_lease" } });
  });
});

describe("finish_task", () => {
  const evidence = [{ kind: "commit" as const, ref: "0f1e2d" }];
  const attempts = async (org: string, task: string) => (await call(org, "ana", "list_attempts", { task })).value.attempts as Record<string, unknown>[];

  it("does a ready task that nobody holds, as an attempt with its evidence, and frees what waited for it", async () => {
    const org = newOrg();
    const { value } = await call(org, "ana", "report_needed", { tasks: [{ key: "a", title: "A" }, { title: "B", after: ["a"] }] });
    const [a, b] = (value.created as { id: string }[]).map((c) => c.id) as [string, string];
    expect(await call(org, "ci", "finish_task", { task: b })).toMatchObject({ code: "conflict", value: { reason: "task_waits" } });
    expect((await call(org, "ci", "finish_task", { task: a }, { dryRun: true })).ok).toBe(true);
    expect(await stateOf(org, a)).toBe("open");
    expect((await call(org, "ci", "finish_task", { task: a, notes: "merged", evidence })).value).toEqual({ finished: a });
    expect(await stateOf(org, a)).toBe("done");
    expect(await attempts(org, a)).toEqual([expect.objectContaining({ worker: "ci", outcome: "done", notes: "merged", evidence, elsewhere: true })]);
    expect((await lease(org, "bot")).task).toBe(b);
    expect(await call(org, "ci", "finish_task", { task: a })).toMatchObject({ code: "conflict", value: { reason: "finished", state: "done" } });
    expect(await call(org, "ci", "finish_task", { task: "tsk_01JFM3Z8Q4T5V6W7X8Y9ZABCDE" })).toMatchObject({ code: "not_found" });
  });

  it("ends the attempt of a worker on the same account, and leaves another's to them or an owner", async () => {
    const org = newOrg();
    const [a = "", b = ""] = await report(org, [{ title: "A" }, { title: "B" }]);
    const held = await lease(org, "dba:x/agent");
    await lease(org, "dba:x/agent");
    expect(await call(org, "dba:y/ci", "finish_task", { task: a }, { as: { member: "dba:y" } })).toMatchObject({ code: "conflict", value: { reason: "task_held", worker: "dba:x/agent" } });
    expect((await call(org, "dba:x/ci", "finish_task", { task: a, evidence }, { as: { member: "dba:x" } })).ok).toBe(true);
    expect(await attempts(org, a)).toEqual([expect.objectContaining({ worker: "dba:x/agent", outcome: "done", evidence, elsewhere: false })]);
    expect((await call(org, "dba:x/agent", "heartbeat", { lease: held.id, fence: held.fence })).code).toBe("lease_lost");
    expect((await call(org, "olga", "finish_task", { task: b }, { as: { others: true } })).ok).toBe(true);
  });

  it("keeps to what the caller may work on, and to a queue's approval", async () => {
    const org = newOrg();
    const [a = "", b = ""] = await report(org, [{ title: "A", queue: "docs", needs: ["go"] }, { title: "B", queue: "prod" }]);
    expect(await call(org, "ci", "finish_task", { task: a }, { as: { queues: ["web"] } })).toMatchObject({ code: "forbidden_queue" });
    expect(await call(org, "ci", "finish_task", { task: a }, { as: { capabilities: ["ts"] } })).toMatchObject({ code: "forbidden", value: { reason: "capability_not_granted" } });
    await call(org, "ana", "create_queue", { queue: "prod", needs_approval: true });
    expect(await call(org, "ci", "finish_task", { task: b })).toMatchObject({ code: "step_up_required" });
    expect(await stateOf(org, b)).toBe("open");
    expect((await call(org, "ci", "finish_task", { task: b }, { as: { approved: true } })).ok).toBe(true);
  });

  it("is not for a task that was split, and says nothing of how long work takes", async () => {
    const org = newOrg();
    const [a = "", b = ""] = await report(org, [{ title: "A", importance: 5 }, { title: "B", importance: 1 }]);
    const held = await lease(org, "bot");
    await call(org, "bot", "report_done", { lease: held.id, fence: held.fence, outcome: "decomposed", parts: [{ title: "A1" }] });
    expect(await call(org, "ci", "finish_task", { task: a })).toMatchObject({ code: "conflict", value: { reason: "has_parts" } });
    await call(org, "ci", "finish_task", { task: b });
    const flow = (await call(org, "ana", "get_flow", {})).value;
    expect(flow.lead_h).not.toBeNull();
    expect(flow.cycle_h).toBeNull();
  });
});
