// Which worker a task goes to, beside its score (worker/src/org/fit.ts): not straight back to one
// who failed it while someone else could take it, and first to those who know it or alone can do it.
import { describe, expect, it } from "vitest";
import { LEASE_POLICY_DEFAULTS } from "@todospace/spec";
import { newOrg, parseReply, reply, run } from "./harness.ts";

const MINUTE = 60_000;

/** An ask at a time: the title given, or why none was. */
async function ask(org: string, actor: string, now: number, capabilities: string[] = []) {
  const r = await run(org, actor, "ask_for_work", { status: { capabilities, max_tasks: 4 } }, { now });
  if (!r.ok) throw new Error(r.error.message);
  const a = parseReply("ask_for_work", r.json);
  return a.outcome === "task" ? { title: a.task.title, why: a.task.why, on: { lease: a.lease.id, fence: a.lease.fence } } : { title: a.reason, why: "", on: { lease: "", fence: 0 } };
}
const fail = async (org: string, actor: string, on: { lease: string; fence: number }, now: number) =>
  expect(await run(org, actor, "report_done", { ...on, outcome: "failed", failure: { class: "bug" } }, { now })).toMatchObject({ ok: true });

describe("a failed task", () => {
  it("goes back to the worker who failed it when there is no one else", async () => {
    const org = newOrg();
    await reply(org, "ana", "report_needed", { tasks: [{ title: "Hard" }] });
    const now = Date.now();
    await fail(org, "bot", (await ask(org, "bot", now)).on, now);
    expect((await ask(org, "bot", now + LEASE_POLICY_DEFAULTS.backoff_base_s * 1000)).title).toBe("Hard");
  });

  it("goes to someone else who could take it first, until they fail it too", async () => {
    const org = newOrg();
    await reply(org, "ana", "report_needed", { tasks: [{ title: "Hard", needs: ["ts"] }] });
    let now = Date.now();
    await fail(org, "bot", (await ask(org, "bot", now, ["ts"])).on, now);
    now += LEASE_POLICY_DEFAULTS.backoff_base_s * 1000;
    /** What bot would be given now, taking nothing. */
    const forBot = async () => {
      const r = await run(org, "bot", "ask_for_work", { status: { capabilities: ["ts"] } }, { now, dryRun: true });
      return r.ok && r.json.includes("Hard") ? "Hard" : "nothing";
    };
    // Someone about who can't take it changes nothing, until what they offer turns out to be the same.
    await ask(org, "eve", now, ["typescript"]);
    expect(await forBot()).toBe("Hard");
    await reply(org, "ana", "set_capability", { capability: "typescript", implies: ["ts"] });
    expect(await forBot()).toBe("nothing");
    const got = await ask(org, "eve", now, ["typescript"]);
    expect(got.title).toBe("Hard");
    await fail(org, "eve", got.on, now);
    now += 2 * LEASE_POLICY_DEFAULTS.backoff_base_s * 1000;
    expect(await forBot()).toBe("Hard");
  });

  it("may be taken again after avoid_failed_h, whoever is about", async () => {
    const org = newOrg();
    await reply(org, "ana", "report_needed", { tasks: [{ title: "Hard" }] });
    const failed = Date.now();
    await fail(org, "bot", (await ask(org, "bot", failed)).on, failed);
    const now = failed + 59 * MINUTE;
    // About all along, and off now.
    await run(org, "eve", "ask_for_work", { status: { available_until: new Date(now - 1).toISOString() } }, { now });
    const again = async (at: number) => {
      const r = await run(org, "bot", "ask_for_work", {}, { now: at, dryRun: true });
      return r.ok && r.json.includes("Hard");
    };
    expect(await again(now)).toBe(false);
    expect(await again(now + 2 * MINUTE)).toBe(true);
  });
});

describe("a task suits", () => {
  it("whoever did another part of the same whole", async () => {
    const org = newOrg();
    await reply(org, "ana", "report_needed", { tasks: [{ title: "Whole" }] });
    const now = Date.now();
    const whole = await ask(org, "bot", now);
    await run(org, "bot", "report_done", { ...whole.on, outcome: "decomposed", parts: [{ title: "Part 1", est: { p50: 1 } }, { title: "Part 2", est: { p50: 2.2 } }] }, { now });
    await reply(org, "ana", "report_needed", { tasks: [{ title: "Else", est: { p50: 2 } }] });
    expect((await ask(org, "bot", now + 1000)).title).toBe("Part 1");
    const theirs = await run(org, "eve", "ask_for_work", {}, { now: now + 1000, dryRun: true });
    expect(theirs.ok && theirs.json).toContain("Else");
    const mine = await ask(org, "bot", now + 1000);
    expect(mine).toMatchObject({ title: "Part 2", why: expect.stringContaining("you worked on the task it is a part of") });
  });

  it("the only one about who offers what it needs, before what anyone can do", async () => {
    const org = newOrg();
    await reply(org, "ana", "report_needed", { tasks: [{ title: "Common", est: { p50: 2 } }, { title: "Rare", needs: ["gpu"], est: { p50: 2.5 } }] });
    const now = Date.now();
    await run(org, "gil", "ask_for_work", { status: { capabilities: ["gpu"], available_until: new Date(now - 1).toISOString() } }, { now });
    const dry = await run(org, "bot", "ask_for_work", { status: { capabilities: ["gpu"] } }, { now, dryRun: true });
    expect(dry.ok && dry.json).toContain("Common");
    expect(await ask(org, "bot", now + 61 * MINUTE, ["gpu"])).toMatchObject({ title: "Rare", why: expect.stringContaining("nobody else about") });
  });
});
