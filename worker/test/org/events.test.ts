// Reading what happened in an organization (worker/src/org/events.ts): list_events.
import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { EVENT_TYPES, type ReplyOf } from "@todospace/spec";
import { withMembers } from "../members.ts";
import { inOrg, newOrg, reply } from "./harness.ts";

describe("list_events", () => {
  it("lists who did what, newest first, a page at a time, or for one task", async () => {
    const org = newOrg();
    const { created } = await reply(org, "ana", "report_needed", { tasks: [{ key: "a", title: "A" }, { title: "B", after: ["a"] }] });
    const [a, b] = [created[0]!.id, created[1]!.id];
    const got = await reply(org, "bot", "ask_for_work", {});
    if (got.outcome !== "task") throw new Error("expected a task");
    await reply(org, "bot", "report_done", { lease: got.lease.id, fence: got.lease.fence, outcome: "done" });

    const all = await reply(org, "mia", "list_events", {});
    expect(all.next).toBeNull();
    expect(all.events.map((e) => e.seq)).toEqual(all.events.map((e) => e.seq).sort((x, y) => y - x));
    const ofA = (await reply(org, "mia", "list_events", { task: a })).events;
    expect(ofA.map((e) => [e.type, e.actor])).toEqual([["task.done", "bot"], ["lease.issued", "bot"], ["task.reported", "ana"]]);
    expect(ofA[1]!.data).toMatchObject({ lease: got.lease.id, fence: got.lease.fence });
    expect((await reply(org, "mia", "list_events", { task: b })).events.every((e) => e.subject === b)).toBe(true);

    const pages = [];
    for (let before: number | null | undefined; before !== null; ) {
      const page = await reply(org, "mia", "list_events", { limit: 2, ...(before === undefined ? {} : { before }) });
      expect(page.events.length).toBeLessThanOrEqual(2);
      pages.push(...page.events);
      before = page.next;
    }
    expect(pages).toEqual(all.events);
  });

  it("can show an event of every type, and one of the system's", async () => {
    const org = newOrg();
    await inOrg(org, (db, call) => {
      for (const type of EVENT_TYPES) db.event({ ...call, actor: "system" }, type, null);
    });
    const { events } = await reply(org, "mia", "list_events", {});
    expect(events.map((e) => e.type)).toEqual([...EVENT_TYPES].reverse());
    expect(events[0]).toMatchObject({ actor: "system", credential: null, subject: null, data: {} });
  });

  it("is for managers and owners, and names the credential a call came with", async () => {
    const org = newOrg();
    await withMembers(org, ["bot", "mia"]);
    const call = (who: string, path: string, init: RequestInit = {}) => SELF.fetch(`https://todospace.test/v1/organizations/${org}/${path}`, { ...init, headers: { authorization: `LocalDev ${who}`, "content-type": "application/json" } });
    expect((await call("bot", "tasks", { method: "POST", body: JSON.stringify({ tasks: [{ title: "A" }] }) })).status).toBe(200);
    expect((await call("owner", "members/local:mia/roles", { method: "PUT", body: JSON.stringify({ roles: ["manager"] }) })).status).toBe(200);
    expect((await call("bot", "events")).status).toBe(403);
    for (const who of ["mia", "owner"]) {
      const res = await call(who, "events");
      expect(res.status, who).toBe(200);
      expect(((await res.json()) as ReplyOf<"list_events">).events).toMatchObject([{ type: "task.reported", actor: "local:bot", credential: expect.any(String) }]);
    }
  });
});
