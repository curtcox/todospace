// Money (PLAN §10): what calls cost and whom, budgets, and what still works when nobody can pay.
import { SELF, env, runDurableObjectAlarm } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OPERATIONS, PRICES, unitsOf, type ChargeFor } from "@todospace/spec";
import type { Env } from "../src/env.ts";
import { ledgerOf } from "../src/providers/index.ts";
import { localLedgerAdmin } from "../src/providers/local.ts";
import { answerApproval, device, ownerDevice, OWNER_GRANTS } from "./dba-device.ts";
import { daysKept, fundsOf, owedBy, settled, stubOfOrg as stub } from "./org/funds.ts";
import { TALLY_KEY, fakeTally } from "./tally.ts";

const testEnv = env as unknown as Env;
const money = localLedgerAdmin(testEnv.DB);
const { read_call, write_call, dba_decision, funds, waiting } = PRICES;
/** What one task costs to report, and to be given. */
const REPORTED = write_call.microdollars + PRICES.task_report.microdollars;
const GIVEN = read_call.microdollars + PRICES.work_lease.microdollars;

const as = (name: string) => async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
  const res = await SELF.fetch(`https://todospace.test${path}`, { method, headers: { authorization: `LocalDev ${name}`, ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: res.status, body: (await res.json()) as any };
};
const ana = as("ana");

/** An organization ana made, whose payer she is, with this much to spend. */
async function paidBy(microdollars?: number) {
  if (microdollars !== undefined) await money.setBalance("local:ana", microdollars);
  const org = (await ana("POST", "/v1/organizations", { name: "Ops" })).body.id as string;
  const at = (path: string) => `/v1/organizations/${org}/${path}`;
  const usage = async (who = ana) => (await who("GET", at("usage"))).body;
  const task = (title = "Ship", headers = {}) => ana("POST", at("tasks"), { tasks: [{ title }] }, headers);
  const join = async (name: string, roles: string[]) => {
    const { code } = (await ana("POST", at("invitations"), { roles })).body;
    await as(name)("POST", "/v1/invitations/accept", { code });
    return as(name);
  };
  return { org, at, usage, task, join };
}
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("what a call costs", () => {
  it("is the units its reply has", () => {
    const of = (name: string) => OPERATIONS.find((o) => o.name === name)?.charge?.also as ChargeFor;
    expect(unitsOf(of("report_needed"), { created: [{ existing: false }, { existing: true }, { existing: false }] })).toBe(2);
    expect(unitsOf(of("ask_for_work"), { outcome: "task", lease: {}, resumed: false })).toBe(1);
    expect(unitsOf(of("ask_for_work"), { outcome: "task", lease: {}, resumed: true })).toBe(0);
    expect(unitsOf(of("ask_for_work"), { outcome: "try_again_later" })).toBe(0);
    expect(unitsOf(of("report_done"), { outcome: "done" })).toBe(0);
    expect(unitsOf(of("report_done"), { outcome: "decomposed", parts: ["a", "b"] })).toBe(2);
  });

  it("is charged to the payer by member and kind, and settled for what was spent", async () => {
    const { org, at, usage, task, join } = await paidBy(100_000);
    const bo = await join("bo", ["worker"]);
    await task();
    const { lease } = (await bo("POST", at("work/ask"), {})).body;
    await bo("POST", at(`leases/${lease.id}/heartbeat`), { fence: lease.fence });
    await bo("POST", at(`leases/${lease.id}/report`), { fence: lease.fence, outcome: "done" });
    await bo("POST", at("work/ask"), {});
    await bo("GET", at("tasks"));
    const bots = GIVEN + 2 * write_call.microdollars + 2 * read_call.microdollars;
    const spent = funds.microdollars + REPORTED + bots;
    const seen = await usage();
    expect(seen).toMatchObject({
      payer: "local:ana",
      spent_microdollars: spent,
      monthly_microdollars: null,
      members: [
        { principal: "local:bo", spent_microdollars: bots },
        { principal: "local:ana", spent_microdollars: REPORTED },
        { principal: "system", spent_microdollars: funds.microdollars },
      ],
      by_sku: [{ sku: "write_call", units: 3 }, { sku: "work_lease", units: 1 }, { sku: "task_report", units: 1 }, { sku: "read_call", units: 3 }, { sku: "funds", units: 1 }],
    });
    expect(seen.month).toMatch(/^\d{4}-\d\d$/);
    await settled(org);
    expect(await money.balance("local:ana")).toBe(100_000 - spent);
    expect((await usage()).allowance_microdollars).toBe(100_000 - spent);
    // Settled again, nothing more is taken.
    await settled(org);
    expect(await money.balance("local:ana")).toBe(100_000 - spent);
  });

  it("is nothing for a refusal, a dry run or a retry; but a dry read is a read", async () => {
    const { at, usage, task } = await paidBy();
    const key = { "idempotency-key": "k1" };
    const first = await task("Once", key);
    expect((await task("Once", key)).body).toEqual(first.body);
    await ana("POST", `${at("tasks")}?dry_run=true`, { tasks: [{ title: "Dry" }] });
    expect((await ana("GET", at("tasks/tsk_00000000000000000000000000"))).status).toBe(404);
    expect((await usage()).spent_microdollars).toBe(funds.microdollars + REPORTED);
    await ana("GET", `${at("tasks")}?dry_run=true`);
    expect((await usage()).spent_microdollars).toBe(funds.microdollars + REPORTED + read_call.microdollars);
  });

  it("counts the time an ask is held, whatever it answers", async () => {
    const { at, usage, task } = await paidBy();
    const units = async () => Object.fromEntries((await usage()).by_sku.map((s: { sku: string; units: number }) => [s.sku, s.units]));
    await ana("POST", at("work/ask"), { wait_s: 1 });
    expect(await units()).toMatchObject({ read_call: 1, waiting: 1 });
    const asked = ana("POST", at("work/ask"), { wait_s: 20 });
    await new Promise((resolve) => setTimeout(resolve, 300));
    await task();
    expect((await asked).body.outcome).toBe("task");
    // Woken at once, it pays for the time it had waited and the lease, and for one call.
    expect(await units()).toMatchObject({ read_call: 2, waiting: 2, work_lease: 1 });
    // A dry run is answered now.
    const started = Date.now();
    await ana("POST", `${at("work/ask")}?dry_run=true`, { wait_s: 20 });
    expect(Date.now() - started).toBeLessThan(5000);
    expect(waiting.microdollars).toBeGreaterThan(0);
  });

  it("is published", async () => {
    const res = await SELF.fetch("https://todospace.test/v1/prices");
    const { prices, currency } = (await res.json()) as any;
    expect([res.status, currency]).toEqual([200, "USD"]);
    expect(prices.map((p: { sku: string }) => p.sku)).toEqual(Object.keys(PRICES));
    for (const p of prices) expect(p.microdollars).toBeGreaterThan(p.cost_microdollars);
  });

  it("is right when many come at once, drawing the funds once", async () => {
    const { org, usage, task } = await paidBy(100_000);
    await Promise.all(Array.from({ length: 20 }, (_, i) => task(`t${String(i)}`)));
    expect((await usage()).spent_microdollars).toBe(funds.microdollars + 20 * REPORTED);
    expect(await fundsOf(org)).toEqual([{ held: 10_000, spent: funds.microdollars + 20 * REPORTED }]);
  });
});

describe("what is kept", () => {
  it("is charged for by the megabyte, while someone pays", async () => {
    const { org, at, usage, task } = await paidBy();
    await task();
    const months = async () => ((await usage()).by_sku as { sku: string; units: number }[]).find((s) => s.sku === "storage_month")?.units ?? 0;
    // A megabyte is the least. Half a month of it is not yet one; the rest makes it so.
    await daysKept(org, 15);
    expect(await months()).toBe(0);
    await daysKept(org, 16);
    expect(await months()).toBe(1);
    expect((await usage()).members).toContainEqual(expect.objectContaining({ principal: "system" }));
    await ana("DELETE", at("payer"));
    await daysKept(org, 90);
    expect(await owedBy(org)).toEqual([]);
    // Someone pays again: from then on, not for the time between.
    await ana("PUT", at("payer"));
    await settled(org);
    await task();
    await daysKept(org, 31);
    expect(await months()).toBe(2);
  });

  it("is owed until its payer can pay, and charged with the next call that is", async () => {
    const { org, usage, task } = await paidBy();
    await task();
    await settled(org);
    await money.setBalance("local:ana", 0);
    await daysKept(org, 61);
    expect((await owedBy(org)).find((o) => o.sku === "storage_month")?.units).toBeGreaterThanOrEqual(2);
    expect((await task()).status).toBe(402);
    await money.setBalance("local:ana", 100_000);
    expect((await task()).status).toBe(200);
    expect((await usage()).by_sku).toContainEqual(expect.objectContaining({ sku: "storage_month", units: 2 }));
  });
});

describe("when there is no money", () => {
  it("refuses what costs, and lets work under way be finished", async () => {
    // Enough for one task, its lease, and nothing more.
    const { at, task } = await paidBy(funds.microdollars + REPORTED + GIVEN);
    await task();
    const { lease } = (await ana("POST", at("work/ask"), {})).body;
    expect(await task()).toMatchObject({ status: 402, body: { error: { code: "payment_required", reason: "allowance_exhausted", required_microdollars: funds.microdollars + REPORTED, topup_url: null } } });
    expect((await ana("GET", at("tasks"))).status).toBe(402);
    expect((await ana("POST", at(`leases/${lease.id}/heartbeat`), { fence: lease.fence })).status).toBe(200);
    expect((await ana("POST", at(`leases/${lease.id}/report`), { fence: lease.fence, outcome: "decomposed", parts: [{ title: "a" }] })).body).toMatchObject({ outcome: "decomposed" });
    // An owner can still see and stop things.
    expect((await ana("PUT", at("pause"), {})).status).toBe(200);
    expect((await ana("GET", at("members"))).status).toBe(200);
    // With more, it goes on.
    await money.setBalance("local:ana", 1000);
    expect((await task()).status).toBe(200);
  });

  it("leaves no task given out that was not paid for", async () => {
    const { at, task } = await paidBy(funds.microdollars + REPORTED);
    await task();
    expect((await ana("POST", at("work/ask"), {})).body.error).toMatchObject({ reason: "allowance_exhausted" });
    await money.setBalance("local:ana", 1000);
    expect((await ana("POST", at("work/ask"), {})).body).toMatchObject({ outcome: "task", resumed: false });
  });
});

describe("budgets", () => {
  it("stop the organization, or one member, for the month", async () => {
    const { at, usage, task, join } = await paidBy();
    const bo = await join("bo", ["worker"]);
    const set = (body: object) => ana("PUT", at("budget"), body);
    expect((await set({ principal: "local:bo", monthly_microdollars: read_call.microdollars })).body).toEqual({ principal: "local:bo", monthly_microdollars: read_call.microdollars });
    expect((await bo("GET", at("tasks"))).status).toBe(200);
    expect((await bo("GET", at("tasks"))).body.error).toMatchObject({ code: "payment_required", reason: "member_budget_reached", spent_microdollars: read_call.microdollars, resets_at: expect.stringMatching(/-01T00:00:00.000Z$/) });
    expect((await task()).status).toBe(200);
    await set({ monthly_microdollars: funds.microdollars + read_call.microdollars + REPORTED });
    expect((await task()).body.error).toMatchObject({ reason: "budget_reached" });
    expect(await usage()).toMatchObject({ monthly_microdollars: funds.microdollars + read_call.microdollars + REPORTED, members: [{ principal: "local:ana", monthly_microdollars: null }, { principal: "system" }, { principal: "local:bo", monthly_microdollars: read_call.microdollars }] });
    await set({});
    expect((await task()).status).toBe(200);
    expect((await set({ principal: "local:nobody", monthly_microdollars: 5 })).status).toBe(404);
    // A new month begins again.
    expect((await ana("GET", `${at("usage")}?month=2020-01`)).body).toMatchObject({ spent_microdollars: 0, by_sku: [] });
  });

  it("are for owners to see and set", async () => {
    const { at, join } = await paidBy();
    const manager = await join("cy", ["manager"]);
    expect((await manager("GET", at("usage"))).status).toBe(403);
    expect((await manager("PUT", at("budget"), {})).status).toBe(403);
    expect((await manager("PUT", at("payer"))).status).toBe(403);
  });
});

describe("who pays", () => {
  it("is an owner by their own word, and nobody once they are no longer one", async () => {
    const { org, at, usage, task, join } = await paidBy(10_000);
    const bo = await join("bo", ["owner"]);
    await task();
    // Only the payer is told what they have.
    expect((await usage()).allowance_microdollars).not.toBeNull();
    expect((await usage(bo)).allowance_microdollars).toBeNull();
    expect((await bo("PUT", at("payer"))).body).toEqual({ payer: "local:bo" });
    await task();
    await settled(org);
    expect(await money.balance("local:ana")).toBe(10_000 - funds.microdollars - REPORTED);
    expect((await ana("PUT", at("members/local:bo/roles"), { roles: ["worker"] })).status).toBe(200);
    expect((await task()).body.error).toMatchObject({ code: "payment_required", reason: "no_payer" });
    await ana("PUT", at("payer"));
    expect((await task()).status).toBe(200);
    expect((await ana("DELETE", at("payer"))).body).toEqual({ payer: null });
    expect((await task()).body.error).toMatchObject({ reason: "no_payer" });
    expect(((await ana("GET", at("member-changes"))).body.changes as { type: string }[]).map((c) => c.type).slice(0, 3)).toEqual(["payer.cleared", "payer.set", "member.roles_set"]);
  });

  it("is not whoever made it with a credential that may not say so", async () => {
    const res = await ana("POST", "/v1/organizations", { name: "Ops" }, { "x-localdev-scopes": "tasks:report" });
    expect((await ana("POST", `/v1/organizations/${res.body.id as string}/tasks`, { tasks: [{ title: "x" }] })).body.error).toMatchObject({ reason: "no_payer" });
  });
});

describe("an outsider's money", () => {
  const cy = { payer: "local:cy", member: "local:cy", outsider: true };

  it("pays for their own calls, and for nothing of the organization's", async () => {
    const { org, usage, task } = await paidBy(100_000);
    await money.setBalance("local:cy", 100_000);
    await task();
    await daysKept(org, 31);
    await settled(org);
    const before = await usage();
    const owed = await owedBy(org);
    await ana("PUT", `/v1/organizations/${org}/budget`, { monthly_microdollars: 1 });
    expect(await stub(org).charge(cy, "write_call")).toBeNull();
    expect(await owedBy(org)).toEqual(owed);
    expect((await usage()).by_sku).toEqual(before.by_sku);
    await stub(org).refund(cy, "write_call");
    expect(await stub(org).charge(cy, "task_report")).toBeNull();
    await settled(org);
    expect(await money.balance("local:cy")).toBe(100_000 - funds.microdollars - PRICES.task_report.microdollars);
  });

  it("is kept beside the payer's, each open for its own", async () => {
    const { org, task } = await paidBy(100_000);
    await money.setBalance("local:cy", 100_000);
    for (let i = 0; i < 2; i++) {
      await task();
      await stub(org).charge(cy, "write_call");
    }
    expect((await fundsOf(org)).sort((x, y) => Number(x.spent) - Number(y.spent))).toEqual([
      { held: 10_000, spent: funds.microdollars + 2 * write_call.microdollars },
      { held: 10_000, spent: funds.microdollars + 2 * REPORTED },
    ]);
  });

  it("starts no rent, and is asked for when there is too little", async () => {
    const { org, at } = await paidBy();
    await ana("DELETE", at("payer"));
    await money.setBalance("local:cy", funds.microdollars);
    expect(await stub(org).charge(cy, "write_call")).toMatchObject({ error: { code: "payment_required", message: expect.stringContaining("who pays for this call") } });
    await money.setBalance("local:cy", 1000);
    expect(await stub(org).charge(cy, "write_call")).toBeNull();
    await daysKept(org, 90);
    expect(await owedBy(org)).toEqual([]);
  });
});

describe("asking devicebasedauth.org", () => {
  it("is charged for each time it decides, though the change itself is free", async () => {
    const owner = await ownerDevice("ana");
    const org = (await owner.call("POST", "/v1/organizations", { name: "Ops" })).body.id as string;
    const at = (path: string) => `/v1/organizations/${org}/${path}`;
    const asking = await device("ana", { kind: "desktop", grants: OWNER_GRANTS });
    await answerApproval((await asking.call("PUT", at("pause"), {})).body.error);
    expect((await asking.call("PUT", at("pause"), {})).status).toBe(200);
    expect((await owner.call("GET", at("usage"))).body).toMatchObject({ spent_microdollars: funds.microdollars + 2 * dba_decision.microdollars, by_sku: [{ sku: "dba_decision", units: 2 }, { sku: "funds", units: 1 }] });
  });

  it("is refused for what costs when it cannot be paid for, but not for putting money right", async () => {
    const owner = await ownerDevice("ana");
    const { payer } = (await owner.call("PUT", `/v1/organizations/${(await owner.call("POST", "/v1/organizations", { name: "Ops" })).body.id as string}/payer`)).body;
    await money.setBalance(payer, 0);
    const org = (await owner.call("POST", "/v1/organizations", { name: "Ops" })).body.id as string;
    const asking = await device("ana", { kind: "desktop", grants: OWNER_GRANTS });
    expect((await asking.call("PUT", `/v1/organizations/${org}/queues/docs`, {})).body.error).toMatchObject({ code: "payment_required" });
    expect((await asking.call("PUT", `/v1/organizations/${org}/budget`, {})).body.error).toMatchObject({ code: "step_up_required" });
  });

  it("is given back when there is no answer", async () => {
    const { org, usage } = await paidBy();
    const payment = { payer: "local:ana", member: "local:ana" };
    expect(await stub(org).charge(payment, "dba_decision")).toBeNull();
    await stub(org).refund(payment, "dba_decision");
    expect(await fundsOf(org)).toEqual([{ held: 10_000, spent: funds.microdollars }]);
    expect((await usage()).by_sku).toContainEqual({ sku: "dba_decision", units: 0, spent_microdollars: 0 });
  });
});

describe("tally", () => {
  const tallyEnv = { ...testEnv, LEDGER_PROVIDER: "tally" } as Env;
  const uniqueAccount = () => `acct_${crypto.randomUUID()}`;
  const payerOf = (account: string) => `dba:${account}`;
  const withTally = (holds: Record<string, number>) => {
    const { tally, fetch } = fakeTally(holds);
    vi.stubGlobal("fetch", fetch);
    return tally;
  };

  it("is asked once for many reservations, and is paid what was spent", async () => {
    const account = uniqueAccount();
    const payer = payerOf(account);
    const tally = withTally({ [account]: 60_000 });
    const ledger = ledgerOf(tallyEnv);
    for (const id of ["a", "b", "b"]) expect(await ledger.reserve({ payer, id, microdollars: 10_000, atLeast: 50 })).toEqual({ ok: true, microdollars: 10_000 });
    expect(tally.calls).toEqual(["https://tally.devicebasedauth.org/v1/service/leases"]);
    // A tally that is down is paid later, and once.
    tally.down = true;
    await ledger.commit({ payer, id: "a" }, 10_000);
    await ledger.commit({ payer, id: "a" }, 10_000);
    await ledger.commit({ payer, id: "b" }, 0);
    const object = testEnv.PAYER.get(testEnv.PAYER.idFromName(account));
    await runDurableObjectAlarm(object);
    expect(tally.revenue).toBe(0);
    tally.down = false;
    await vi.waitFor(async () => {
      await runDurableObjectAlarm(object);
      expect(tally.revenue).toBe(10_000);
    }, 5000);
    expect(await ledger.allowance(payer)).toBe(50_000);
  });

  it("gives what an account has left, then says where to add more", async () => {
    const account = uniqueAccount();
    const payer = payerOf(account);
    withTally({ [account]: 120 });
    const ledger = ledgerOf(tallyEnv);
    expect(await ledger.reserve({ payer, id: "a", microdollars: 10_000, atLeast: 100 })).toEqual({ ok: true, microdollars: 120 });
    expect(await ledger.reserve({ payer, id: "b", microdollars: 10_000, atLeast: 100 })).toEqual({ ok: false, topup_url: "https://tally.devicebasedauth.org" });
  });

  it("pays for nothing when it cannot be asked", async () => {
    const account = uniqueAccount();
    const tally = withTally({ [account]: 10_000 });
    tally.down = true;
    await expect(ledgerOf(tallyEnv).reserve({ payer: payerOf(account), id: "a", microdollars: 100, atLeast: 100 })).rejects.toThrow("tally could not be reached");
    await expect(ledgerOf(tallyEnv).reserve({ payer: "local:ana", id: "a", microdollars: 100, atLeast: 100 })).rejects.toThrow("no account in tally");
  });

  it("is needed with a key, or nothing is charged", () => {
    const { TALLY_KEY: _, ...keyless } = tallyEnv;
    expect(TALLY_KEY).toBe(testEnv.TALLY_KEY);
    expect(() => ledgerOf(keyless)).toThrow("not set up to charge");
  });
});
