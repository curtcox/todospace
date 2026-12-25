// The HTTP surface and the operation runner, driven by sample operations so every path is covered
// before the real operations exist.
import { SELF, env, createExecutionContext } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { acceptsDryRun, defineOperation as op, requestFor, s, type Operation } from "@todospace/spec";
import { BODY_LIMIT } from "../src/body.ts";
import type { Env } from "../src/env.ts";
import { createApp } from "../src/http.ts";
import { keyedWrite, replay } from "../src/idempotency.ts";
import { REPLAY_TTL_MS } from "../src/replay.ts";
import { eraseHandlers, type HandlersFor } from "../src/ops/types.ts";

const ops = [
  op({ name: "get_thing", method: "GET", path: "/v1/things/{id}", summary: "A thing", scope: "tasks:read", input: s.obj({ id: s.str(), "n?": s.int({ minimum: 1 }), "tags?": s.arr(s.str()) }), reply: s.json(), tags: ["work"], readOnly: true }),
  op({ name: "make_thing", method: "POST", path: "/v1/things", summary: "Make a thing", scope: "tasks:report", input: s.obj({ title: s.str({ minLength: 1 }), "count?": s.int() }), reply: s.json(), tags: ["work"], dryRun: true }),
  op({ name: "rename_thing", method: "PATCH", path: "/v1/things/{id}", summary: "Rename", scope: "tasks:report", input: s.obj({ id: s.str(), title: s.str() }), reply: s.json(), tags: ["work"] }),
  op({ name: "bump", method: "POST", path: "/v1/counters/{n}", summary: "Bump", scope: "tasks:report", input: s.obj({ n: s.int(), "by?": s.int() }), reply: s.json(), tags: ["work"], dryRun: true }),
  op({ name: "ping", method: "GET", path: "/v1/ping", summary: "Ping", scope: null, public: true, input: s.obj({}), reply: s.obj({ pong: s.lit(true), who: s.nullable(s.str()) }), tags: ["work"], readOnly: true }),
] as const;
type SampleOp = (typeof ops)[number];

/** A statement that changes something, for sample writes. */
const writes = (db: D1Database) => db.prepare("INSERT INTO things DEFAULT VALUES");
beforeAll(async () => {
  await (env as unknown as Env).DB.exec("CREATE TABLE things (id INTEGER PRIMARY KEY)");
});

/** Before each write, make_thing waits for this: a test can hold calls until they are all about to write. */
type BeforeWrite = () => Promise<void>;

function setup(beforeWrite: BeforeWrite = async () => {}) {
  let made = 0;
  const handlers: HandlersFor<SampleOp> = {
    get_thing: async (_ctx, input) => ({ input }),
    make_thing: async (ctx, input) => {
      if (!ctx.dryRun) made += 1;
      const reply = { id: made, title: input.title, dry_run: ctx.dryRun };
      await beforeWrite();
      if (!ctx.dryRun) await ctx.write([writes(ctx.env.DB)], reply);
      return reply;
    },
    rename_thing: async (_ctx, input) => input,
    bump: async (_ctx, input) => input,
    ping: async (ctx) => ({ pong: true, who: ctx.principal?.id ?? null }),
  };
  const app = createApp({ operations: ops, handlers: eraseHandlers<SampleOp>(handlers) });
  const call = async (path: string, init: RequestInit & { as?: string; scopes?: string; envOverride?: Partial<Env> } = {}) => {
    const headers = new Headers(init.headers);
    if (init.as) headers.set("authorization", `LocalDev ${init.as}`);
    if (init.scopes !== undefined) headers.set("x-localdev-scopes", init.scopes);
    if (init.body) headers.set("content-type", "application/json");
    const res = await app.fetch(new Request(`https://todospace.test${path}`, { ...init, headers }), { ...(env as unknown as Env), ...init.envOverride }, createExecutionContext());
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };
  const raw = (path: string, method: string) => app.fetch(new Request(`https://todospace.test${path}`, { method }), env as unknown as Env, createExecutionContext());
  return { call, raw, made: () => made };
}

describe("a request body", () => {
  it("is refused past a size, wherever it is read", async () => {
    const { call } = setup();
    const long = JSON.stringify({ title: "x".repeat(BODY_LIMIT.call) });
    for (const [path, init] of [["/v1/things", { as: "ana", body: long }], ["/mcp", { as: "ana", body: long }], ["/hooks/dba", { body: long.slice(0, BODY_LIMIT.event + 1) }]] as const) {
      expect(await call(path, { method: "POST", ...init }), path).toMatchObject({ status: 413, body: { error: { code: "too_large" } } });
    }
    const { body } = await call("/v1/things", { method: "POST", as: "ana", body: JSON.stringify({ title: "é€😀".repeat(50_000) }) });
    expect(body.title).toBe("é€😀".repeat(50_000));
  });
});

describe("handler types (checked by pnpm typecheck)", () => {
  it("follow each operation's schema, and give a principal unless the operation is public", () => {
    const typed: Partial<HandlersFor<SampleOp>> = {
      // @ts-expect-error count is a number
      make_thing: async (_ctx, input) => input.count?.toUpperCase(),
      bump: async (_ctx, input) => input.n + (input.by ?? 1),
      get_thing: async (ctx) => ctx.principal.id,
      // @ts-expect-error ping is public, so the principal may be null
      ping: async (ctx) => ctx.principal.id,
    };
    expect(Object.keys(typed)).toHaveLength(4);
  });
});

describe("replies", () => {
  it("are checked against the operation's reply schema: a reply it does not allow is never sent", async () => {
    const ping = ops.find((o) => o.name === "ping")!;
    // @ts-expect-error pong must be true: the reply's type comes from its schema
    const handlers = eraseHandlers<typeof ping>({ ping: async () => ({ pong: false, who: null }) });
    const app = createApp({ operations: [ping], handlers });
    const res = await app.fetch(new Request("https://todospace.test/v1/ping"), env as unknown as Env, createExecutionContext());
    expect(res.status).toBe(500);
    const body = (await res.json()) as { error: Record<string, unknown> };
    expect(body.error).toMatchObject({ code: "internal", reason: "reply_invalid", problems: [{ path: "pong", message: "must be true" }] });
  });
});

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

  it("refuses unknown schemes, DBA credentials that are none, and LocalDev outside local mode", async () => {
    const { call } = setup();
    expect((await call("/v1/things/1", { headers: { authorization: "Basic abc" } })).body.error.reason).toBe("unknown_scheme");
    expect((await call("/v1/things/1", { headers: { authorization: "DBA x" } })).body.error.reason).toBe("invalid_format");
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
  it("refuses a query parameter a write would not read, such as a misspelt dry_run", async () => {
    const { call, made } = setup();
    for (const query of ["dryrun=1", "dry-run=true", "title=x"]) {
      expect(await call(`/v1/things?${query}`, { method: "POST", as: "ana", body: JSON.stringify({ title: "x" }) }), query).toMatchObject({ status: 400, body: { error: { code: "bad_request", reason: "not_a_query_parameter" } } });
    }
    expect(made()).toBe(0);
  });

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

  it("answers a known path asked with another method with 405 and the methods it answers, from the operation list", async () => {
    const { raw } = setup();
    const put = await raw("/v1/things/1", "PUT");
    expect([put.status, put.headers.get("allow")]).toEqual([405, "GET, HEAD, PATCH"]);
    expect(((await put.json()) as Record<string, any>).error).toMatchObject({ code: "method_not_allowed", allow: ["GET", "HEAD", "PATCH"] });
    const del = await raw("/v1/ping", "DELETE");
    expect([del.status, del.headers.get("allow")]).toEqual([405, "GET, HEAD"]);
  });

  it("answers HEAD where GET is, and 405 where it is not", async () => {
    const { raw } = setup();
    const ping = await raw("/v1/ping", "HEAD");
    expect([ping.status, await ping.text()]).toEqual([200, ""]);
    const things = await raw("/v1/things", "HEAD");
    expect([things.status, things.headers.get("allow")]).toEqual([405, "POST"]);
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

  it("accepts dry_run on reads, only from the query, and only as a boolean", async () => {
    const { call } = setup();
    expect((await call("/v1/things/1?dry_run=1", { as: "ana" })).status).toBe(200);
    const inBody = await call("/v1/things", { method: "POST", as: "ana", body: JSON.stringify({ title: "a", dry_run: true }) });
    expect(inBody.body.error.problems).toEqual([{ path: "dry_run", message: "is not a known field" }]);
    const notBool = await call("/v1/things?dry_run=yes", { method: "POST", as: "ana", body: JSON.stringify({ title: "a" }) });
    expect(notBool.body.error.problems).toEqual([{ path: "dry_run", message: "must be true or false" }]);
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

  it("gives identical requests that race to the write one reply, and makes the write once", async () => {
    let arrived = 0;
    let open = () => {};
    const both = new Promise<void>((resolve) => (open = resolve));
    const { call, made } = setup(async () => {
      if (++arrived === 2) open();
      await both;
    });
    const count = async () => (await (env as unknown as Env).DB.prepare("SELECT COUNT(*) AS n FROM things").first<{ n: number }>())?.n ?? 0;
    const before = await count();
    const [a, b] = await Promise.all([call("/v1/things", post({ title: "a" }, "race")), call("/v1/things", post({ title: "a" }, "race"))]);
    expect(made()).toBe(2); // Both handlers ran: neither found a reply first.
    expect(a.status).toBe(200);
    expect(b).toEqual(a);
    expect((await count()) - before).toBe(1);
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

  it("keeps a reply for a day, then deletes it", async () => {
    const db = (env as unknown as Env).DB;
    const keep = (who: string, key: string, now: number) => keyedWrite(db, who, "make_thing", { key, hash: "h" }, now)([writes(db)], { id: 1 });
    const kept = (who: string, key: string, now: number) => replay(db, who, "make_thing", { key, hash: "h" }, now);
    await keep("ana", "old", 0);
    expect(await kept("ana", "old", REPLAY_TTL_MS - 1)).toEqual({ response: { id: 1 } });
    await keep("ben", "new", REPLAY_TTL_MS);
    // Asked as of the start, so only a deleted row is missing.
    expect(await kept("ana", "old", 0)).toBeNull();
    expect(await kept("ben", "new", REPLAY_TTL_MS)).toEqual({ response: { id: 1 } });
  });

  it("refuses to answer a keyed write whose handler did not keep its reply", async () => {
    const { call } = setup();
    const r = await call("/v1/things/1", { method: "PATCH", as: "ana", body: JSON.stringify({ title: "x" }), headers: { "idempotency-key": "k5" } });
    expect(r.status).toBe(500);
  });

  it("refuses malformed keys", async () => {
    const { call } = setup();
    const r = await call("/v1/things", post({ title: "a" }, "has space"));
    expect(r.body.error.reason).toBe("bad_idempotency_key");
    // Even on a dry run, which would not use it (found by Schemathesis).
    const dry = await call("/v1/things?dry_run=1", post({ title: "a" }, "has space"));
    expect(dry.status).toBe(400);
    expect(dry.body.error.reason).toBe("bad_idempotency_key");
  });
});

describe("the client and the REST surface agree (spec/src/wire.ts)", () => {
  // Every handler echoes its input, so these operations are untyped and any reply is allowed.
  const echoOps: Operation[] = ops.map((o) => ({ ...o, reply: s.json() }));
  const echoHandlers: HandlersFor<Operation> = Object.fromEntries(ops.map((o) => [o.name, async (ctx: { dryRun: boolean }, input: unknown) => ({ input, dry_run: ctx.dryRun })]));
  const echo = createApp({ operations: echoOps, handlers: eraseHandlers(echoHandlers) });
  const cases: [string, Record<string, unknown>][] = [
    ["get_thing", { id: "a b/c?", n: 3, tags: ["x", "y"] }],
    ["get_thing", { id: "1" }],
    ["make_thing", { title: "t", count: 2 }],
    ["rename_thing", { id: "7", title: "x" }],
    ["bump", { n: 5, by: 2 }],
    ["ping", {}],
  ];
  for (const [name, input] of cases) {
    for (const dryRun of [false, true]) {
      const operation = ops.find((o) => o.name === name)!;
      if (dryRun && !acceptsDryRun(operation)) continue;
      it(`${name} ${JSON.stringify(input)}${dryRun ? " (dry run)" : ""}: the handler gets what the client sent`, async () => {
        const req = requestFor(operation, input, "https://todospace.test", { dryRun });
        const headers = { authorization: "LocalDev ana", ...(req.body ? { "content-type": "application/json" } : {}) };
        const res = await echo.fetch(new Request(req.url, { method: req.method, headers, ...(req.body ? { body: req.body } : {}) }), env as unknown as Env, createExecutionContext());
        expect(await res.json()).toEqual({ input, dry_run: dryRun });
      });
    }
  }
});

describe("a field named as every object's prototype is", () => {
  it("is refused as unknown, in a body and in a query", async () => {
    const headers = { authorization: "LocalDev ana", "content-type": "application/json" };
    const answers = await Promise.all([
      SELF.fetch("https://todospace.test/v1/organizations", { method: "POST", headers, body: '{"name":"Ops","__proto__":{"x":1}}' }),
      SELF.fetch("https://todospace.test/v1/organizations", { method: "POST", headers, body: '{"__proto__":{"name":"Ops"}}' }),
      SELF.fetch("https://todospace.test/v1/organizations?__proto__=1", { headers }),
    ]);
    for (const res of answers) {
      expect(res.status).toBe(422);
      expect(((await res.json()) as { error: { problems: unknown[] } }).error.problems).toContainEqual({ path: "__proto__", message: "is not a known field" });
    }
  });
});

describe("paths that are not pages", () => {
  it("are not found, as JSON, rather than the website", async () => {
    for (const path of ["/v1/nope", "/.well-known/oauth-authorization-server", "/auth/nope", "/hooks/nope", "/dev/nope"]) {
      const res = await SELF.fetch(`https://todospace.test${path}`);
      expect([path, res.status, res.headers.get("content-type")]).toEqual([path, 404, "application/json"]);
    }
  });
});
