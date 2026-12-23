// Leases inside the organization's object (worker/src/org/leases.ts): fences, heartbeats, release,
// expiry by the object's alarm, and the same operations through the app.
import { SELF, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { LEASE_POLICY_DEFAULTS } from "@todospace/spec";
import { withMembers } from "../members.ts";
import type { OrgDb } from "../../src/org/db.ts";
import { insertTasks } from "../../src/org/adding.ts";
import { expireLeases, findLease, heartbeat, issueLease, releaseLease } from "../../src/org/leases.ts";
import { onAlarm } from "../../src/org/ops.ts";
import { inOrg, newOrg, run, stubOf } from "./harness.ts";

const taskRow = (db: OrgDb, id: string) => db.one<{ state: string; fence: number; attempts: number; not_before: number | null }>("SELECT state, fence, attempts, not_before FROM tasks WHERE id = ?", id);
const eventTypes = (db: OrgDb) => db.all<{ type: string }>("SELECT type FROM events ORDER BY seq").map((e) => e.type);
const thrown = (f: () => unknown): unknown => {
  try {
    f();
  } catch (e) {
    return e;
  }
  throw new Error("expected a refusal");
};

describe("leases", () => {
  it("issue, heartbeat and release, each with a fresh fence and an event", async () => {
    await inOrg(newOrg(), (db, call) => {
      const [t = ""] = insertTasks(db, call, [{ title: "T" }]);
      const g = issueLease(db, call, t);
      expect(g).toMatchObject({ fence: 1, heartbeat_every_s: LEASE_POLICY_DEFAULTS.default_s / 3 });
      expect(taskRow(db, t)).toMatchObject({ state: "leased", fence: 1, attempts: 1 });
      expect(() => issueLease(db, call, t)).toThrow(/not open/);

      const later = { ...call, now: call.now + 60_000 };
      expect(Date.parse(heartbeat(db, later, g.id, 1).expires_at)).toBe(later.now + LEASE_POLICY_DEFAULTS.default_s * 1000);
      expect(releaseLease(db, later, g.id, 1, "lunch")).toEqual({ released: true });
      expect(findLease(db, g.id)).toBeNull();
      expect(taskRow(db, t)).toMatchObject({ state: "open", not_before: null });
      expect(db.one("SELECT outcome, notes FROM attempts WHERE lease_id = ?", g.id)).toEqual({ outcome: "released", notes: "lunch" });

      const again = issueLease(db, call, t);
      expect(again.fence).toBe(2);
      expect(eventTypes(db)).toEqual(["task.reported", "lease.issued", "lease.extended", "lease.released", "lease.issued"]);
    });
  });

  it("refuses a stale fence, another worker, and a lease past its time", async () => {
    await inOrg(newOrg(), (db, call) => {
      const [t = ""] = insertTasks(db, call, [{ title: "T" }]);
      const g = issueLease(db, call, t);
      expect(thrown(() => heartbeat(db, call, g.id, 0))).toMatchObject({ code: "lease_lost", detail: { reason: "stale_fence" } });
      expect(thrown(() => heartbeat(db, { ...call, actor: "bo" }, g.id, 1))).toMatchObject({ code: "forbidden", detail: { reason: "not_your_lease" } });
      expect(thrown(() => heartbeat(db, { ...call, now: Date.parse(g.expires_at) }, g.id, 1))).toMatchObject({ code: "lease_lost", detail: { reason: "expired" } });
      expect(thrown(() => releaseLease(db, call, "ls_nope", 1))).toMatchObject({ code: "lease_lost", detail: { reason: "no_lease" } });
    });
  });

  it("expires leases past their time, reopening the task after a growing backoff", async () => {
    await inOrg(newOrg(), (db, call) => {
      const [t = ""] = insertTasks(db, call, [{ title: "T" }]);
      let now = call.now;
      const delays: number[] = [];
      for (let i = 0; i < 3; i++) {
        const g = issueLease(db, { ...call, now }, t);
        now = Date.parse(g.expires_at);
        expect(expireLeases(db, { ...call, now: now - 1 })).toEqual([]);
        expect(expireLeases(db, { ...call, now }).map((l) => l.id)).toEqual([g.id]);
        const row = taskRow(db, t);
        expect(row?.state).toBe("open");
        delays.push(((row?.not_before ?? 0) - now) / 1000);
      }
      expect(delays).toEqual([1, 2, 4].map((k) => k * LEASE_POLICY_DEFAULTS.backoff_base_s));
      expect(db.all("SELECT outcome FROM attempts ORDER BY number")).toEqual([{ outcome: "expired" }, { outcome: "expired" }, { outcome: "expired" }]);
    });
  });

  it("sets its alarm for the next expiry, and the alarm expires what is due", async () => {
    const org = newOrg();
    const g = await inOrg(org, (db, call) => issueLease(db, { ...call, now: Date.now() }, insertTasks(db, call, [{ title: "T" }])[0] ?? ""));
    // The object sets its alarm after each call: make one (a refused heartbeat changes nothing).
    const reply = await stubOf(org).run("heartbeat", { org, actor: "bo", credential: null, queues: null, capabilities: null, now: Date.now() }, { organization: org, lease: g.id, fence: 1 }, false);
    expect(reply).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect(await runInDurableObject(stubOf(org), (_o, state) => state.storage.getAlarm())).toBe(Date.parse(g.expires_at));

    // Run early, the alarm expires nothing and sets itself again.
    expect(await runDurableObjectAlarm(stubOf(org))).toBe(true);
    await inOrg(org, (db) => expect(findLease(db, g.id)).not.toBeNull());
    expect(await runInDurableObject(stubOf(org), (_o, state) => state.storage.getAlarm())).toBe(Date.parse(g.expires_at));

    // Run when due, it expires the lease and clears itself.
    await inOrg(org, (db) => onAlarm(db, Date.parse(g.expires_at)));
    await inOrg(org, (db) => {
      expect(findLease(db, g.id)).toBeNull();
      expect(eventTypes(db)).toContain("lease.expired");
    });
  });

  it("leaves an alarm that is early enough alone, and moves one that is late", async () => {
    const org = newOrg();
    const [first = "", second = ""] = await inOrg(org, (db, call) => insertTasks(db, call, [{ title: "Long", est: { p50: 1 } }, { title: "Short", est: { p50: 0.05 } }]));
    const now = Date.now();
    const long = await inOrg(org, (db, call) => issueLease(db, { ...call, now }, first));
    const alarmAfter = async (call: () => Promise<unknown>) => {
      await call();
      return runInDurableObject(stubOf(org), (_o, state) => state.storage.getAlarm());
    };
    const beat = (at: number) => () => run(org, "ana", "heartbeat", { lease: long.id, fence: 1 }, { now: at });
    const set = await alarmAfter(() => run(org, "ana", "get_outstanding", {}));
    expect(set).toBe(Date.parse(long.expires_at));
    // A heartbeat moves the expiry later; the alarm stays, and would set the next when it runs.
    expect(await alarmAfter(beat(now + 60_000))).toBe(set);
    expect(await runDurableObjectAlarm(stubOf(org))).toBe(true);
    expect(await runInDurableObject(stubOf(org), (_o, state) => state.storage.getAlarm())).toBe((set ?? 0) + 60_000);
    // A shorter lease needs it sooner.
    const short = await inOrg(org, (db, call) => issueLease(db, { ...call, now }, second));
    expect(await alarmAfter(() => run(org, "ana", "get_outstanding", {}))).toBe(Date.parse(short.expires_at));
  });

  it("rolls back a dry run but keeps its reply", async () => {
    const org = newOrg();
    const g = await inOrg(org, (db, call) => issueLease(db, { ...call, now: Date.now() }, insertTasks(db, call, [{ title: "T" }])[0] ?? ""));
    const reply = await stubOf(org).run("release", { org, actor: "ana", credential: null, queues: null, capabilities: null, now: Date.now() }, { organization: org, lease: g.id, fence: 1 }, true);
    expect(reply).toEqual({ ok: true, json: JSON.stringify({ released: true }) });
    await inOrg(org, (db) => expect(findLease(db, g.id)).not.toBeNull());
  });
});

describe("leases through the app", () => {
  const as = (who: string) => ({ authorization: `LocalDev ${who}`, "x-localdev-kind": "agent", "x-localdev-scopes": "work:ask,work:report", "content-type": "application/json" });
  const post = (path: string, who: string, body: unknown) => SELF.fetch(`https://todospace.test${path}`, { method: "POST", headers: as(who), body: JSON.stringify(body) });

  it("heartbeats and releases a lease, and answers lease_lost for a stale fence", async () => {
    const org = newOrg();
    await withMembers(org, ["bot-1", "bot-2"]);
    const g = await inOrg(org, (db, call) => {
      const [t = ""] = insertTasks(db, call, [{ title: "T" }]);
      return issueLease(db, { ...call, actor: "local:bot-1", now: Date.now() }, t);
    });
    const base = `/v1/organizations/${org}/leases/${g.id}`;

    const beat = await post(`${base}/heartbeat`, "bot-1", { fence: 1, progress: 0.5 });
    expect(beat.status).toBe(200);
    expect(await beat.json()).toMatchObject({ id: g.id, fence: 1 });

    const stale = await post(`${base}/heartbeat`, "bot-1", { fence: 2 });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ error: { code: "lease_lost", reason: "stale_fence" } });

    expect((await post(`${base}/release`, "bot-2", { fence: 1 })).status).toBe(403);

    const released = await post(`${base}/release`, "bot-1", { fence: 1, reason: "done for today" });
    expect(released.status).toBe(200);
    expect(await released.json()).toEqual({ released: true });
    await inOrg(org, (db) => expect(findLease(db, g.id)).toBeNull());
  });
});
