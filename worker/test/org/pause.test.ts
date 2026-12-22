// A paused organization (worker/src/org/pause.ts): what asks, holders and reporters find.
import { expect, it } from "vitest";
import { eventsOf, newOrg, reply } from "./harness.ts";

it("gives out nothing new while paused, keeps what is held going, and goes on when resumed", async () => {
  const org = newOrg();
  await reply(org, "ana", "report_needed", { tasks: [{ title: "A" }, { title: "B" }] });
  const held = await reply(org, "bot", "ask_for_work", {});
  if (held.outcome !== "task") throw new Error("nothing given");
  const { paused } = await reply(org, "ana", "pause_organization", { reason: "Moving house" });
  expect(paused).toMatchObject({ by: "ana", reason: "Moving house" });

  expect(await reply(org, "sam", "ask_for_work", {})).toMatchObject({ outcome: "try_again_later", reason: "organization_paused" });
  expect(await reply(org, "bot", "ask_for_work", {})).toMatchObject({ outcome: "task", resumed: true });
  const [c] = (await reply(org, "bot", "report_needed", { tasks: [{ title: "C" }] })).created;
  expect((await reply(org, "mia", "explain_task", { task: c?.id ?? "" })).because).toMatch(/^it is ready, though the organization is paused/);
  expect((await reply(org, "mia", "get_outstanding", {})).paused).toEqual(paused);
  await reply(org, "bot", "report_done", { lease: held.lease.id, fence: held.lease.fence, outcome: "done" });

  const waiting = reply(org, "sam", "ask_for_work", { wait_s: 20 });
  expect(await reply(org, "ana", "resume_organization", {})).toEqual({ paused: null });
  expect(await waiting).toMatchObject({ outcome: "task" });
  expect((await reply(org, "mia", "get_outstanding", {})).paused).toBeNull();
  await reply(org, "ana", "resume_organization", {});
  expect((await eventsOf(org)).map((e) => e.type).filter((t) => t.startsWith("organization."))).toEqual(["organization.paused", "organization.resumed"]);
});
