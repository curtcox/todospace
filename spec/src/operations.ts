// Every operation todospace offers, defined once (PLAN §9). The Worker serves each as a REST route
// and (unless restOnly) as an MCP tool; the website registers the WebMCP-marked ones; the CLI and
// the OpenAPI document are generated from this list. The Worker's handler table is typed by
// OperationName, so an operation without a handler does not compile.
import { s, type JsonSchema } from "./schema.ts";
import type { Scope } from "./actions.ts";

export const HTTP_METHODS = ["GET", "POST", "PATCH", "PUT", "DELETE"] as const;
export type HttpMethod = (typeof HTTP_METHODS)[number];

export interface Operation<N extends string = string> {
  name: N;
  method: HttpMethod;
  /** Path with {param} placeholders; params are part of the input. */
  path: string;
  summary: string;
  /** Required scope; null means any authenticated principal. */
  scope: Scope | null;
  /** Answers anonymous callers too (scope must be null). */
  public?: boolean;
  input: JsonSchema;
  tags: readonly string[];
  readOnly?: boolean;
  /** Can lose data. */
  destructive?: boolean;
  /** Accepts dry_run and then reports what it would do without doing it. */
  dryRun?: boolean;
  /** Not JSON in or out: REST only. */
  restOnly?: boolean;
  /** Also registered as a WebMCP tool in the browser. */
  webmcp?: boolean;
}

const op = <N extends string>(o: Operation<N>): Operation<N> => o;

export const OPERATIONS = [
  // ---- Meta
  op({
    name: "whoami",
    method: "GET",
    path: "/v1/me",
    summary: "Who the caller is: principal id, kind, display name and the scopes this credential holds",
    scope: null,
    input: s.obj({}),
    tags: ["account"],
    readOnly: true,
    webmcp: true,
  }),
] as const;

export type OperationName = (typeof OPERATIONS)[number]["name"];

export const OPERATION_BY_NAME: ReadonlyMap<string, Operation> = new Map(OPERATIONS.map((o) => [o.name, o]));

/** Compile an operation path into a matcher returning its params, or null. */
export function pathMatcher(path: string): (p: string) => Record<string, string> | null {
  const names: string[] = [];
  const re = new RegExp(`^${path.replace(/\{(\w+)\}/g, (_m, n: string) => { names.push(n); return "([^/]+)"; })}$`);
  return (p) => {
    const m = re.exec(p);
    if (!m) return null;
    return Object.fromEntries(names.map((n, i) => [n, decodeURIComponent(m[i + 1]!)]));
  };
}

/** The names of an operation's path parameters, in order. */
export const pathParams = (o: Pick<Operation, "path">): string[] => [...o.path.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!);

/** GET and DELETE take their input from the query string; the rest from a JSON body. */
export const isBodyless = (o: Pick<Operation, "method">): boolean => o.method === "GET" || o.method === "DELETE";

/** Checks an operation list for mistakes a reviewer would miss: duplicates and inconsistent flags. */
export function checkOperations(ops: readonly Operation[]): string[] {
  const problems: string[] = [];
  const names = new Set<string>();
  const routes = new Set<string>();
  for (const o of ops) {
    if (!/^[a-z][a-z0-9_]*$/.test(o.name)) problems.push(`${o.name}: names are snake_case`);
    if (names.has(o.name)) problems.push(`${o.name}: duplicate name`);
    names.add(o.name);
    const route = `${o.method} ${o.path.replace(/\{\w+\}/g, "{}")}`;
    if (routes.has(route)) problems.push(`${o.name}: duplicate route ${route}`);
    routes.add(route);
    if (!o.path.startsWith("/v1/")) problems.push(`${o.name}: paths start with /v1/`);
    if (o.input.type !== "object") problems.push(`${o.name}: input is an object schema`);
    for (const p of pathParams(o)) if (!o.input.properties?.[p]) problems.push(`${o.name}: path param ${p} is not in the input schema`);
    if (o.public && o.scope !== null) problems.push(`${o.name}: a public operation has no scope`);
    if (o.readOnly && o.destructive) problems.push(`${o.name}: cannot be both readOnly and destructive`);
    if (o.readOnly && o.method !== "GET") problems.push(`${o.name}: readOnly operations use GET`);
    if (!o.readOnly && o.method === "GET") problems.push(`${o.name}: GET operations are readOnly`);
    if (o.webmcp && o.restOnly) problems.push(`${o.name}: a restOnly operation cannot be a WebMCP tool`);
  }
  return problems;
}
