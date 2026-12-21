// The reads behind the worker console and the manager view (worker/src/org/views.ts):
// list_my_leases, list_tasks and get_outstanding.
import { SELF, env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { OPEN_VIEWS, type InputOf, type OrgOperationName, type ReplyOf } from "@todospace/spec";
import type { Env } from "../../src/env.ts";
import { withMembers } from "../members.ts";
import { parseReply } from "./replies.ts";

const orgs = (env as unknown as Env).ORG;
const newOrg = () => `org_${crypto.randomUUID()}`;

type Body<N extends OrgOperationName> = InputOf<N> extends infer I ? (I extends unknown ? Omit<I, "organization"> : never) : never;

async function call<N extends OrgOperationName>(org: string, actor: string, name: N, body: Body<N>): Promise<ReplyOf<N>> {
  const r = await orgs.get(orgs.idFromName(org)).run(name, { org, actor, now: Date.now() }, { organization: org, ...body }, false);
  if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
  return parseReply(name, r.json);
}

/** Four tasks: a ready one in docs, a blocked one, a later one, and one leased by bot. */
async function seed(org: string) {
  const { created } = await call(org, "ana", "report_needed", {
    tasks: [
      { key: "a", title: "A", queue: "docs" },
      { title: "B", after: ["a"] },
      { title: "Later", not_before: new Date(Date.now() + 3_600_000).toISOString() },
      { title: "Leased", importance: 5 },
    ],
  });
  const asked = await call(org, "bot", "ask_for_work", {});
  if (asked.outcome !== "task") throw new Error("expected a task");
  return { ids: created.map((c) => c.id), lease: asked.lease, leased: asked.task.id };
}

describe("list_my_leases", () => {
  it("lists the caller's leases with their tasks, and no one else's", async () => {
    const org = newOrg();
    const { lease, leased } = await seed(org);
    expect(await call(org, "bot", "list_my_leases", {})).toEqual({ leases: [{ lease, task: expect.objectContaining({ id: leased, title: "Leased", state: "leased", view: null }) }] });
    expect(await call(org, "eve", "list_my_leases", {})).toEqual({ leases: [] });
  });
});

describe("list_tasks", () => {
  it("lists newest first and filters by state, view and queue; the SQL filter agrees with openView", async () => {
    const org = newOrg();
    const { ids } = await seed(org);
    const all = await call(org, "ana", "list_tasks", {});
    expect(all.tasks.map((t) => t.id)).toEqual([...ids].reverse());
    expect(all.next).toBeNull();
    for (const view of OPEN_VIEWS) {
      const listed = await call(org, "ana", "list_tasks", { view });
      expect(listed.tasks.map((t) => t.view), view).toEqual(all.tasks.filter((t) => t.view === view).map(() => view));
    }
    expect((await call(org, "ana", "list_tasks", { view: "blocked" })).tasks).toEqual([expect.objectContaining({ title: "B", unmet: 1 })]);
    expect((await call(org, "ana", "list_tasks", { state: "leased" })).tasks.map((t) => t.title)).toEqual(["Leased"]);
    expect((await call(org, "ana", "list_tasks", { queue: "docs" })).tasks.map((t) => t.title)).toEqual(["A"]);
  });

  it("pages with limit and after", async () => {
    const org = newOrg();
    const { ids } = await seed(org);
    const first = await call(org, "ana", "list_tasks", { limit: 3 });
    expect(first.tasks).toHaveLength(3);
    expect(first.next).toBe(first.tasks[2]?.id);
    const rest = await call(org, "ana", "list_tasks", { limit: 3, after: first.next ?? "" });
    expect(rest).toEqual({ tasks: [expect.objectContaining({ id: ids[0] })], next: null });
  });
});

describe("get_outstanding", () => {
  it("counts tasks by state, open ones by view and queue, and lists the leases", async () => {
    const org = newOrg();
    const { lease, leased } = await seed(org);
    const o = await call(org, "ana", "get_outstanding", {});
    expect(o.by_state).toContainEqual({ state: "open", count: 3 });
    expect(o.by_state).toContainEqual({ state: "leased", count: 1 });
    expect(o.by_state).toContainEqual({ state: "done", count: 0 });
    expect(o.open).toEqual({ ready: 1, blocked: 1, later: 1 });
    expect(o.by_queue).toEqual([
      { queue: "default", open: 2, ready: 0 },
      { queue: "docs", open: 1, ready: 1 },
    ]);
    expect(o.leases).toEqual([expect.objectContaining({ id: lease.id, task: leased, title: "Leased", worker: "bot", expires_at: lease.expires_at })]);
  });
});

describe("reads through the app", () => {
  it("takes list_tasks filters from the query, and refuses a bad one", async () => {
    const org = newOrg();
    await seed(org);
    await withMembers(org, ["ana"]);
    const headers = { authorization: "LocalDev ana", "x-localdev-scopes": "tasks:read" };
    const res = await SELF.fetch(`https://todospace.test/v1/organizations/${org}/tasks?view=ready&limit=10`, { headers });
    expect(res.status).toBe(200);
    expect(((await res.json()) as ReplyOf<"list_tasks">).tasks.map((t) => t.title)).toEqual(["A"]);
    expect((await SELF.fetch(`https://todospace.test/v1/organizations/${org}/tasks?view=soon`, { headers })).status).toBe(422);
    expect((await SELF.fetch(`https://todospace.test/v1/organizations/${org}/outstanding`, { headers })).status).toBe(200);
    expect((await SELF.fetch(`https://todospace.test/v1/organizations/${org}/leases`, { headers })).status).toBe(403);
  });
});
