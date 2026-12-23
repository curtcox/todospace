// The capability names an organization declares (worker/src/org/vocabulary.ts), and what they change
// of who is given what.
import { expect, it } from "vitest";
import { newOrg, reply, run, stubOf } from "./harness.ts";

const offering = (...capabilities: string[]) => ({ status: { capabilities, max_tasks: 9 } });

it("gives a task to a worker who offers what it needs by another name, or what implies it", async () => {
  const org = newOrg();
  await reply(org, "ana", "report_needed", { tasks: [{ title: "Types", needs: ["TypeScript"], importance: 5 }, { title: "Script", needs: ["js"] }, { title: "More types", needs: ["ts"], importance: 1 }] });
  expect(await reply(org, "bot", "ask_for_work", offering("ts"))).toMatchObject({ outcome: "task", task: { title: "More types" } });
  expect(await reply(org, "bot", "ask_for_work", offering("ts"))).toMatchObject({ reason: "no_matching_capability" });

  expect(await reply(org, "ana", "set_capability", { capability: "TS", also_called: ["TypeScript", "ts"], implies: ["js"] })).toMatchObject({ capability: "ts", also_called: ["typescript"], implies: ["js"], declared_by: "ana" });
  expect(await reply(org, "bot", "ask_for_work", offering("ts"))).toMatchObject({ task: { title: "Types" } });
  expect(await reply(org, "bot", "ask_for_work", offering("typescript"))).toMatchObject({ task: { title: "Script" } });
});

it("gives a waiting worker what a new name lets it do", async () => {
  const org = newOrg();
  await reply(org, "ana", "report_needed", { tasks: [{ title: "Script", needs: ["js"] }] });
  const waiting = reply(org, "bot", "ask_for_work", { ...offering("ts"), wait_s: 20 });
  await reply(org, "ana", "set_capability", { capability: "ts", implies: ["js"] });
  expect(await waiting).toMatchObject({ outcome: "task", task: { title: "Script" } });
});

it("grants a member what their capabilities mean, and no more", async () => {
  const org = newOrg();
  await reply(org, "ana", "set_capability", { capability: "ts", also_called: ["typescript"], implies: ["js"] });
  await reply(org, "ana", "report_needed", { tasks: [{ title: "Script", needs: ["js"] }] });
  const ask = async (granted: string[], offered: string[]) => {
    const call = { org, actor: "bo", credential: null, queues: null, capabilities: granted, now: Date.now() };
    const r = await stubOf(org).run("ask_for_work", call, { organization: org, ...offering(...offered) }, true);
    return r.ok ? (JSON.parse(r.json) as { outcome: string }).outcome : (JSON.parse(r.error.detail_json) as { not_granted: string[] }).not_granted;
  };
  expect(await ask(["ts"], ["typescript", "js"])).toBe("task");
  expect(await ask(["js"], ["ts", "js"])).toEqual(["ts"]);

  // A task they hold stays with someone granted what implies its need, and goes from someone who is not.
  await reply(org, "bo", "ask_for_work", offering("js"));
  const holds = async (capabilities: string[]) => {
    await stubOf(org).revokeWorker({ org, actor: "ana", credential: null, queues: null, capabilities: null, now: Date.now() }, { member: "bo" }, { queues: null, capabilities });
    return (await reply(org, "bo", "list_my_leases", {})).leases.length;
  };
  expect(await holds(["ts"])).toBe(1);
  expect(await holds(["go"])).toBe(0);
});

it("declares a name again in place of the first, and takes it back", async () => {
  const org = newOrg();
  await reply(org, "ana", "set_capability", { capability: "ts", implies: ["js"] });
  await reply(org, "bea", "set_capability", { capability: "Ts", also_called: ["typescript"] });
  expect((await reply(org, "mia", "list_capabilities", {})).capabilities).toMatchObject([{ capability: "ts", also_called: ["typescript"], implies: [], declared_by: "ana" }]);
  expect(await reply(org, "ana", "remove_capability", { capability: "TS" })).toEqual({ removed: "ts" });
  expect(await run(org, "ana", "remove_capability", { capability: "ts" })).toMatchObject({ ok: false, error: { code: "not_found" } });
  expect((await reply(org, "mia", "list_events", {})).events.map((e) => [e.type, e.subject])).toEqual([["capability.removed", "ts"], ["capability.declared", "ts"], ["capability.declared", "ts"]]);
});
