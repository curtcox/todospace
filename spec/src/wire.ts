// How an operation call travels over HTTP, defined once (AGENTS.md: one operation list). The client
// builds requests with it, the Worker reads them with it and OpenAPI describes it, so the three
// cannot drift: path templates, what goes in the query or the body, how text becomes typed values,
// and the parameters every operation reserves beside its own input.
import { coerceString, keysOf, oneOf, s, type JsonSchema } from "./schema.ts";

export const HTTP_METHODS = ["GET", "POST", "PATCH", "PUT", "DELETE"] as const;
export type HttpMethod = (typeof HTTP_METHODS)[number];

/** What the wire rules need to know about an operation. */
export interface WireShape {
  method: HttpMethod;
  path: string;
  readOnly?: boolean;
  dryRun?: boolean;
}

// ---- Path templates: /v1/orgs/{org}/tasks/{task}

const PARAM = /\{(\w+)\}/g;

/** The names of a path template's parameters, in order. */
export const pathParams = (path: string): string[] => [...path.matchAll(PARAM)].map((m) => m[1] ?? "");

/** A path template with its parameters filled from values (URL-encoded); returns the values left over. */
export function fillPath(path: string, values: Record<string, unknown>): { path: string; rest: Record<string, unknown> } {
  const rest = { ...values };
  const filled = path.replace(PARAM, (_m, k: string) => {
    const v = rest[k];
    delete rest[k];
    return encodeURIComponent(String(v));
  });
  return { path: filled, rest };
}

/** A path template in router form: /v1/things/:id. */
export const routerPath = (path: string): string => path.replace(PARAM, ":$1");

/** A path template with its parameter names erased, so two routes that would collide compare equal. */
export const routeShape = (path: string): string => path.replace(PARAM, "{}");

/**
 * Each path the operations use, with the methods it answers: its operations' methods, and HEAD
 * wherever GET is (HTTP answers HEAD as GET without the body). A 405's Allow header lists these.
 */
export function routesOf(ops: readonly Pick<WireShape, "method" | "path">[]): { path: string; allow: string[] }[] {
  const routes = new Map<string, { path: string; allow: Set<string> }>();
  for (const o of ops) {
    const route = routes.get(routeShape(o.path)) ?? { path: o.path, allow: new Set<string>() };
    route.allow.add(o.method);
    if (o.method === "GET") route.allow.add("HEAD");
    routes.set(routeShape(o.path), route);
  }
  return [...routes.values()].map((r) => ({ path: r.path, allow: [...r.allow].sort() }));
}

/** Compile a path template into a matcher returning its params, or null. */
export function pathMatcher(path: string): (p: string) => Record<string, string> | null {
  const names = pathParams(path);
  const re = new RegExp(`^${path.replace(PARAM, "([^/]+)")}$`);
  return (p) => {
    const m = re.exec(p);
    if (!m) return null;
    return Object.fromEntries(names.map((n, i) => [n, decodeURIComponent(m[i + 1] ?? "")]));
  };
}

// ---- Query or body

/** GET and DELETE take their input from the query string; the rest from a JSON body. */
export const isBodyless = (o: Pick<WireShape, "method">): boolean => o.method === "GET" || o.method === "DELETE";

/** Write values into a query string. Lists are comma-separated (so their items cannot contain commas). */
export function toQuery(values: Record<string, unknown>, into: URLSearchParams): void {
  for (const [k, v] of Object.entries(values)) if (v !== undefined && v !== null) into.set(k, Array.isArray(v) ? v.join(",") : String(v));
}

/** One query parameter as a typed value: lists from every occurrence, scalars from the last. */
export function fromQuery(schema: JsonSchema | undefined, params: URLSearchParams, key: string): unknown {
  const vs = params.getAll(key);
  const text = schema?.type === "array" ? vs.join(",") : (vs.at(-1) ?? "");
  return fromText(schema, text);
}

/** A value that arrived as text (path or query) in its declared type. JSON bodies are never coerced. */
export const fromText = (schema: JsonSchema | undefined, text: string): unknown => (schema ? coerceString(schema, text) : text);

// ---- Parameters every operation reserves beside its own input

/** Query parameters with the same meaning on every operation; operations may not declare them. */
export const RESERVED_PARAMS = {
  dry_run: s.bool({ description: "Report what the call would do without doing it" }),
} as const satisfies Record<string, JsonSchema>;
export type ReservedParam = keyof typeof RESERVED_PARAMS;
export const RESERVED_PARAM_NAMES = keysOf(RESERVED_PARAMS);
export const isReservedParam = oneOf(RESERVED_PARAM_NAMES);
/** The reserved parameters as one object schema, every one optional, as the runner validates them. */
export const RESERVED_SCHEMA = s.obj(Object.fromEntries(RESERVED_PARAM_NAMES.map((k) => [`${k}?`, RESERVED_PARAMS[k]])));

/** Reads change nothing, so they accept dry_run too; writes only when they declare it. */
export const acceptsDryRun = (o: Pick<WireShape, "readOnly" | "dryRun">): boolean => o.readOnly === true || o.dryRun === true;

/** Writes accept an Idempotency-Key; reads need none. */
export const acceptsIdempotencyKey = (o: Pick<WireShape, "readOnly">): boolean => o.readOnly !== true;

/** Every request and answer body is JSON. */
export const JSON_MEDIA_TYPE = "application/json";
export const TEXT_MEDIA_TYPE = "text/plain";
/** The one cipher used here, as Web Crypto names it: it also finds out what was changed. */
export const CIPHER = "AES-GCM";
/** What a file is said to be when nobody says. */
export const FILE_MEDIA_TYPE = "application/octet-stream";
/** An answer sent as it happens: Server-Sent Events. */
export const EVENT_STREAM_MEDIA_TYPE = "text/event-stream";
export const CONTENT_TYPE_HEADER = "content-type";

export const IDEMPOTENCY_HEADER = "Idempotency-Key";
/** Cloudflare's id for a request, which finds it in the Worker's logs. */
export const REQUEST_ID_HEADER = "cf-ray";
/** What a header may carry whole: printable ASCII, with no space. */
export const PRINTABLE = "^[\\x21-\\x7e]+$";

/** What stands for the header where there are no headers: an MCP tool's argument, the CLI's flag. */
export const IDEMPOTENCY_ARGUMENT = "idempotency_key";
export const IDEMPOTENCY_KEY_SCHEMA = s.str({ minLength: 1, maxLength: 200, pattern: PRINTABLE, description: "Retry with the same key and the same request to get the first reply again" });

/**
 * The header a browser session's calls carry: another site's page can make a browser send our
 * cookie, but not this header.
 */
export const SESSION_HEADER = { name: "x-todospace-session", value: "1" } as const;

export const isHttps = (url: string): boolean => new URL(url).protocol === "https:";

const LOOPBACK = ["localhost", "127.0.0.1", "[::1]"];
/** Whether an address is on this computer, as local mode's is. */
export const isLoopback = (url: string): boolean => LOOPBACK.includes(new URL(url).hostname);
/** Whether an address may be sent a credential: over HTTPS, or over HTTP on this computer. */
export const isPrivate = (url: string): boolean => isHttps(url) || (isLoopback(url) && new URL(url).protocol === "http:");
