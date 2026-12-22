// The queues an organization declares (worker/src/org/queues.ts): which names tasks may then use.
import { expect, it } from "vitest";
import type { OrgOperationName } from "@todospace/spec";
import { newOrg, reply, run, type Body } from "./harness.ts";

it("takes any queue until one is declared, then only those, the default, and the one a task is split in", async () => {
  const org = newOrg();
  const refused = async <N extends OrgOperationName>(name: N, body: Body<N>) => {
    const r = await run(org, "ana", name, body);
    return r.ok ? null : { code: r.error.code, detail: JSON.parse(r.error.detail_json) as unknown };
  };
  const unknown = (queue: string) => ({ code: "conflict", detail: { reason: "undeclared_queue", queue, queues: ["docs"] } });
  expect(await reply(org, "mia", "list_queues", {})).toEqual({ queues: [] });
  const [old] = (await reply(org, "ana", "report_needed", { tasks: [{ title: "Old", queue: "dcos" }] })).created;

  await reply(org, "ana", "create_queue", { queue: "docs" });
  expect(await reply(org, "ana", "create_queue", { queue: "docs", description: "Words" })).toMatchObject({ queue: "docs", description: "Words", declared_by: "ana" });
  expect((await reply(org, "mia", "list_queues", {})).queues).toHaveLength(1);

  expect(await refused("report_needed", { tasks: [{ title: "Typo", queue: "dcos" }] })).toEqual(unknown("dcos"));
  const { created } = await reply(org, "ana", "report_needed", { tasks: [{ title: "A", queue: "docs" }, { title: "B" }] });
  expect(await refused("edit_task", { task: created[0]?.id ?? "", queue: "build" })).toEqual(unknown("build"));

  // What was there before stays, can be edited and is given out, and its parts may stay with it.
  await reply(org, "ana", "edit_task", { task: old?.id ?? "", queue: "dcos", title: "Older" });
  const held = await reply(org, "bot", "ask_for_work", { queues: ["dcos"] });
  if (held.outcome !== "task") throw new Error("nothing given");
  await reply(org, "bot", "report_done", { lease: held.lease.id, fence: held.lease.fence, outcome: "decomposed", parts: [{ title: "P" }, { title: "Q", queue: "docs" }] });

  expect(await reply(org, "ana", "remove_queue", { queue: "docs" })).toEqual({ removed: "docs" });
  expect(await refused("remove_queue", { queue: "docs" })).toMatchObject({ code: "not_found" });
  await reply(org, "ana", "report_needed", { tasks: [{ title: "Any", queue: "build" }] });
});
