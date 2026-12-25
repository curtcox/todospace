// Idle workers asleep at a SubEtha topic (worker/src/org/waking.ts): who is woken, once there is what
// for them, and who is not; against a small SubEtha and against local mode's stand-in.
import { SELF, env, runDurableObjectAlarm } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HOUR_MS, MINUTE_MS, WAKE, listenAt, type NewTaskInput, type WakeUp } from "@todospace/spec";
import { Messenger } from "../../src/durable/messenger.ts";
import type { Env } from "../../src/env.ts";
import { nextWaking } from "../../src/org/waking.ts";
import { subethaMessaging } from "../../src/providers/subetha.ts";
import { TOKEN, TOPIC, fakeSubetha } from "../subetha.ts";
import { inOrg, newOrg, reply, stubOf, type Body } from "./harness.ts";

const testEnv = env as unknown as Env;
let { subetha, fetch } = fakeSubetha();
beforeEach(() => {
  ({ subetha, fetch } = fakeSubetha());
  vi.stubGlobal("fetch", fetch);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const post = (org: string, now: number) =>
  inOrg(org, async (db, _call, state) => {
    const transaction = (what: () => void) => {
      state.storage.transactionSync(() => {
        db.begin();
        what();
      });
      db.settle(true);
    };
    await new Messenger(db, { messaging: () => subethaMessaging(testEnv), unseal: (t) => Promise.resolve(t), isPaidFor: () => Promise.resolve(true), click: "", transaction }).run(now);
  });
const next = (org: string) => inOrg(org, (db) => nextWaking(db));
const add = async (org: string, ...tasks: NewTaskInput[]) => (await reply(org, "ana", "report_needed", { tasks })).created.map((c) => c.id);
/** Ask, and sleep: how it is to be woken. */
async function sleeps(org: string, worker: string, ask: Body<"ask_for_work"> = {}): Promise<WakeUp> {
  const r = await reply(org, worker, "ask_for_work", { ...ask, wake: true });
  if (r.outcome !== "try_again_later" || r.wake === undefined) throw new Error(`${worker} does not sleep: ${JSON.stringify(r)}`);
  return r.wake;
}
async function awakened(): Promise<string> {
  const org = newOrg();
  await reply(org, "ana", "set_wake_topic", { topic: TOPIC, token: TOKEN });
  return org;
}
const tagsSent = () => subetha.sent.map((m) => m.body.tags);
const LATER = Date.now() + MINUTE_MS;

describe("a worker that sleeps", () => {
  it("is told where, only if it asks to be and an owner has set a topic", async () => {
    const org = newOrg();
    expect(await reply(org, "bot", "ask_for_work", { wake: true })).not.toHaveProperty("wake");
    await reply(org, "ana", "set_wake_topic", { topic: TOPIC, token: TOKEN });
    expect(await reply(org, "bot", "ask_for_work", {})).not.toHaveProperty("wake");
    expect(await sleeps(org, "bot")).toEqual({ topic: TOPIC, tag: expect.stringMatching(/^w_\w{20}$/) as string, since: expect.any(Number) as number, recheck_s: WAKE.recheck_s });
    // Nothing is sent for work that nobody sleeps through, nor while there is none.
    expect(await next(org)).toBeNull();
    await reply(org, "ana", "remove_wake_topic", {});
    expect(await reply(org, "bot", "ask_for_work", { wake: true })).not.toHaveProperty("wake");
  });

  it("is woken for what it can do, by a message that says nothing of it", async () => {
    const org = await awakened();
    const bot = await sleeps(org, "bot", { status: { capabilities: ["ts"] } });
    const docs = await sleeps(org, "dot", { queues: ["docs"] });
    const small = await sleeps(org, "sam", { status: { max_effort_h: 1 } });
    await add(org, { title: "Secret", needs: ["ts"] }, { title: "Vast", est: { p50: 9 }, needs: ["gpu"] });
    expect(await next(org)).not.toBeNull();
    await post(org, LATER);
    expect(tagsSent()).toEqual([[bot.tag]]);
    expect(JSON.stringify(subetha.sent[0]!.body)).not.toMatch(/Secret|org_|tsk_|bot/);
    await post(org, LATER + MINUTE_MS);
    await add(org, { title: "Words", queue: "docs", est: { p50: 5 } });
    await post(org, LATER + 2 * MINUTE_MS);
    expect(tagsSent()).toEqual([[bot.tag], [docs.tag]]);
    expect(tagsSent().flat()).not.toContain(small.tag);
  });

  it("is woken alone when there is one task, and the next if it does not come", async () => {
    const org = await awakened();
    const [first, second] = [await sleeps(org, "one"), await sleeps(org, "two")];
    const [task = ""] = await add(org, { title: "T" });
    await post(org, LATER);
    expect(tagsSent().flat().length).toBe(1);
    await post(org, LATER + MINUTE_MS);
    expect(new Set(tagsSent().flat())).toEqual(new Set([first.tag, second.tag]));
    // Nobody is left to wake.
    expect(await next(org)).toBeNull();
    // Taken, it wakes nobody.
    await sleeps(org, "three", { queues: ["none"] });
    expect(await reply(org, "one", "ask_for_work", { wake: true })).toMatchObject({ outcome: "task", task: { id: task } });
    await post(org, LATER + 9 * MINUTE_MS);
    expect(subetha.sent.length).toBe(2);
  });

  it("shares a tag where it runs twice and asks alike, and is left alone while it has all it may hold", async () => {
    const org = await awakened();
    const [here, there] = [await sleeps(org, "bot"), await sleeps(org, "bot")];
    expect(there.tag).toBe(here.tag);
    expect((await sleeps(org, "bot", { queues: ["docs"] })).tag).not.toBe(here.tag);
    // It takes the work before it is woken for it, as an ask that is held does.
    await add(org, { title: "T" });
    expect((await reply(org, "bot", "ask_for_work", {})).outcome).toBe("task");
    await add(org, { title: "U" });
    await post(org, LATER);
    expect(subetha.sent).toEqual([]);
  });

  it("is not woken for what it was told of before it slept", async () => {
    const org = await awakened();
    const [task = ""] = await add(org, { title: "T", needs: ["gpu"] });
    await sleeps(org, "bot");
    await add(org, { title: "U", needs: ["gpu"] });
    await post(org, LATER);
    expect([subetha.sent.length, await next(org)]).toEqual([0, null]);
    // It can do it once it needs less.
    await reply(org, "ana", "edit_task", { task, needs: [] });
    await post(org, LATER);
    expect(subetha.sent.length).toBe(1);
  });

  it("sleeps while the organization is paused, and until the next task it could do is ready", async () => {
    const org = await awakened();
    await reply(org, "ana", "pause_organization", {});
    const bot = await sleeps(org, "bot");
    await add(org, { title: "T" });
    await post(org, LATER);
    expect(subetha.sent).toEqual([]);
    await reply(org, "ana", "resume_organization", {});
    await post(org, LATER);
    expect(tagsSent()).toEqual([[bot.tag]]);

    const other = await awakened();
    await add(other, { title: "Later", not_before: new Date(Date.now() + 10 * MINUTE_MS).toISOString() });
    const { recheck_s } = await sleeps(other, "bot");
    expect(recheck_s).toBeGreaterThan(590);
    expect(recheck_s).toBeLessThanOrEqual(600);
  });

  it("is one of 16 woken by a message, and the rest by another", async () => {
    const org = await awakened();
    for (let i = 0; i < 18; i++) await sleeps(org, `w${String(i)}`);
    await add(org, ...Array.from({ length: 20 }, (_, i) => ({ title: `T${String(i)}` })));
    await post(org, LATER);
    await post(org, LATER + MINUTE_MS);
    expect(tagsSent().map((t) => (t as string[]).length)).toEqual([16, 2]);
  });

  it("is woken once SubEtha is back, the owner being told what was wrong", async () => {
    const org = await awakened();
    const bot = await sleeps(org, "bot");
    await add(org, { title: "T" });
    subetha.down = true;
    await post(org, LATER);
    expect((await reply(org, "mia", "get_wake_topic", {})).sent_to?.problem?.message).toBe("SubEtha could not be reached");
    expect(await next(org)).toBe(LATER + MINUTE_MS);
    // The message may have been sent for all that: whoever asks again is not to be woken by it.
    expect((await sleeps(org, "bot", { queues: ["none"] })).tag).not.toBe((await sleeps(org, "bot", { queues: ["none"] })).tag);
    subetha.down = false;
    await post(org, LATER + MINUTE_MS);
    expect(tagsSent()).toEqual([[bot.tag]]);
    expect((await reply(org, "mia", "get_wake_topic", {})).sent_to?.problem).toBeNull();
  });

  it("is forgotten once it must have asked again", async () => {
    const org = await awakened();
    await sleeps(org, "bot");
    await add(org, { title: "T" });
    await post(org, Date.now() + 2 * HOUR_MS);
    expect([subetha.sent.length, await next(org)]).toEqual([0, null]);
  });
});

it("wakes a worker listening at local mode's stand-in", async () => {
  vi.unstubAllGlobals();
  const call = async (who: string, method: string, path: string, body?: unknown) =>
    (await (await SELF.fetch(`https://todospace.test${path}`, { method, headers: { authorization: `LocalDev ${who}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })).json()) as any;
  const org = (await call("ana", "POST", "/v1/organizations", { name: "Ops" })).id as string;
  const at = (path: string) => `/v1/organizations/${org}/${path}`;
  expect((await call("ana", "PUT", at("wake-topic"), { topic: TOPIC, token: TOKEN })).sent_to).toMatchObject({ topic: TOPIC, problem: null });
  expect(await inOrg(org, (db) => JSON.stringify([db.all("SELECT * FROM wake_topic"), db.all("SELECT * FROM events")]))).not.toContain(TOKEN);
  const { wake } = await call("ana", "POST", at("work/ask"), { wake: true });
  const woken = listenAt({ token: "se_worker", origin: "https://todospace.test/dev/subetha", fetch: (url, init) => SELF.fetch(url as string, init) })(wake);
  await call("ana", "POST", at("tasks"), { tasks: [{ title: "T" }] });
  await inOrg(org, (db) => { db.run("UPDATE wake_topic SET act_at = 0"); });
  await runDurableObjectAlarm(stubOf(org));
  await woken;
  expect((await call("ana", "POST", at("work/ask"), { wake: true })).outcome).toBe("task");
});
