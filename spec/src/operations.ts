// Every operation todospace offers, defined once (PLAN §9). The Worker serves each as a REST route
// and (unless restOnly) as an MCP tool; the website registers the WebMCP-marked ones; the CLI and
// the OpenAPI document are generated from this list. The Worker's handler table is typed by
// OperationName, so an operation without a handler does not compile.
import { s, type Infer, type Schema } from "./schema.ts";
import type { Scope } from "./actions.ts";
import { RESERVED_PARAM_NAMES, pathParams, routeShape, type HttpMethod } from "./wire.ts";

/** One operation. I is its input's type, read from its schema; P whether it is public. */
export interface Operation<N extends string = string, I = unknown, P extends boolean = boolean> {
  name: N;
  method: HttpMethod;
  /** Path with {param} placeholders; params are part of the input. */
  path: string;
  summary: string;
  /** Required scope; null means any authenticated principal. */
  scope: Scope | null;
  /** Answers anonymous callers too (scope must be null). */
  public?: P;
  input: Schema<I>;
  tags: readonly string[];
  readOnly?: boolean;
  /** Can lose data. */
  destructive?: boolean;
  /** A write that accepts dry_run and then reports what it would do without doing it (reads always accept it: wire.ts). */
  dryRun?: boolean;
  /** Not JSON in or out: REST only. */
  restOnly?: boolean;
  /** Also registered as a WebMCP tool in the browser. */
  webmcp?: boolean;
}

/** Declare an operation, keeping its name, input type and whether it is public. */
export const defineOperation = <N extends string, I, P extends boolean = false>(o: Operation<N, I, P>): Operation<N, I, P> => o;
const op = defineOperation;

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

export type KnownOperation = (typeof OPERATIONS)[number];
export type OperationName = KnownOperation["name"];
/** The validated input of a named operation. */
export type InputOf<N extends OperationName> = Infer<Extract<KnownOperation, { name: N }>["input"]>;

export const OPERATION_BY_NAME: ReadonlyMap<string, Operation> = new Map(OPERATIONS.map((o) => [o.name, o]));

/** Checks an operation list for mistakes a reviewer would miss: duplicates and inconsistent flags. */
export function checkOperations(ops: readonly Operation[]): string[] {
  const problems: string[] = [];
  const names = new Set<string>();
  const routes = new Set<string>();
  for (const o of ops) {
    if (!/^[a-z][a-z0-9_]*$/.test(o.name)) problems.push(`${o.name}: names are snake_case`);
    if (names.has(o.name)) problems.push(`${o.name}: duplicate name`);
    names.add(o.name);
    const route = `${o.method} ${routeShape(o.path)}`;
    if (routes.has(route)) problems.push(`${o.name}: duplicate route ${route}`);
    routes.add(route);
    if (!o.path.startsWith("/v1/")) problems.push(`${o.name}: paths start with /v1/`);
    if (o.input.type !== "object") problems.push(`${o.name}: input is an object schema`);
    for (const p of pathParams(o.path)) if (!o.input.properties?.[p]) problems.push(`${o.name}: path param ${p} is not in the input schema`);
    if (o.public && o.scope !== null) problems.push(`${o.name}: a public operation has no scope`);
    if (o.readOnly && o.destructive) problems.push(`${o.name}: cannot be both readOnly and destructive`);
    if (o.readOnly && o.method !== "GET") problems.push(`${o.name}: readOnly operations use GET`);
    if (!o.readOnly && o.method === "GET") problems.push(`${o.name}: GET operations are readOnly`);
    for (const r of RESERVED_PARAM_NAMES) if (o.input.properties?.[r]) problems.push(`${o.name}: ${r} is reserved for every operation; leave it out of the input`);
    if (o.webmcp && o.restOnly) problems.push(`${o.name}: a restOnly operation cannot be a WebMCP tool`);
  }
  return problems;
}
