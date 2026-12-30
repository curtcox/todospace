// Waiting for a task of another organization on the instance (worker/src/durable/elsewhere.ts): it is
// looked at by leave of whoever said to wait for it, and satisfied only once it is done.
import { SELF, env, runDurableObjectAlarm } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HOUR_MS, createClient } from "@todospace/spec";
import { organizationsAwaited } from "../src/analysis/outside.ts";
import { stubOfOrg } from "./org/funds.ts";

const as = (name: string, headers: Record<string, string> = {}) => createClient({ baseUrl: "https://todospace.test", headers: { authorization: `LocalDev ${name}`, ...headers }, fetch: (url, init) => SELF.fetch(url as string, init as RequestInit) as unknown as Promise<Response> });
const [ana, bo] = [as("ana"), as("bo")];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** Bo's kit, with a task, and ana's garden, in which bo works. Ana is no member of the kit. */
async function two() {
  const { id: kit } = await bo.call("create_organization", { name: "Kit" });
  const { id: garden } = await ana.call("create_organization", { name: "Garden" });
  await bo.call("accept_invitation", { code: (await ana.call("invite_member", { organization: garden, roles: ["worker"] })).code });
  const theirs = (await bo.call("report_needed", { organization: kit, tasks: [{ title: "Release it" }] })).created[0]!.id;
  const external = { source: kit, id: theirs };
  const report = async (who: typeof ana, awaited = external) => (await who.call("report_needed", { organization: garden, tasks: [{ title: "Use it", after_external: [awaited] }] })).created[0]!.id;
  const view = async (task: string) => (await ana.call("get_task", { organization: garden, task })).view;
  /** So many hours on, the garden's object wakes. */
  const later = async (hours: number) => {
    vi.setSystemTime(Date.now() + hours * HOUR_MS);
    await runDurableObjectAlarm(stubOfOrg(garden));
  };
  const finish = () => bo.call("finish_task", { organization: kit, task: theirs, notes: "Out" });
  return { kit, garden, theirs, external, report, view, later, finish };
}

describe("a task of another organization", () => {
  it("is waited for until it is done there, and no longer", async () => {
    const { garden, report, view, later, finish } = await two();
    const task = await report(bo);
    await later(0);
    await later(1);
    expect(await view(task)).toBe("blocked");
    await finish();
    await later(1);
    expect(await view(task)).toBe("ready");
    const { events } = await ana.call("list_events", { organization: garden });
    expect(events.find((e) => e.type === "external.satisfied")).toMatchObject({ actor: "system" });
  });

  it("is found done at once if it is already", async () => {
    const { garden, external, view, later, finish } = await two();
    await finish();
    const task = (await bo.call("report_needed", { organization: garden, tasks: [{ title: "Use it" }] })).created[0]!.id;
    await bo.call("add_external_edge", { organization: garden, task, external });
    // The object may have woken by itself already.
    await later(0);
    expect(await view(task)).toBe("ready");
  });

  it("is not looked at for someone who may not read it, or whose credential may not", async () => {
    const { report, view, later, finish } = await two();
    const tasks = [await report(ana), await report(as("bo", { "x-localdev-scopes": "tasks:report" }))];
    await finish();
    await later(0);
    await later(2);
    for (const t of tasks) expect(await view(t)).toBe("blocked");
    // Someone who may says to wait for it too, and it is.
    const task = await report(bo);
    await later(0);
    for (const t of [...tasks, task]) expect(await view(t)).toBe("ready");
  });

  it("is looked at no more once its reader has left", async () => {
    const { kit, report, view, later, finish } = await two();
    const cy = as("cy");
    await cy.call("accept_invitation", { code: (await bo.call("invite_member", { organization: kit, roles: ["owner"] })).code });
    const task = await report(bo);
    await later(0);
    await finish();
    await cy.call("remove_member", { organization: kit, principal: "local:bo" });
    await later(1);
    await later(1);
    expect(await view(task)).toBe("blocked");
  });

  it("does not count as done when it is cancelled, or is not there: an owner is asked", async () => {
    const { kit, garden, theirs, external, report, view, later } = await two();
    const task = await report(bo);
    const lost = await report(bo, { source: kit, id: "tsk_none" });
    await later(0);
    await bo.call("cancel_task", { organization: kit, task: theirs });
    await later(1);
    await later(1);
    expect([await view(task), await view(lost)]).toEqual(["blocked", "blocked"]);
    const asked = async () => (await ana.call("list_alerts", { organization: garden })).alerts.filter((a) => a.detector === "outside");
    expect(await asked()).toMatchObject([{ subject: task, explanation: expect.stringContaining("was cancelled there") }]);
    // Reopened there, it may yet be done.
    await bo.call("reopen_task", { organization: kit, task: theirs });
    await later(1);
    await later(1);
    expect(await asked()).toEqual([]);
    await ana.call("satisfy_external", { organization: garden, external });
    expect(await view(task)).toBe("ready");
    await later(168);
    expect(await asked()).toMatchObject([{ subject: lost }]);
  });

  it("is looked at again later when that fails", async () => {
    const { report, view, later, finish } = await two();
    const task = await report(bo);
    await later(0);
    await finish();
    const told = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const broken = vi.spyOn((env as unknown as { DB: D1Database }).DB, "prepare").mockImplementation(() => {
      throw new Error("down");
    });
    await later(1);
    broken.mockRestore();
    expect(told).toHaveBeenCalledWith("could not look at another organization's tasks", expect.any(Error));
    expect(await view(task)).toBe("blocked");
    await later(1);
    expect(await view(task)).toBe("ready");
  });
});

it("a call has its caller's place looked up in few other organizations", () => {
  const at = (n: number) => ({ source: `org_${String(n)}`, id: "tsk_a" });
  expect(organizationsAwaited({ external: at(1) }, "org_9")).toEqual(["org_1"]);
  expect(organizationsAwaited({ tasks: [{ after_external: [at(9), at(1), at(1), { source: "https://example.com/kit", id: "1" }] }, {}], parts: [{ after_external: [at(2)] }] }, "org_9")).toEqual(["org_1", "org_2"]);
  expect(organizationsAwaited({ parts: [{ after_external: [1, 2, 3, 4, 5, 6, 7].map(at) }] }, "org_9")).toHaveLength(5);
  expect(organizationsAwaited(null, "org_9")).toEqual([]);
});
