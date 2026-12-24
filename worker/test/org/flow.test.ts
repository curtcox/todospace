// get_flow (worker/src/org/flow.ts), over some days of an organization.
import { describe, expect, it } from "vitest";
import { DAY_MS, HOUR_MS, type OrgOperationName, type ReplyOf } from "@todospace/spec";
import { newOrg, parseReply, run, type Body } from "./harness.ts";

/** The start of a day to come: leases dated in the past would be ended by the object's own alarm, which goes by the real time. */
const START = Math.floor(Date.now() / DAY_MS) * DAY_MS + 2 * DAY_MS;

describe("get_flow", () => {
  it("counts what came and went each day, and how long it took", async () => {
    const org = newOrg();
    const at = async <N extends OrgOperationName>(h: number, who: string, name: N, body: Body<N>): Promise<ReplyOf<N>> => {
      const r = await run(org, who, name, body, { now: START + h * HOUR_MS });
      if (!r.ok) throw new Error(r.error.message);
      return parseReply(name, r.json);
    };
    const take = async (h: number, queue: string) => {
      const asked = await at(h, "bot", "ask_for_work", { queues: [queue], status: { capabilities: ["ts"] } });
      if (asked.outcome !== "task") throw new Error("expected a task");
      return { lease: asked.lease.id, fence: asked.lease.fence };
    };
    const flow = async (h: number, input: Body<"get_flow">) => at(h, "mia", "get_flow", input);
    const rows = (f: ReplyOf<"get_flow">) => f.days.map((d) => [d.reported, d.reopened, d.done, d.cancelled, d.unfinished, d.in_progress]);

    // The first day: four tasks. One fails at once, and is done on the second.
    const { created } = await at(1, "ana", "report_needed", {
      tasks: [{ title: "A", queue: "a", needs: ["ts"], est: { p50: 20 } }, { title: "B", queue: "b", est: { p50: 20 } }, { title: "C" }, { title: "D" }],
    });
    const [, , c = "", d = ""] = created.map((x) => x.id);
    await at(2, "bot", "report_done", { ...(await take(2, "a")), outcome: "failed", failure: { class: "bug" } });
    const again = await take(20, "a");
    await at(26, "bot", "report_done", { ...again, outcome: "done" });
    // The second: one split in two parts, which go on into the third; one cancelled, and open again on the third.
    await at(27, "bot", "report_done", { ...(await take(27, "b")), outcome: "decomposed", parts: [{ title: "B1" }, { title: "B2" }] });
    await at(28, "ana", "cancel_task", { task: c });
    await at(49, "ana", "reopen_task", { task: c });
    await at(50, "bot", "report_done", { ...(await take(50, "b")), outcome: "done" });
    await at(51, "bot", "report_done", { ...(await take(51, "b")), outcome: "done" });
    await at(52, "ana", "cancel_task", { task: d });

    const f = await flow(60, { days: 4 });
    expect(rows(f)).toEqual([
      [0, 0, 0, 0, 0, 0],
      [4, 0, 0, 0, 4, 1],
      [2, 0, 1, 1, 4, 0],
      // Both parts, and with the last of them the whole.
      [0, 1, 3, 1, 1, 0],
    ]);
    expect(f.days[1]?.day).toBe(new Date(START).toISOString().slice(0, 10));
    expect([f.from, f.until]).toEqual([new Date(START - DAY_MS).toISOString(), new Date(START + 60 * HOUR_MS).toISOString()]);
    // A was reported at 1, first taken at 2 and done at 26; the parts reported at 27, and each done when it was taken.
    expect(f.lead_h).toMatchObject({ p50: 24 });
    expect(f.cycle_h).toMatchObject({ p50: 0, p95: 21.6 });
    expect(f.by_needs).toEqual([{ needs: [], done: 2 }, { needs: ["ts"], done: 1 }]);

    // What began before the first day still counts as unfinished in it.
    expect(rows(await flow(60, { days: 1 }))).toEqual([[0, 1, 3, 1, 1, 0]]);
    expect(rows(await flow(60, { days: 2, queue: "a" }))).toEqual([[0, 0, 1, 0, 0, 0], [0, 0, 0, 0, 0, 0]]);
    expect(rows(await flow(60, { days: 2, within: created[1]?.id ?? "" }))).toEqual([[2, 0, 0, 0, 3, 0], [0, 0, 3, 0, 0, 0]]);
    const none = await flow(60, { days: 1, reported_by: "cy" });
    expect(none).toMatchObject({ lead_h: null, cycle_h: null, by_needs: [] });
  });
});
