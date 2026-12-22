// The graph around a task (worker/src/org/managers.ts): get_graph. get_worker is in workers.test.ts.
import { describe, expect, it } from "vitest";
import { newOrg, reply, run } from "./harness.ts";

describe("get_graph", () => {
  it("shows what is around a task, a step at a time, with declared edges only", async () => {
    const org = newOrg();
    const rain = { source: "weather", id: "rain" };
    const { created } = await reply(org, "ana", "report_needed", {
      tasks: [
        { key: "far", title: "Far" },
        { key: "before", title: "Before", after: ["far"] },
        { key: "whole", title: "Whole", after: ["before"], after_external: [rain], importance: 5 },
        { title: "Next", after: ["whole"] },
        { title: "Also waits for rain", after_external: [rain] },
      ],
    });
    const [far = "", before = "", whole = "", next = ""] = created.map((c) => c.id);
    await reply(org, "ana", "satisfy_external", { external: rain });
    const around = async (task: string, steps?: number) => {
      const g = await reply(org, "mia", "get_graph", { task, ...(steps === undefined ? {} : { steps }) });
      return { ...g, tasks: g.tasks.map((t) => t.title) };
    };
    expect(await around(before, 1)).toMatchObject({ tasks: ["Before", "Far", "Whole"], externals: [], more: false });
    const g = await around(whole, 1);
    expect(new Set(g.tasks)).toEqual(new Set(["Whole", "Before", "Next"]));
    expect(g.externals).toMatchObject([{ external: rain, happened_at: expect.any(String) }]);
    // Far is not shown at one step, so neither is the edge to it.
    expect(g.edges).toEqual(expect.arrayContaining([{ task: next, after: whole }, { task: whole, after: before }]));
    expect(g.edges).not.toContainEqual({ task: before, after: far });
    expect((await around(whole)).edges).toContainEqual({ task: before, after: far });
    // Rain is not gone through: what else waits for it is not around this task.
    expect((await around(whole, 10)).tasks).not.toContain("Also waits for rain");
    expect(await run(org, "mia", "get_graph", { task: "tsk_none" })).toMatchObject({ ok: false, error: { code: "not_found" } });
  });

  it("shows parts and the whole, without the edges parts inherit", async () => {
    const org = newOrg();
    const { created } = await reply(org, "ana", "report_needed", { tasks: [{ key: "a", title: "A" }, { title: "Whole", after: ["a"], queue: "docs" }] });
    const whole = created[1]?.id ?? "";
    for (const parts of [null, [{ key: "p", title: "P" }, { title: "Q", after: ["p"] }]]) {
      const got = await reply(org, "bot", "ask_for_work", {});
      if (got.outcome !== "task") throw new Error("nothing given");
      const call = { lease: got.lease.id, fence: got.lease.fence };
      await reply(org, "bot", "report_done", parts === null ? { ...call, outcome: "done" } : { ...call, outcome: "decomposed", parts });
    }
    const g = await reply(org, "mia", "get_graph", { task: whole });
    const id = (title: string) => g.tasks.find((t) => t.title === title)?.id;
    expect(g.tasks.map((t) => [t.title, t.state, t.view, t.parent])).toEqual([["Whole", "decomposed", null, null], ["A", "done", null, null], ["P", "open", "ready", whole], ["Q", "open", "blocked", whole]]);
    expect(g.edges).toEqual([{ task: whole, after: id("A") }, { task: id("Q"), after: id("P") }]);
  });

  it("shows the nearest 200, and says that there are more", async () => {
    const org = newOrg();
    const { created } = await reply(org, "ana", "report_needed", { tasks: [{ title: "Hub" }] });
    const hub = created[0]?.id ?? "";
    for (let i = 0; i < 2; i++) await reply(org, "ana", "report_needed", { tasks: Array.from({ length: 100 }, () => ({ title: "Waits", after: [hub] })) });
    const g = await reply(org, "mia", "get_graph", { task: hub });
    expect([g.tasks.length, g.tasks[0]?.title, g.edges.length, g.more]).toEqual([200, "Hub", 199, true]);
  });
});
