// The HTTP surface built from an operation list: each operation as a REST route and an MCP tool,
// plus the OpenAPI document, llms.txt and health (generated in @todospace/spec). The app is a function of its
// operations and handlers, so tests can drive it with their own.
import { Hono } from "hono";
import { DISCOVERY_PATHS, ERRORS, IDEMPOTENCY_HEADER, appManifest, authChallenge, RESERVED_PARAMS, RESERVED_PARAM_NAMES, SPEC_VERSION, fieldOf, fromQuery, fromText, isBodyless, isReservedParam, llmsTxt, openApi, routerPath, routesOf, type Operation } from "@todospace/spec";
import { authenticate } from "./auth/index.ts";
import { registerAuthRoutes } from "./auth/routes.ts";
import { BODY_LIMIT, readText } from "./body.ts";
import { registerDevRoutes } from "./dev.ts";
import { namespaceOf, problemReportsOf, type AppEnv, type Env } from "./env.ts";
import { ApiError, NOT_JSON, errorResponse, methodNotAllowed, noRoute, toApiError } from "./errors.ts";
import { noteFault, requestIdOf } from "./faults.ts";
import { PAGE_METHODS, plainHttp, rememberHttps } from "./https.ts";
import { createMcp } from "./mcp/server.ts";
import type { ErasedHandlers } from "./ops/types.ts";
import { apiJson } from "./respond.ts";
import { runOperation } from "./run.ts";

export interface AppOptions {
  operations: readonly Operation[];
  /** One for each operation. */
  handlers: ErasedHandlers;
}

export type { AppEnv } from "./env.ts";

/**
 * An operation call as a REST request carries it (spec/src/wire.ts): the input from the path, then
 * the query (GET, DELETE) or the JSON body; the reserved parameters from the query. Text (path and
 * query) is converted to its declared types; the body is JSON and keeps its own.
 */
async function readRequest(op: Operation, req: Request, params: Record<string, string>): Promise<{ raw: Record<string, unknown>; reserved: Record<string, unknown> }> {
  // Without a prototype, so that a parameter named __proto__ is one more unknown field, and refused.
  const raw: Record<string, unknown> = Object.create(null);
  const reserved: Record<string, unknown> = {};
  const url = new URL(req.url);
  const bodyless = isBodyless(op);
  for (const k of new Set(url.searchParams.keys())) {
    if (isReservedParam(k)) reserved[k] = fromQuery(RESERVED_PARAMS[k], url.searchParams, k);
    else if (bodyless) raw[k] = fromQuery(fieldOf(op.input, k), url.searchParams, k);
    // Left unsaid, a misspelt dry_run would do what it was to try.
    else throw new ApiError("bad_request", `${op.name} takes only ${RESERVED_PARAM_NAMES.join(", ")} in the query, not ${k}: its input goes in the body`, { reason: "not_a_query_parameter" });
  }
  if (!bodyless) {
    const text = await readText(req, BODY_LIMIT.call);
    if (text) {
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        throw new ApiError("bad_request", NOT_JSON, { reason: "body_not_json" });
      }
      if (!body || typeof body !== "object" || Array.isArray(body)) throw new ApiError("bad_request", "the request body must be a JSON object", { reason: "body_not_object" });
      Object.assign(raw, body);
    }
  }
  for (const [k, text] of Object.entries(params)) {
    const v = fromText(fieldOf(op.input, k), text);
    if (Object.hasOwn(raw, k) && raw[k] !== v) throw new ApiError("bad_request", `${k} is in the path; leave it out of the body`, { reason: "param_conflict" });
    raw[k] = v;
  }
  return { raw, reserved };
}

/** A fetched response, whose headers can't be set, as one of ours. */
const copied = (res: Response): Response => new Response(res.body, res);

/** The part of the site a request was for, where that is no operation: never the whole path, which may name something. */
const areaOf = (path: string): string => /^\/(auth|hooks|mcp|v1|dev|\.well-known)(?=\/|$)/.exec(path)?.[1] ?? "page";

/** Let a page send a person's problem report to the SubEtha that carries them, where the operator takes any: no page may otherwise call another site (ui/public/_headers). */
function mayReport(env: Env, res: Response): Response {
  const reports = problemReportsOf(env);
  const policy = res.headers.get(CONTENT_POLICY);
  if (reports !== null && policy !== null) res.headers.set(CONTENT_POLICY, policy.replace("connect-src 'self'", `connect-src 'self' ${new URL(reports.relay).origin}`));
  return res;
}
const CONTENT_POLICY = "content-security-policy";

export function createApp({ operations, handlers }: AppOptions) {
  const app = new Hono<AppEnv>();

  // Every refusal below is thrown, and answered here.
  app.onError((e, c) => {
    const error = toApiError(e);
    noteFault(c.env, (work) => { c.executionCtx.waitUntil(work); }, error, { doing: c.get("operation") ?? areaOf(c.req.path), request: requestIdOf(c.req.raw) });
    const res = errorResponse(error);
    if (res.status === ERRORS.unauthenticated.status) res.headers.set("www-authenticate", authChallenge(c.env.PUBLIC_URL));
    return res;
  });
  app.use("*", async (c, next) => {
    await next();
    c.res.headers.set("x-content-type-options", "nosniff");
    c.res.headers.set("referrer-policy", "no-referrer");
    rememberHttps(c.env, c.req.raw, c.res.headers);
  });
  app.use("*", async (c, next) => plainHttp(c.env, c.req.raw) ?? (await next()));

  app.get(DISCOVERY_PATHS.health, (c) => c.json({ ok: true, spec: SPEC_VERSION, environment: c.env.ENVIRONMENT }));
  app.get(DISCOVERY_PATHS.openapi, (c) => c.json(openApi(operations, { serverUrl: c.env.PUBLIC_URL, version: SPEC_VERSION, namespace: namespaceOf(c.env) })));
  app.get(DISCOVERY_PATHS.llms, (c) => c.text(llmsTxt(operations, c.env.PUBLIC_URL, namespaceOf(c.env))));
  // Public, and read by other sites' pages.
  app.get(DISCOVERY_PATHS.app, (c) => c.json(appManifest(c.env.PUBLIC_URL), 200, { "access-control-allow-origin": "*" }));
  registerAuthRoutes(app);
  registerDevRoutes(app);

  for (const op of operations) {
    const handler = handlers[op.name];
    if (!handler) throw new Error(`no handler for operation ${op.name}`);
    app.on(op.method, routerPath(op.path), async (c) => {
      c.set("operation", op.name);
      const principal = await authenticate(c.env, c.req.raw);
      const { raw, reserved } = await readRequest(op, c.req.raw, c.req.param());
      const result = await runOperation(op, handler, raw, {
        reserved,
        env: c.env,
        principal,
        via: "rest",
        req: c.req.raw,
        idempotencyKey: c.req.header(IDEMPOTENCY_HEADER) ?? null,
      });
      return result instanceof Response ? result : apiJson(result);
    });
  }

  const mcp = createMcp(operations, handlers);
  app.all(DISCOVERY_PATHS.mcp, (c) => mcp(c.env, c.req.raw, (work) => c.executionCtx.waitUntil(work)));

  // After every operation, so a path's own methods match first.
  for (const route of routesOf(operations)) {
    app.all(routerPath(route.path), (c) => methodNotAllowed(c.req.method, route.path, route.allow));
  }
  // Where nothing is a page: a client looking for a document must not be given the website.
  for (const under of ["/v1/*", "/.well-known/*", "/auth/*", "/hooks/*", "/dev/*"]) app.all(under, () => errorResponse(noRoute(`no such endpoint; see ${DISCOVERY_PATHS.openapi}`)));
  app.get("*", async (c) => (c.env.ASSETS ? mayReport(c.env, copied(await c.env.ASSETS.fetch(c.req.raw))) : c.text("The todospace API is running. Build the website with `pnpm --filter @todospace/ui build`.")));
  app.all("*", (c) => methodNotAllowed(c.req.method, c.req.path, PAGE_METHODS));
  return app;
}
