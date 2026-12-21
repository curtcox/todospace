// The HTTP surface and the operation runner, driven by sample operations so every path is covered
// before the real operations exist.
import { env, createExecutionContext } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { s, type Operation } from "@todospace/spec";
import type { Env } from "../src/env.ts";
import { createApp } from "../src/http.ts";
import type { Handler } from "../src/ops/types.ts";

const ops: Operation[] = [
  { name: "get_thing", method: "GET", path: "/v1/things/{id}", summary: "A thing", scope: "tasks:read", input: s.obj({ id: s.str(), "n?": s.int({ minimum: 1 }), "tags?": s.arr(s.str()) }), tags: ["t"], readOnly: true },
  { name: "make_thing", method: "POST", path: "/v1/things", summary: "Make a thing", scope: "tasks:report", input: s.obj({ title: s.str({ minLength: 1 }), "count?": s.int() }), tags: ["t"], dryRun: true },
  { name: "rename_thing", method: "PATCH", path: "/v1/things/{id}", summary: "Rename", scope: "tasks:report", input: s.obj({ id: s.str(), title: s.str() }), tags: ["t"] },
  { name: "bump", method: "POST", path: "/v1/counters/{n}", summary: "Bump", scope: "tasks:report", input: s.obj({ n: s.int(), "by?": s.int() }), tags: ["t"], dryRun: true },
  { name: "ping", method: "GET", path: "/v1/ping", summary: "Ping", scope: null, public: true, input: s.obj({}), tags: ["t"], readOnly: true },
];

function setup() {
  let made = 0;
  const handlers: Record<string, Handler> = {
    get_thing: async (_ctx, input) => ({ input }),
    make_thing: async (ctx, input) => {
      if (!ctx.dryRun) made += 1;
      return { id: made, title: input.title, dry_run: ctx.dryRun };
    },
    rename_thing: async (_ctx, input) => input,
    bump: async (_ctx, input) => input,
    ping: async (ctx) => ({ pong: true, who: ctx.principal?.id ?? null }),
  };
  const app = createApp({ operations: ops, handlers });
  const call = async (path: string, init: RequestInit & { as?: string; scopes?: string; envOverride?: Partial<Env> } = {}) => {
    const headers = new Headers(init.headers);
    if (init.as) headers.set("authorization", `LocalDev ${init.as}`);
    if (init.scopes !== undefined) headers.set("x-localdev-scopes", init.scopes);
    if (init.body) headers.set("content-type", "application/json");
    const res = await app.fetch(new Request(`https://todospace.test${path}`, { ...init, headers }), { ...(env as unknown as Env), ...init.envOverride }, createExecutionContext());
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };
  return { call, made: () => made };
}

describe("authentication and scopes", () => {
  it("refuses anonymous callers", async () => {
    const { call } = setup();
    const r = await call("/v1/things/1");
    expect(r.status).toBe(401);
    expect(r.body.error).toMatchObject({ code: "unauthenticated", reason: "no_credential" });
  });

  it("answers anonymous callers on public operations", async () => {
    const { call } = setup();
    expect(await call("/v1/ping")).toEqual({ status: 200, body: { pong: true, who: null } });
    expect((await call("/v1/ping", { as: "ana" })).body.who).toBe("local:ana");
  });

  it("refuses a credential without the scope", async () => {
    const { call } = setup();
    const r = await call("/v1/things/1", { as: "ana", scopes: "work:ask" });
    expect(r.status).toBe(403);
    expect(r.body.error).toMatchObject({ code: "forbidden", reason: "missing_scope", scope: "todospace:tasks:read" });
  });

  it("refuses unknown schemes, DBA until it is configured, and LocalDev outside local mode", async () => {
    const { call } = setup();
    expect((await call("/v1/things/1", { headers: { authorization: "Basic abc" } })).body.error.reason).toBe("unknown_scheme");
    expect((await call("/v1/things/1", { headers: { authorization: "DBA x" } })).body.error.reason).toBe("dba_not_configured");
    const prod = await call("/v1/things/1", { as: "ana", envOverride: { ENVIRONMENT: "production" } });
    expect(prod.status).toBe(401);
    expect(prod.body.error.reason).toBe("localdev_refused");
  });

  it("refuses malformed LocalDev credentials", async () => {
    const { call } = setup();
    expect((await call("/v1/things/1", { as: "no spaces!" })).body.error.reason).toBe("bad_localdev_name");
    expect((await call("/v1/things/1", { as: "ana", scopes: "tasks:read,fly" })).body.error.reason).toBe("bad_localdev_scopes");
    expect((await call("/v1/things/1", { as: "ana", headers: { "x-localdev-kind": "robot" } })).body.error.reason).toBe("bad_localdev_kind");
  });
});

describe("input", () => {
  it("merges path params and coerces the query", async () => {
    const { call } = setup();
    const r = await call("/v1/things/7?n=3&tags=a,b&tags=c", { as: "ana" });
    expect(r).toEqual({ status: 200, body: { input: { id: "7", n: 3, tags: ["a", "b", "c"] } } });
  });

  it("reports every validation problem", async () => {
    const { call } = setup();
    const r = await call("/v1/things", { method: "POST", as: "ana", body: JSON.stringify({ title: "", extra: 1 }) });
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe("validation_failed");
    expect(r.body.error.problems.map((p: { path: string }) => p.path).sort()).toEqual(["extra", "title"]);
  });

  it("refuses bodies that are not JSON objects", async () => {
    const { call } = setup();
    expect((await call("/v1/things", { method: "POST", as: "ana", body: "{" })).body.error.reason).toBe("body_not_json");
    expect((await call("/v1/things", { method: "POST", as: "ana", body: "[1]" })).body.error.reason).toBe("body_not_object");
  });

  it("refuses a body that contradicts the path", async () => {
    const { call } = setup();
    const r = await call("/v1/things/1", { method: "PATCH", as: "ana", body: JSON.stringify({ id: "2", title: "x" }) });
    expect(r.body.error.reason).toBe("param_conflict");
  });

  it("answers unknown API paths with a typed 404", async () => {
    const { call } = setup();
    const r = await call("/v1/nope", { as: "ana" });
    expect(r.status).toBe(404);
    expect(r.body.error.reason).toBe("no_route");
  });
});

describe("dry runs", () => {
  it("runs the handler in dry-run mode and changes nothing", async () => {
    const { call, made } = setup();
    const r = await call("/v1/things?dry_run=1", { method: "POST", as: "ana", body: JSON.stringify({ title: "a" }) });
    expect(r.body).toEqual({ id: 0, title: "a", dry_run: true });
    expect(made()).toBe(0);
  });

  it("validates the body as the real call does: only text from the path and query is coerced", async () => {
    const { call } = setup();
    const body = JSON.stringify({ title: "a", count: "3" });
    const real = await call("/v1/things", { method: "POST", as: "ana", body });
    const dry = await call("/v1/things?dry_run=1", { method: "POST", as: "ana", body });
    expect(real.status).toBe(422);
    expect(dry).toEqual(real);
    expect(await call("/v1/counters/5?dry_run=true", { method: "POST", as: "ana", body: JSON.stringify({ by: 2 }) })).toEqual({ status: 200, body: { n: 5, by: 2 } });
    expect((await call("/v1/counters/5", { method: "POST", as: "ana", body: JSON.stringify({ by: "2" }) })).status).toBe(422);
  });

  it("refuses dry_run where it is not supported", async () => {
    const { call } = setup();
    const r = await call("/v1/things/1?dry_run=1", { method: "PATCH", as: "ana", body: JSON.stringify({ title: "x" }) });
    expect(r.body.error.reason).toBe("dry_run_unsupported");
  });
});

describe("idempotency", () => {
  const post = (body: unknown, key: string, as = "ana") => ({ method: "POST", as, body: JSON.stringify(body), headers: { "idempotency-key": key } });

  it("replays the reply to a retried request, whatever its key order", async () => {
    const { call, made } = setup();
    const first = await call("/v1/things", post({ title: "a", count: 1 }, "k1"));
    const again = await call("/v1/things", post({ count: 1, title: "a" }, "k1"));
    expect(again).toEqual(first);
    expect(made()).toBe(1);
  });

  it("refuses the same key for a different request", async () => {
    const { call } = setup();
    await call("/v1/things", post({ title: "a" }, "k2"));
    const r = await call("/v1/things", post({ title: "b" }, "k2"));
    expect(r.status).toBe(409);
    expect(r.body.error).toMatchObject({ code: "conflict", reason: "idempotency_key_reused", operation: "make_thing" });
  });

  it("keeps keys per principal", async () => {
    const { call, made } = setup();
    await call("/v1/things", post({ title: "a" }, "k3", "ana"));
    await call("/v1/things", post({ title: "a" }, "k3", "ben"));
    expect(made()).toBe(2);
  });

  it("does not store failures, so they can be retried", async () => {
    const { call, made } = setup();
    expect((await call("/v1/things", post({ title: "" }, "k4"))).status).toBe(422);
    expect((await call("/v1/things", post({ title: "ok" }, "k4"))).status).toBe(200);
    expect(made()).toBe(1);
  });

  it("refuses malformed keys", async () => {
    const { call } = setup();
    const r = await call("/v1/things", post({ title: "a" }, "has space"));
    expect(r.body.error.reason).toBe("bad_idempotency_key");
  });
});
