// That calls cost no more than they are charged for (pricing/costs.ts): the rows each really reads
// and writes, counted by the database, against those its charges pay for.
import { env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { DAY_MS, OPERATION_BY_NAME, PRICES, oneOf, SKUS, type OrgOperationName, type Sku } from "@todospace/spec";
import { COSTS, type Cost } from "../../../pricing/costs.ts";
import { memoryStorage } from "../../vendor/tally/index.js";
import type { Env } from "../../src/env.ts";
import { watchSoon } from "../../src/org/alerts.ts";
import { OrgDb } from "../../src/org/db.ts";
import { answer, ensureOrganization, onAlarm } from "../../src/org/ops.ts";
import { dueAtOnce, expectFunds, fundsSettled, fundsToSettle, openFunds } from "../../src/org/money/funds.ts";
import { meterOf } from "../../src/providers/tally.ts";
import { fakeTally } from "../tally.ts";
import { ANA } from "./funds.ts";
import { newOrg, stubOf, type Body } from "./harness.ts";

const isSku = oneOf(SKUS);
/** Rows kept elsewhere for a call: a proof against replay, and its removal. */
const ELSEWHERE = 2;

/** The rows units of a kind pay for, those for its own keeping included. */
function pays(sku: Sku, units: number): { read: number; written: number } {
  const cost: Cost = COSTS[sku];
  const all = [...cost.uses, { row_read: cost.rows?.read ?? 0, row_written: cost.rows?.written ?? 0 }];
  return { read: units * all.reduce((n, u) => n + (u.row_read ?? 0), 0), written: units * all.reduce((n, u) => n + (u.row_written ?? 0), 0) };
}

/** An organization whose calls are run here, each answering the rows it used, those paid for and what it was charged as. */
async function measured<T>(what: (at: { op: <N extends OrgOperationName>(name: N, actor: string, input: Body<N>) => { reply: any; charged: Partial<Record<Sku, number>> }; db: OrgDb; now: () => number }) => T): Promise<T> {
  return runInDurableObject(stubOf(newOrg()), (_o, state) => {
    const db = new OrgDb(state.storage.sql, Infinity);
    let now = Date.now();
    let calls = 0;
    const base = { org: "org_costs", credential: "c", queues: null, capabilities: null, others: true };
    ensureOrganization(db, { ...base, actor: "ana", now });
    expectFunds(db, "f", ANA, now);
    openFunds(db, "f", ANA, 1e12, dueAtOnce(db, ANA).lines, now);
    const spent = () => new Map(db.all<{ sku: string; n: number }>("SELECT sku, SUM(units) AS n FROM spending GROUP BY sku").map((r) => [r.sku, r.n]));
    return what({
      db,
      now: () => now,
      op: (name, actor, input) => {
        const before = spent();
        const call = { ...base, actor, payment: { payer: "ana", member: actor }, now: (now += 1000) };
        db.begin();
        const a = answer(db, name, call, { organization: base.org, ...input }, OPERATION_BY_NAME.get(name)?.readOnly === true ? null : { key: `k${String(calls++)}`, hash: "" });
        if (db.changing) watchSoon(db, now);
        const { read, written } = db.used;
        db.settle(true);
        if (!a.ok) throw new Error(`${name}: ${a.error.message}`);
        const charged: Partial<Record<Sku, number>> = {};
        const paid = { read: 0, written: -ELSEWHERE };
        for (const [sku, n] of spent()) {
          const units = n - (before.get(sku) ?? 0);
          if (units === 0 || !isSku(sku)) continue;
          charged[sku] = units;
          const more = pays(sku, units);
          paid.read += more.read;
          paid.written += more.written;
        }
        expect(written, `${name} writes ${String(written)} rows, charged as ${JSON.stringify(charged)}`).toBeLessThanOrEqual(paid.written);
        expect(read, `${name} reads ${String(read)} rows, charged as ${JSON.stringify(charged)}`).toBeLessThanOrEqual(paid.read);
        return { reply: JSON.parse(a.json), charged };
      },
    });
  });
}

const TASK = { title: "Fix the build on the release branch", body: Array.from({ length: 300 }, (_, i) => `word${String(i)}`).join(" "), tags: ["a", "b"], needs: ["ts"], est: { p50: 2, p90: 5 } };
const OFFERS = { status: { capabilities: ["ts"], max_tasks: 9 } };

describe("what calls use", () => {
  it("is what an everyday one's price covers, with nothing more", async () => {
    await measured(({ op }) => {
      const only = (name: string, charged: object, want: object) => {
        expect(charged, name).toEqual(want);
      };
      const { reply, charged } = op("report_needed", "ana", { tasks: [TASK, { title: "Plain" }] });
      only("report_needed", charged, { write_call: 1, task_report: 2 });
      // Its first ask also makes the worker known, and puts what was reported in order.
      op("ask_for_work", "bot", { ...OFFERS, queues: ["none"] });
      op("ask_for_work", "cat", OFFERS);
      op("report_needed", "ana", { tasks: [TASK] });
      const asked = op("ask_for_work", "bot", OFFERS);
      only("ask_for_work", asked.charged, { read_call: 1, work_lease: 1 });
      const lease = { lease: asked.reply.lease.id, fence: asked.reply.lease.fence };
      only("heartbeat", op("heartbeat", "bot", { ...lease, progress: 0.5 }).charged, { write_call: 1 });
      only("an ask for nothing", op("ask_for_work", "eve", { queues: ["none"] }).charged, { read_call: 1 });
      op("set_wake_topic", "ana", { topic: "@ana/work", token: "sealed" });
      only("an ask that sleeps", op("ask_for_work", "eve", { queues: ["none"], wake: true }).charged, { read_call: 1 });
      const task = reply.created[1].id as string;
      for (const [name, input] of Object.entries({ list_tasks: {}, get_task: { task }, explain_task: { task }, search_tasks: { text: "plain" }, get_outstanding: {}, get_flow: {}, get_graph: { task }, list_workers: {}, list_events: {}, list_alerts: {}, get_alert_topic: {}, get_wake_topic: {}, list_policies: {}, list_queues: {}, list_my_leases: {} })) {
        only(name, op(name as "list_tasks", "bot", input as Body<"list_tasks">).charged, { read_call: 1 });
      }
      only("finish_task", op("finish_task", "ci", { task, notes: "Merged", evidence: [{ kind: "commit", ref: "0f1e2d" }] }).charged, { write_call: 1, more_written: 1 });
      only("forecast", op("forecast", "bot", {}).charged, { read_call: 1, forecast: 1 });
      only("system_run", op("system_run", "ana", {}).charged, { write_call: 1, forecast: 1 });
      only("system_run again", op("system_run", "ana", {}).charged, { write_call: 1 });
      only("list_digests", op("list_digests", "bot", {}).charged, { read_call: 1 });
      only("a forecast of nothing", op("forecast", "bot", { queue: "none" }).charged, { read_call: 1 });
    });
  });

  it("is paid for however much there is", async () => {
    await measured(({ op, db, now }) => {
      for (let i = 0; i < 30; i++) op("report_needed", "ana", { tasks: Array.from({ length: 100 }, (_, n) => ({ ...TASK, title: `T ${String(i)} ${String(n)}`, body: "" })) });
      // The first ask puts them all in order.
      expect(op("ask_for_work", "bot", OFFERS).charged.more_written).toBeGreaterThan(100);
      expect(op("ask_for_work", "bot", OFFERS).charged.more_written).toBeUndefined();
      expect(op("get_outstanding", "ana", {}).charged.more_read).toBeGreaterThan(1);
      const foretold = op("forecast", "ana", {});
      expect(foretold.reply.tasks).toBeGreaterThan(2900);
      expect(foretold.charged).toMatchObject({ read_call: 1, forecast: 1, more_read: expect.any(Number) as number });
      expect(op("system_run", "ana", {}).charged).toMatchObject({ write_call: 1, forecast: 1, more_read: expect.any(Number) as number });
      const { reply } = op("ask_for_work", "bot", OFFERS);
      op("report_done", "bot", { lease: reply.lease.id, fence: reply.lease.fence, outcome: "decomposed", parts: Array.from({ length: 50 }, (_, n) => ({ title: `P ${String(n)}`, ...(n > 0 ? { after: [`p${String(n - 1)}`] } : {}), key: `p${String(n)}` })) });
      const kept = op("ask_for_work", "bot", OFFERS).reply;
      op("report_done", "bot", { lease: kept.lease.id, fence: kept.lease.fence, outcome: "done", notes: TASK.body, evidence: [] });
      op("set_policy", "ana", { kind: "scoring", aging_days: 3 });
      // What the alarm does then is owed, a forecast included when there is a deadline to meet.
      op("report_needed", "ana", { tasks: [{ title: "By then", value_curve: { kind: "deadline", due: new Date(now() + 9 * DAY_MS).toISOString() } }] });
      db.begin();
      onAlarm(db, now() + DAY_MS);
      const { read } = db.used;
      db.settle(true);
      expect(read).toBeGreaterThan(PRICES.read_call.read);
      expect(dueAtOnce(db, ANA).lines).toContainEqual(["forecast", 1]);
      const due = dueAtOnce(db, ANA).lines.reduce((n, [sku, units]) => n + pays(sku, units).read, 0);
      expect(due).toBeGreaterThanOrEqual(read);
    });
  });

  it("is what drawing funds is charged for", async () => {
    const here = await measured(({ db, now }) => {
      db.begin();
      expectFunds(db, "g", ANA, now());
      openFunds(db, "g", ANA, 10_000, dueAtOnce(db, ANA).lines, now());
      for (const { id } of fundsToSettle(db, now(), ANA)) fundsSettled(db, id);
      const { written } = db.used;
      db.settle(true);
      // Two reservations were settled, one of them the organization's first.
      return written;
    });
    const { fetch } = fakeTally({ acct_a: 1_000_000 });
    const storage = memoryStorage();
    let kept = 0;
    const counted = { ...storage, get: storage.get.bind(storage), list: storage.list.bind(storage), put: async (...a: Parameters<typeof storage.put>) => { kept++; await storage.put(...a); }, delete: async (key: string) => { kept++; return storage.delete(key); } };
    const testEnv = env as unknown as Env;
    const was = globalThis.fetch;
    globalThis.fetch = fetch;
    try {
      const meter = meterOf(testEnv, counted);
      await meter.reserve("acct_a", 10_000, { id: "f1" });
      await meter.commit({ id: "f1", account: "acct_a" }, 5000);
      kept = 0;
      await meter.reserve("acct_a", 10_000, { id: "f2" });
      await meter.commit({ id: "f2", account: "acct_a" }, 5000);
      await meter.flush();
    } finally {
      globalThis.fetch = was;
    }
    // Besides, an alarm set by each object.
    expect(here + kept + 2, `${String(here)} here, ${String(kept)} at the payer's`).toBeLessThanOrEqual(pays("funds", 1).written);
  });
});
