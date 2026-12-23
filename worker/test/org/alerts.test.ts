// What the system watches for and the alerts it keeps (worker/src/org/alerts.ts).
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { DAY_MS, HOUR_MS, type NewTaskInput } from "@todospace/spec";
import { insertTasks } from "../../src/org/adding.ts";
import { watchSoon } from "../../src/org/alerts.ts";
import { nextAlarm, onAlarm } from "../../src/org/ops.ts";
import { eventsOf, inOrg, newOrg, reply, run, stubOf } from "./harness.ts";

const add = async (org: string, tasks: NewTaskInput[]) => (await reply(org, "ana", "report_needed", { tasks })).created.map((c) => c.id);
/** The system looks, at a time. */
const look = (org: string, now: number) =>
  inOrg(org, (db) => {
    watchSoon(db, now - HOUR_MS);
    onAlarm(db, now);
  });
const alerts = async (org: string) => (await reply(org, "mia", "list_alerts", {})).alerts;
const NOW = Date.now();

describe("watching", () => {
  it("is soon after a change, then hourly while there is work, then not at all", async () => {
    const org = newOrg();
    const alarm = () => runInDurableObject(stubOf(org), (_o, state) => state.storage.getAlarm());
    await reply(org, "mia", "list_alerts", {});
    expect(await alarm()).toBeNull();
    const [t = ""] = await add(org, [{ title: "T" }]);
    const first = await alarm();
    expect(first).toBeGreaterThan(NOW);
    expect(first).toBeLessThanOrEqual(Date.now() + 10 * 60_000);
    // More changes leave it as it is.
    await add(org, [{ title: "U" }]);
    expect(await alarm()).toBe(first);
    await look(org, NOW + HOUR_MS);
    expect(await inOrg(org, (db) => nextAlarm(db))).toBe(NOW + 2 * HOUR_MS);
    for (const task of [t, (await reply(org, "ana", "list_tasks", { state: "open" })).tasks.find((x) => x.title === "U")!.id]) await reply(org, "ana", "cancel_task", { task });
    await look(org, NOW + 2 * HOUR_MS);
    expect(await inOrg(org, (db) => nextAlarm(db))).toBeNull();
    expect(await runDurableObjectAlarm(stubOf(org))).toBe(true);
  });

  it("finds work no worker can do, in one alert for all that needs the same, until one can", async () => {
    const org = newOrg();
    await add(org, [{ title: "A", needs: ["gpu"] }, { title: "B", needs: ["GPU"], queue: "docs" }]);
    await look(org, NOW + HOUR_MS / 2);
    expect(await alerts(org)).toEqual([]);
    await look(org, NOW + 2 * HOUR_MS);
    expect(await alerts(org)).toMatchObject([{ detector: "unassignable", subject: "gpu", severity: "warning", state: "open", times: 1, explanation: expect.stringMatching(/^2 ready tasks .* for gpu/) }]);
    // Someone offers it, and by another name; both are taken, so nothing is stuck.
    await reply(org, "ana", "set_capability", { capability: "cuda", implies: ["gpu"] });
    await run(org, "gil", "ask_for_work", { status: { capabilities: ["cuda"], available_until: new Date(NOW).toISOString() } }, { now: NOW + 2 * HOUR_MS });
    await look(org, NOW + 3 * HOUR_MS);
    expect(await alerts(org)).toEqual([]);
    expect((await reply(org, "mia", "list_alerts", { state: "resolved" })).alerts).toMatchObject([{ detector: "unassignable", state: "resolved" }]);
    // Back once they have been away for a day.
    await look(org, NOW + 27 * HOUR_MS);
    expect((await alerts(org)).find((a) => a.detector === "unassignable")).toMatchObject({ state: "open", times: 2, first_seen: new Date(NOW + 27 * HOUR_MS).toISOString() });
    expect((await eventsOf(org)).filter((e) => e.type.startsWith("alert.")).map((e) => [e.type, e.actor])).toContainEqual(["alert.resolved", "system"]);
  });

  it("finds ready work nobody takes, but not while the organization is paused", async () => {
    const org = newOrg();
    await add(org, [{ title: "A" }, { title: "Later", not_before: new Date(NOW + 20 * HOUR_MS).toISOString() }]);
    await reply(org, "ana", "pause_organization", {});
    await look(org, NOW + 25 * HOUR_MS);
    expect(await alerts(org)).toEqual([]);
    await reply(org, "ana", "resume_organization", {});
    await look(org, NOW + 26 * HOUR_MS);
    expect(await alerts(org)).toMatchObject([{ detector: "untaken", subject: "default", explanation: expect.stringMatching(/^1 ready task /) }]);
  });

  it("finds a task that keeps failing", async () => {
    const org = newOrg();
    const [t = ""] = await add(org, [{ title: "Hard" }]);
    for (let i = 0; i < 3; i++) {
      const now = NOW + i * HOUR_MS;
      const r = await run(org, "bot", "ask_for_work", {}, { now });
      const { lease } = JSON.parse(r.ok ? r.json : "{}") as { lease: { id: string; fence: number } };
      await run(org, "bot", "report_done", { lease: lease.id, fence: lease.fence, outcome: "failed", failure: { class: "wrong_capability" } }, { now });
    }
    await look(org, NOW + 3 * HOUR_MS);
    expect(await alerts(org)).toMatchObject([{ detector: "failing", subject: t, explanation: "“Hard” has failed or been dropped 3 times" }]);
  });

  it("finds open tasks growing much faster than they are done, measured against a day before", async () => {
    const org = newOrg();
    const grow = (n: number, now: number) => inOrg(org, (db, c) => insertTasks(db, { ...c, now }, Array.from({ length: n }, () => ({ title: "T" }))));
    await grow(80, NOW);
    await look(org, NOW);
    // New, so nothing to measure against.
    await grow(40, NOW + 12 * HOUR_MS);
    await look(org, NOW + 12 * HOUR_MS);
    expect(await alerts(org)).toEqual([]);
    await grow(20, NOW + DAY_MS);
    await look(org, NOW + DAY_MS);
    expect((await alerts(org)).find((a) => a.detector === "growth")).toMatchObject({ subject: null, severity: "warning", explanation: expect.stringContaining("140 open tasks, up from 80 24 hours ago") });
    // It has stopped: 140 is not half as many again as the 120 there were.
    await look(org, NOW + 1.5 * DAY_MS);
    expect((await alerts(org)).map((a) => a.detector)).not.toContain("growth");
    // However long nothing is counted, the last count before is what it is measured against.
    await grow(100, NOW + 60 * DAY_MS);
    await look(org, NOW + 60 * DAY_MS);
    expect((await alerts(org)).map((a) => a.detector)).toContain("growth");
  });
});

describe("an alert", () => {
  const failing = async () => {
    const org = newOrg();
    await add(org, [{ title: "A", needs: ["gpu"] }]);
    await look(org, NOW + 2 * HOUR_MS);
    return { org, id: (await alerts(org))[0]!.id };
  };

  it("stays once it is seen, until it is no longer so, and is then no one's to see", async () => {
    const { org, id } = await failing();
    expect(await reply(org, "mia", "ack_alert", { alert: id })).toMatchObject({ state: "acked" });
    await look(org, NOW + 3 * HOUR_MS);
    expect(await alerts(org)).toMatchObject([{ id, state: "acked", last_seen: new Date(NOW + 3 * HOUR_MS).toISOString() }]);
    await reply(org, "ana", "set_policy", { kind: "detector", unassignable_h: 0 });
    await look(org, NOW + 4 * HOUR_MS);
    expect(await alerts(org)).toEqual([]);
    expect(await run(org, "mia", "ack_alert", { alert: id })).toMatchObject({ ok: false, error: { code: "conflict" } });
    expect(await run(org, "mia", "ack_alert", { alert: "alr_none" })).toMatchObject({ ok: false, error: { code: "not_found" } });
  });

  it("that is muted opens again after its time, if it is still so", async () => {
    const { org, id } = await failing();
    const until = new Date(NOW + 5 * HOUR_MS).toISOString();
    expect(await reply(org, "mia", "mute_alert", { alert: id, until })).toMatchObject({ state: "muted", muted_until: until });
    await look(org, NOW + 4 * HOUR_MS);
    expect(await alerts(org)).toMatchObject([{ state: "muted" }]);
    await look(org, NOW + 6 * HOUR_MS);
    expect(await alerts(org)).toMatchObject([{ id, state: "open", muted_until: null, times: 1 }]);
  });

  it("would be raised by settings tried in a dry run", async () => {
    const { org } = await failing();
    const r = await run(org, "ana", "set_policy", { kind: "detector", untaken_h: 1, unassignable_h: 2 }, { dryRun: true, now: NOW + 3 * HOUR_MS });
    expect(r.ok && (JSON.parse(r.json) as { would_alert: unknown }).would_alert).toMatchObject([{ detector: "unassignable", subject: "gpu" }]);
  });
});
