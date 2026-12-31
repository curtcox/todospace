// The instance tells its operator of its own faults (worker/src/faults.ts, durable/faults.ts), once each, and says
// where people's reports go. docs/problem-reports.md has the rules.
import { createExecutionContext, env, runInDurableObject, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OPERATIONS } from "@todospace/spec";
import { FaultsDO } from "../src/durable/faults.ts";
import type { Env } from "../src/env.ts";
import { ApiError } from "../src/errors.ts";
import { urgencyOf } from "../src/faults.ts";
import { createApp } from "../src/http.ts";
import type { Fault } from "../src/objects.ts";
import { HANDLERS } from "../src/ops/index.ts";
import type { ErasedHandlers } from "../src/ops/types.ts";
import { bearer, BASE } from "./dba-device.ts";
import { operator } from "./reports.ts";

const testEnv = env as unknown as Env;
const { settings, relay, fetch } = await operator();
const PRIVATE = "Fire Pat Smith on Friday, key hunter2";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const START = Date.UTC(2027, 0, 4, 9);

/** Its own object for each test, with the operator's setting, which the object's own environment lacks. */
function instance(more: Partial<Env> = { PROBLEM_REPORTS: JSON.stringify(settings) }) {
  const stub = testEnv.FAULTS.get(testEnv.FAULTS.newUniqueId());
  const within = <T>(what: (faults: FaultsDO) => Promise<T>) => runInDurableObject(stub, (_, state) => what(new FaultsDO(state, { ...testEnv, ...more })));
  const note = (fault: Fault) => within((faults) => faults.note(fault));
  const named: Env = { ...testEnv, ...more, FAULTS: { idFromName: () => "one", get: () => ({ note }) } as unknown as Env["FAULTS"] };
  return { note, alarm: () => within((faults) => faults.alarm()), env: named };
}
const fault = (more: Partial<Fault> = {}): Fault => ({ code: "unavailable", reason: "ledger_not_set_up", doing: "report_needed", urgency: "at_once", request: "9f0c1d2e3a4b5c6d-ORD", ...more });
const outage = fault({ reason: "ledger_unavailable", urgency: "if_it_lasts" });
const times = () => relay.came.map((r) => r.report.steps[0]?.detail.times);

beforeEach(() => {
  vi.stubGlobal("fetch", fetch);
  vi.useFakeTimers({ toFake: ["Date"], now: START });
  relay.came = [];
  relay.tried = 0;
  relay.down = false;
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("what the operator is told of", () => {
  it("is what they must put right, and not what the caller must", () => {
    expect(urgencyOf(new ApiError("internal", "x"))).toBe("at_once");
    expect(urgencyOf(new ApiError("unavailable", "x", { reason: "ledger_not_set_up" }))).toBe("at_once");
    expect(urgencyOf(new ApiError("forbidden", "x", { reason: "online_not_set_up" }))).toBe("at_once");
    expect(urgencyOf(new ApiError("unavailable", "x", { reason: "ledger_unavailable" }))).toBe("if_it_lasts");
    expect(urgencyOf(new ApiError("unavailable", "x", { reason: "payer_without_account" }))).toBeNull();
    for (const code of ["payment_required", "validation_failed", "forbidden", "not_found", "rate_limited"] as const) expect(urgencyOf(new ApiError(code, "x"))).toBeNull();
  });

  it("comes once for a fault, sealed, without a credential, and then once a day with how often it was", async () => {
    const { note, alarm } = instance();
    for (let i = 0; i < 3; i++) await note(fault());
    expect(relay.came).toHaveLength(1);
    const [first] = relay.came;
    expect(first?.request.headers.has("authorization")).toBe(false);
    expect(first?.report).toMatchObject({ app: "todospace at todospace.test", steps: [{ what: "fault", detail: { doing: "report_needed", code: "unavailable", reason: "ledger_not_set_up", times: 1, first: "2027-01-04T09:00:00.000Z" } }], errors: [{ message: "unavailable ledger_not_set_up", request_id: "9f0c1d2e3a4b5c6d-ORD" }] });
    vi.setSystemTime(START + 23 * HOUR);
    await alarm();
    expect(relay.came).toHaveLength(1);
    vi.setSystemTime(START + 24 * HOUR);
    await alarm();
    expect(times()).toEqual([1, 2]);
    // The same sender each time, so SubEtha's limit for one holds.
    expect(relay.came[1]?.device).toBe(first?.device);
    vi.setSystemTime(START + 72 * HOUR);
    await alarm();
    expect(relay.came).toHaveLength(2);
    // Over and forgotten: the next is a new one.
    await note(fault());
    expect(times()).toEqual([1, 2, 1]);
  });

  it("is a service out of reach only once it has lasted", async () => {
    const { note } = instance();
    await note(outage);
    vi.setSystemTime(START + 9 * MINUTE);
    await note(outage);
    expect(relay.came).toHaveLength(0);
    vi.setSystemTime(START + 10 * MINUTE);
    await note(outage);
    expect(times()).toEqual([3]);

    const other = instance();
    await other.note(outage);
    // Hours apart, each passed by itself.
    vi.setSystemTime(START + 5 * HOUR);
    await other.note(outage);
    expect(relay.came).toHaveLength(1);
  });

  it("waits for SubEtha when that is down, without asking it at every call", async () => {
    const { note, alarm } = instance();
    relay.down = true;
    for (let i = 0; i < 5; i++) await note(fault());
    expect(relay.tried).toBe(1);
    relay.down = false;
    vi.setSystemTime(START + HOUR);
    await alarm();
    expect(times()).toEqual([5]);
  });

  it("is ten reports a day at most, whatever goes wrong", async () => {
    const { note, alarm } = instance();
    for (let i = 0; i < 15; i++) await note(fault({ doing: `operation_${String(i)}` }));
    expect(relay.came).toHaveLength(10);
    vi.setSystemTime(START + 24 * HOUR);
    await alarm();
    expect(new Set(relay.came.map((r) => r.report.steps[0]?.detail.doing)).size).toBe(15);
  });

  it("is nothing where no operator takes reports, or the setting holds a private key", async () => {
    for (const PROBLEM_REPORTS of [undefined, "", "{", JSON.stringify({ ...settings, key: { ...settings.key, d: "x".repeat(43) } })]) {
      const { note, env: named } = instance({ PROBLEM_REPORTS });
      await note(fault());
      const said = await createApp({ operations: OPERATIONS, handlers: HANDLERS }).fetch(new Request(`${BASE}/v1/sign-in`), named, createExecutionContext());
      expect(await said.json()).toMatchObject({ problem_reports: null });
    }
    expect(relay.tried).toBe(0);
  });
});

describe("a failing call", () => {
  const failing = (e: Error): ErasedHandlers => ({ ...HANDLERS, create_organization: async () => {
    await Promise.resolve();
    throw e;
  } });
  async function call(handlers: ErasedHandlers, { env: named }: ReturnType<typeof instance>, surface: "rest" | "mcp" = "rest"): Promise<unknown> {
    const { headers } = await bearer("ana", { grants: [{ actions: ["todospace:*"] }] });
    const ctx = createExecutionContext();
    const input = { name: PRIVATE };
    const body = surface === "rest" ? input : { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "create_organization", arguments: input } };
    const res = await createApp({ operations: OPERATIONS, handlers }).fetch(new Request(BASE + (surface === "rest" ? "/v1/organizations" : "/mcp"), { method: "POST", headers: { ...headers, "content-type": "application/json", accept: "application/json", "cf-ray": "abc-ORD" }, body: JSON.stringify(body) }), named, ctx);
    const said = await res.json();
    await waitOnExecutionContext(ctx);
    return said;
  }

  it("tells the operator which operation and why, and none of what the call or the error said", async () => {
    vi.useRealTimers();
    const said = await call(failing(new TypeError(`cannot keep ${PRIVATE}`)), instance());
    expect(said).toMatchObject({ error: { code: "internal" } });
    expect(relay.came).toHaveLength(1);
    expect(relay.came[0]?.report.steps[0]?.detail).toMatchObject({ doing: "create_organization", code: "internal" });
    expect(JSON.stringify(relay.came[0]?.report)).not.toMatch(/Pat|Smith|hunter2|ana/);
  });

  it("over MCP tells them the same", async () => {
    vi.useRealTimers();
    await call(failing(new ApiError("unavailable", PRIVATE, { reason: "no_sealing_key" })), instance(), "mcp");
    expect(relay.came.map((r) => r.report.steps[0]?.detail)).toMatchObject([{ doing: "create_organization", reason: "no_sealing_key" }]);
    expect(JSON.stringify(relay.came[0]?.report)).not.toMatch(/Pat|Smith|hunter2/);
  });

  it("answers the same when the fault cannot be noted, and tells nobody of a refusal that is the caller's", async () => {
    vi.useRealTimers();
    const broken = instance();
    broken.env.FAULTS = { idFromName: () => { throw new Error("gone"); } } as unknown as Env["FAULTS"];
    expect(await call(failing(new ApiError("unavailable", "no key", { reason: "no_sealing_key" })), broken)).toMatchObject({ error: { reason: "no_sealing_key" } });
    await call(failing(new ApiError("payment_required", "too little")), instance());
    expect(relay.tried).toBe(0);
  });
});

describe("where a person's report goes", () => {
  it("is said to anyone, with the public key alone", async () => {
    const { env: named } = instance();
    const said = await createApp({ operations: OPERATIONS, handlers: HANDLERS }).fetch(new Request(`${BASE}/v1/sign-in`), { ...named, VERSION: { id: "v", tag: "0123456789ab", timestamp: "" } }, createExecutionContext());
    expect(await said.json()).toMatchObject({ problem_reports: { to: settings, relay: "https://subetha.us", release: "0123456789ab" } });
  });

  it("is the one other site a page may call, and only where reports are taken", async () => {
    const policy = async (named: Env) => {
      const ASSETS = { fetch: async () => new Response("<html>", { headers: { "content-security-policy": "default-src 'none'; connect-src 'self'; base-uri 'none'" } }) } as unknown as Fetcher;
      return (await createApp({ operations: OPERATIONS, handlers: HANDLERS }).fetch(new Request(`${BASE}/work`), { ...named, ASSETS }, createExecutionContext())).headers.get("content-security-policy");
    };
    expect(await policy(instance().env)).toBe("default-src 'none'; connect-src 'self' https://subetha.us; base-uri 'none'");
    expect(await policy(instance({}).env)).toBe("default-src 'none'; connect-src 'self'; base-uri 'none'");
  });
});
