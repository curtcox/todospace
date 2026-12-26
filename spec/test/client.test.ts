// The client's retries: a call that gets no answer is sent again, a write with the same key.
import { describe, expect, it } from "vitest";
import vectors from "../vectors/wire.json" with { type: "json" };
import { IDEMPOTENCY_HEADER, OPERATIONS, createClient, explain, isPassing, mustSignInAgain, requestFor, type Approval, type ClientOptions, type TodospaceError } from "../src/index.ts";

type Answer = "dropped" | "cut short" | number;

/** A client whose server gives these answers in turn (the last one from then on), and the keys it was sent. */
function client(...answers: Answer[]) {
  const keys: (string | null)[] = [];
  const c = createClient({
    baseUrl: "https://todospace.test",
    retryDelays_ms: [0, 0],
    fetch: async (_url, init) => {
      keys.push(new Headers(init?.headers).get(IDEMPOTENCY_HEADER));
      const a = answers[Math.min(keys.length, answers.length) - 1] ?? 200;
      if (a === "dropped") throw new TypeError("fetch failed");
      if (a === "cut short") {
        let sent = false;
        const part = () => (sent ? Promise.reject(new TypeError("terminated")) : ((sent = true), Promise.resolve(new TextEncoder().encode('{"ok":'))));
        return new Response(new ReadableStream({ pull: async (c) => part().then((p) => c.enqueue(p), (e: unknown) => c.error(e)) }), { headers: { "content-type": "application/json" } });
      }
      const body = a === 200 ? { ok: true } : { error: { code: a === 503 ? "unavailable" : "conflict", message: "no" } };
      return new Response(JSON.stringify(body), { status: a, headers: { "content-type": "application/json" } });
    },
  });
  return { c, keys };
}

describe("the client", () => {
  it("sends a write again with the same key when it gets no answer, and a new key for each call", async () => {
    const { c, keys } = client("dropped", 503, 200);
    expect(await c.call("create_organization", { name: "Acme" })).toEqual({ ok: true });
    expect(keys).toHaveLength(3);
    expect(new Set(keys).size).toBe(1);
    expect(keys[0]).toMatch(/^[0-9a-f-]{36}$/);
    await c.call("create_organization", { name: "Acme" });
    expect(keys[3]).not.toBe(keys[0]);
    await c.call("create_organization", { name: "Acme" }, { idempotencyKey: "mine" });
    expect(keys[4]).toBe("mine");
  });

  it("asks again when an answer breaks off, with the same key", async () => {
    const { c, keys } = client("cut short", 200);
    expect(await c.call("create_organization", { name: "Acme" })).toEqual({ ok: true });
    expect(keys).toEqual([keys[0], keys[0]]);
    await expect(client("cut short").c.call("whoami", {})).rejects.toThrow("terminated");
  });

  it("gives up after its retries, with the last failure", async () => {
    const dropped = client("dropped");
    await expect(dropped.c.call("whoami", {})).rejects.toThrow("fetch failed");
    expect(dropped.keys).toHaveLength(3);
    await expect(client(503).c.call("whoami", {})).rejects.toMatchObject({ status: 503, code: "unavailable" });
  });

  it("does not repeat a refusal, and sends no key where none is needed", async () => {
    const refused = client(409);
    await expect(refused.c.call("create_organization", { name: "Acme" })).rejects.toMatchObject({ code: "conflict" });
    expect(refused.keys).toHaveLength(1);
    const { c, keys } = client(200);
    await c.call("whoami", {});
    await c.call("heartbeat", { organization: "org_a", lease: "ls_a", fence: 1 });
    await c.call("report_needed", { organization: "org_a", tasks: [{ title: "T" }] }, { dryRun: true });
    expect(keys).toEqual([null, null, null]);
  });
});

describe("a call that needs someone's approval", () => {
  /** A client whose server refuses so, in turn, and then does what is asked; and the keys it was sent. */
  function waiting(options: Partial<ClientOptions>, ...refusals: object[]) {
    const keys: (string | null)[] = [];
    const c = createClient({
      baseUrl: "https://todospace.test",
      fetch: async (_url, init) => {
        const error = refusals[keys.push(new Headers(init?.headers).get(IDEMPOTENCY_HEADER)) - 1];
        return Response.json(error === undefined ? { ok: true } : { error: { code: "step_up_required", message: "no", ...error } }, { status: error === undefined ? 200 : 403 });
      },
      ...options,
    });
    return { keys, call: () => c.call("create_organization", { name: "Acme" }) };
  }
  const PENDING = { reason: "approval_pending", retry_after_s: 0 };
  const refusal = (called: Promise<unknown>) => called.then(() => null, (e: unknown) => e as TodospaceError);

  it("is made again with the same key until it is given, saying once where", async () => {
    const asked: Approval[] = [];
    const { keys, call } = waiting({ approvals: { wait_s: 60, asked: (a) => asked.push(a) } }, { ...PENDING, approve_url: "https://dba.test/a" }, PENDING);
    expect(await call()).toEqual({ ok: true });
    expect(keys).toHaveLength(3);
    expect(new Set(keys).size).toBe(1);
    expect(asked).toEqual([{ retry_after_s: 0, approve_url: "https://dba.test/a" }]);
  });

  it("is refused at once by a client that does not wait, or not as long, and may be made later", async () => {
    for (const [options, retry_after_s] of [[{}, 0], [{ approvals: { wait_s: 1 } }, 2]] as const) {
      const told: string[] = [];
      const { keys, call } = waiting({ ...options, refused: (e) => told.push(e.code) }, { ...PENDING, retry_after_s });
      expect(isPassing(await refusal(call()))).toBe(true);
      expect(keys).toHaveLength(1);
      expect(told).toEqual(["step_up_required"]);
    }
  });

  it("does not wait for a person to sign in again, nor show an address that is not one", async () => {
    const { keys, call } = waiting({ approvals: { wait_s: 60 } }, { reason: "sign_in_again" });
    const e = await refusal(call());
    expect([mustSignInAgain(e), isPassing(e), keys.length]).toEqual([true, false, 1]);
    const asked: Approval[] = [];
    await waiting({ approvals: { wait_s: 60, asked: (a) => asked.push(a) } }, { ...PENDING, approve_url: "https://a.test/\u001b[2J" }).call();
    expect(asked).toEqual([{ retry_after_s: 0, approve_url: null }]);
  });
});

describe("a call over HTTP (spec/vectors/wire.json)", () => {
  it.each(vectors.cases)("$name", ({ operation, input, base, dry_run, method, path, query, body }) => {
    const op = OPERATIONS.find((o) => o.name === operation);
    if (op === undefined) throw new Error(`no operation ${operation}`);
    const sent = requestFor(op, input, base ?? "https://todospace.test", { dryRun: dry_run === true });
    const url = new URL(sent.url);
    expect({ method: sent.method, path: url.pathname, query: Object.fromEntries(url.searchParams), body: sent.body === undefined ? undefined : JSON.parse(sent.body) }).toEqual({ method, path, query, body });
  });
});

describe("explain", () => {
  it("says why a call got no answer, which is in the error's cause", () => {
    expect(explain(new TypeError("fetch failed", { cause: new Error("Request was cancelled.", { cause: new Error("Proxy response (403) !== 200 when HTTP Tunneling") }) }))).toBe("fetch failed: Proxy response (403) !== 200 when HTTP Tunneling");
    expect(explain(new TypeError("fetch failed", { cause: Object.assign(new AggregateError([]), { code: "ECONNREFUSED" }) }))).toBe("fetch failed: ECONNREFUSED");
    expect(explain(new Error("no", { cause: new Error("no") }))).toBe("no");
    expect(explain(new Error("alone"))).toBe("alone");
  });
});
