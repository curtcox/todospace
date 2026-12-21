// The HTTP surface built from an operation list: each operation as a REST route, plus the OpenAPI
// document, llms.txt and health (generated in @todospace/spec). The app is a function of its operations and handlers, so tests can
// drive it with their own.
import { Hono } from "hono";
import { DISCOVERY_PATHS, IDEMPOTENCY_HEADER, RESERVED_PARAMS, SPEC_VERSION, fromQuery, fromText, isBodyless, isReservedParam, llmsTxt, openApi, routerPath, routesOf, type Operation } from "@todospace/spec";
import { authenticate } from "./auth/index.ts";
import { registerDevRoutes } from "./dev.ts";
import type { AppEnv, Env } from "./env.ts";
import { ApiError, errorResponse, methodNotAllowed, noRoute } from "./errors.ts";
import { d1IdempotencyStore, type IdempotencyStore } from "./idempotency.ts";
import { eraseHandlers, type HandlersFor } from "./ops/types.ts";
import { apiJson } from "./respond.ts";
import { runOperation } from "./run.ts";

export interface AppOptions<O extends Operation> {
  operations: readonly O[];
  handlers: HandlersFor<O>;
  /** Defaults to the D1 directory. */
  idempotency?: (env: Env) => IdempotencyStore;
}

export type { AppEnv } from "./env.ts";

/**
 * An operation call as a REST request carries it (spec/src/wire.ts): the input from the path, then
 * the query (GET, DELETE) or the JSON body; the reserved parameters from the query. Text (path and
 * query) is converted to its declared types; the body is JSON and keeps its own.
 */
async function readRequest(op: Operation, req: Request, params: Record<string, string>): Promise<{ raw: Record<string, unknown>; reserved: Record<string, unknown> }> {
  const raw: Record<string, unknown> = {};
  const reserved: Record<string, unknown> = {};
  const url = new URL(req.url);
  const bodyless = isBodyless(op);
  for (const k of new Set(url.searchParams.keys())) {
    if (isReservedParam(k)) reserved[k] = fromQuery(RESERVED_PARAMS[k], url.searchParams, k);
    else if (bodyless) raw[k] = fromQuery(op.input.properties?.[k], url.searchParams, k);
  }
  if (!bodyless) {
    const text = await req.text();
    if (text) {
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        throw new ApiError("bad_request", "the request body must be JSON", { reason: "body_not_json" });
      }
      if (!body || typeof body !== "object" || Array.isArray(body)) throw new ApiError("bad_request", "the request body must be a JSON object", { reason: "body_not_object" });
      Object.assign(raw, body);
    }
  }
  for (const [k, text] of Object.entries(params)) {
    const v = fromText(op.input.properties?.[k], text);
    if (k in raw && raw[k] !== v) throw new ApiError("bad_request", `${k} is in the path; leave it out of the body`, { reason: "param_conflict" });
    raw[k] = v;
  }
  return { raw, reserved };
}

export function createApp<O extends Operation>(opts: AppOptions<O>) {
  const app = new Hono<AppEnv>();
  const idempotency = opts.idempotency ?? ((env: Env) => d1IdempotencyStore(env.DB));

  app.onError((e) => errorResponse(e));
  app.use("*", async (c, next) => {
    await next();
    c.res.headers.set("x-content-type-options", "nosniff");
    c.res.headers.set("referrer-policy", "no-referrer");
  });

  app.get(DISCOVERY_PATHS.health, (c) => c.json({ ok: true, spec: SPEC_VERSION, environment: c.env.ENVIRONMENT }));
  app.get(DISCOVERY_PATHS.openapi, (c) => c.json(openApi(opts.operations, { serverUrl: c.env.PUBLIC_URL, version: SPEC_VERSION })));
  app.get(DISCOVERY_PATHS.llms, (c) => c.text(llmsTxt(opts.operations, c.env.PUBLIC_URL)));
  registerDevRoutes(app);

  const handlers = eraseHandlers(opts.handlers);
  for (const op of opts.operations) {
    const handler = handlers[op.name];
    if (!handler) throw new Error(`no handler for operation ${op.name}`);
    app.on(op.method, routerPath(op.path), async (c) => {
      try {
        const principal = await authenticate(c.env, c.req.raw);
        const { raw, reserved } = await readRequest(op, c.req.raw, c.req.param());
        const result = await runOperation(op, handler, raw, {
          reserved,
          env: c.env,
          principal,
          via: "rest",
          req: c.req.raw,
          idempotencyKey: c.req.header(IDEMPOTENCY_HEADER) ?? null,
          idempotency: idempotency(c.env),
        });
        if (result instanceof Response) return result;
        return apiJson(result);
      } catch (e) {
        return errorResponse(e);
      }
    });
  }

  // After every operation, so a path's own methods match first.
  for (const route of routesOf(opts.operations)) {
    app.all(routerPath(route.path), (c) => methodNotAllowed(c.req.method, route.path, route.allow));
  }
  app.all("/v1/*", () => errorResponse(noRoute(`no such endpoint; see ${DISCOVERY_PATHS.openapi}`)));
  app.get("*", (c) => (c.env.ASSETS ? c.env.ASSETS.fetch(c.req.raw) : c.text("The todospace API is running. Build the website with `pnpm --filter @todospace/ui build`.")));
  return app;
}
