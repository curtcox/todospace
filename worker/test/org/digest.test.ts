// system_run and the digests it makes (worker/src/org/digest.ts).
import { describe, expect, it, vi } from "vitest";
import { DAY_MS, DIGESTS, HOUR_MS, type OrgOperationName, type ReplyOf } from "@todospace/spec";
import { watchSoon } from "../../src/org/alerts.ts";
import { onAlarm } from "../../src/org/ops.ts";
import { inOrg, newOrg, parseReply, reply, run, type Body } from "./harness.ts";

const NOW = Date.now();
/** Call as someone, at a time from now. */
async function at<N extends OrgOperationName>(org: string, ms: number, actor: string, name: N, body: Body<N>): Promise<ReplyOf<N>> {
  const r = await run(org, actor, name, body, { now: NOW + ms });
  if (!r.ok) throw new Error(r.error.message);
  return parseReply(name, r.json);
}
const daily = (org: string, ms: number) => at(org, ms, "ana", "system_run", {});

describe("system_run", () => {
  it("says what happened since the last, and how things stand", async () => {
    const org = newOrg();
    const { created } = await at(org, 0, "ana", "report_needed", {
      tasks: [{ key: "a", title: "A", importance: 1 }, { title: "B", importance: 5 }, { title: "C", after: ["a"] }, { title: "D", queue: "gpu", needs: ["gpu"] }, { title: "E", queue: "none" }],
    });
    const [a, b, , , e] = created.map((c) => c.id);
    await at(org, 1000, "ana", "cancel_task", { task: e! });
    const held = await at(org, 2000, "bot", "ask_for_work", { queues: ["default"] });
    if (held.outcome !== "task") throw new Error("no task");
    expect(held.task.id).toBe(b);
    await at(org, 3000, "bot", "report_done", { lease: held.lease.id, fence: held.lease.fence, outcome: "done" });
    // Found wrong by the alarm, before the digest is made.
    await inOrg(org, (db) => {
      watchSoon(db, NOW);
      onAlarm(db, NOW + 3 * HOUR_MS);
    });
    const { already, digest } = await daily(org, 4 * HOUR_MS);
    expect(already).toBe(false);
    expect(digest).toMatchObject({
      from: new Date(NOW + 4 * HOUR_MS - DAY_MS).toISOString(),
      until: new Date(NOW + 4 * HOUR_MS).toISOString(),
      reported: 5,
      done: 1,
      reopened: 0,
      cancelled: 1,
      failed: 0,
      tasks_done: [{ id: b, title: "B" }],
      open: { ready: 2, blocked: 1 },
      leased: 0,
      holding_up: [{ id: a, title: "A", holds_up: 1 }],
      faults: [],
    });
    expect(digest.alerts).toContainEqual(expect.objectContaining({ detector: "unassignable", subject: "gpu" }));
    expect(digest.done_by).not.toBeNull();

    // The next goes on from there, and counts an attempt that failed, and one that ran out.
    for (const ms of [5 * HOUR_MS, 6 * HOUR_MS]) {
      const next = await at(org, ms, `bot${String(ms)}`, "ask_for_work", { queues: ["default"] });
      if (next.outcome !== "task") throw new Error("no task");
      if (ms === 5 * HOUR_MS) await at(org, ms + 1000, `bot${String(ms)}`, "report_done", { lease: next.lease.id, fence: next.lease.fence, outcome: "failed", failure: { class: "environment" } });
    }
    await inOrg(org, (db) => {
      onAlarm(db, NOW + 27 * HOUR_MS);
    });
    const second = (await daily(org, 28 * HOUR_MS)).digest;
    expect(second).toMatchObject({ from: digest.until, reported: 0, done: 0, failed: 2, tasks_done: [] });
    // Kept as they were made.
    await at(org, 29 * HOUR_MS, "ana", "edit_task", { task: a!, title: "Eh" });
    expect((await at(org, 29 * HOUR_MS, "mia", "list_digests", {})).digests).toEqual([second, digest]);
  });

  it("makes one in half a day, however often it is called", async () => {
    const org = newOrg();
    const first = await daily(org, 0);
    expect(first).toMatchObject({ already: false, digest: { reported: 0, done_by: null, open: { ready: 0 } } });
    expect(await daily(org, (DIGESTS.every_h - 1) * HOUR_MS)).toEqual({ ...first, already: true });
    expect((await daily(org, DIGESTS.every_h * HOUR_MS)).already).toBe(false);
  });

  it("covers no more than a week, and is kept for its time", async () => {
    const org = newOrg();
    await daily(org, 0);
    const late = 30 * DAY_MS;
    expect((await daily(org, late)).digest.from).toBe(new Date(NOW + late - DIGESTS.longest_days * DAY_MS).toISOString());
    await daily(org, late + DAY_MS);
    const { digests, next } = await at(org, late, "mia", "list_digests", { limit: 2 });
    expect(digests.length).toBe(2);
    expect(await at(org, late, "mia", "list_digests", { limit: 2, before: next! })).toMatchObject({ digests: [{ until: new Date(NOW).toISOString() }], next: null });
    await daily(org, (DIGESTS.kept_days + 1) * DAY_MS);
    expect((await at(org, late, "mia", "list_digests", {})).digests.length).toBe(3);
  });

  it("finds a count that is wrong, and tells whoever runs the instance", async () => {
    const org = newOrg();
    const { created } = await at(org, 0, "ana", "report_needed", { tasks: [{ title: "A" }] });
    await inOrg(org, (db) => {
      db.run("UPDATE tasks SET unmet = 2");
    });
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const { digest } = await daily(org, 1000);
      expect(digest.faults).toEqual([`${created[0]!.id}: unmet is 2, should be 0`]);
      expect(logged).toHaveBeenCalledWith(expect.stringContaining(org), digest.faults);
    } finally {
      logged.mockRestore();
    }
  });
});
