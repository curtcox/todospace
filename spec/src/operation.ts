// What an operation is (PLAN §9): the fields each entry of the operation list has, the checks on a
// list of them, and following one's reply to the calls it makes possible. The list itself is
// operations.ts.
import { isStepUp, type Scope } from "./actions.ts";
import { ORGANIZATION_FIELD } from "./fields.ts";
import type { Sku } from "./prices.ts";
import { isRecord, defined, type JsonSchema, type Schema } from "./schema.ts";
import { IDEMPOTENCY_ARGUMENT, RESERVED_PARAM_NAMES, pathParams, routeShape, type HttpMethod } from "./wire.ts";

/**
 * Calls a reply makes possible, for clients that follow them (OpenAPI links): for each operation
 * it leads to, that operation's input fields and where in the reply each comes from, as a JSON
 * pointer. Path parameters both operations share (the organization) are passed on without listing.
 */
export type ReplyLinks = Readonly<Record<string, Readonly<Record<string, string>>>>;

/**
 * What undoes an operation whose caller hung up before its answer: the calls to make, as reply
 * links, and where the reply says there is nothing to undo.
 */
export interface Undo {
  calls: ReplyLinks;
  unless?: string;
}

/** What a call is charged for by its reply. */
export interface ChargeFor {
  sku: Sku;
  /** Where the reply has it, one for each if it is a list, as a JSON pointer; there may be none. */
  for: string;
  /** Where the reply says that it was there before, so is not charged for: for a list, in its first item, for each to say so of itself. */
  unless?: string;
}

/** What a call costs the organization's payer. */
export interface Charge {
  /** For the call, whatever it answers. */
  sku: Sku;
  /** And for what it made. */
  also?: ChargeFor;
  /** Finished work is never refused for want of money: it is charged for if there is any. */
  evenUnpaid?: boolean;
}

/** What operations are listed under in the OpenAPI document. */
type Area = "account" | "admin" | "billing" | "directory" | "manage" | "work";

/** One operation. I is its input's type and R its reply's, read from their schemas; P whether it is public. */
export interface Operation<N extends string = string, I = unknown, P extends boolean = boolean, R = unknown> {
  name: N;
  method: HttpMethod;
  /** Path with {param} placeholders; params are part of the input. */
  path: string;
  summary: string;
  /** Required scope; null means any authenticated principal. */
  scope: Scope | null;
  /** For an operation on what the caller reported: the scope that, beside its own, lets it reach what others did. */
  forOthers?: Scope;
  /** In a public organization, anyone signed in may call it whose credential holds the scope there, and pays for it themselves (PLAN §2.5): to add to it, or on what they themselves reported. */
  outsiders?: "report" | "own";
  /** Answers anonymous callers too (scope must be null). */
  public?: P;
  input: Schema<I>;
  /** What it answers. The runner checks every reply against it. */
  reply: Schema<R>;
  links?: ReplyLinks;
  /** For a call that may be held (wait_s): what puts it right if the caller has gone when it ends. */
  undo?: Undo;
  /** Every operation on an organization says what it costs, or why it is free. */
  charge?: Charge;
  free?: string;
  /** What it is listed under. */
  tags: readonly Area[];
  readOnly?: boolean;
  /** Still answered for an organization that was deleted and is not yet erased; any other operation on it is refused. */
  whenDeleted?: boolean;
  /** Can lose data. */
  destructive?: boolean;
  /** A write that accepts dry_run and then reports what it would do without doing it (reads always accept it: wire.ts). */
  dryRun?: boolean;
  /** A write that does the same done twice as once, so a client may send it again without an Idempotency-Key. */
  repeatable?: boolean;
  /** Not JSON in or out: REST only. */
  restOnly?: boolean;
  /** Also registered as a WebMCP tool in the browser. */
  webmcp?: boolean;
  /**
   * Served by the organization's Durable Object, in one transaction (PLAN §6.1). Otherwise the
   * Worker serves it. Either way, an operation whose input names an organization is open only to
   * its members, with the scopes their roles give, unless it says outsiders (the runner checks).
   */
  runsIn?: "organization";
}

/** Declare an operation, keeping its literal type: its name, input and reply types, whether it is public and where it runs. */
export const defineOperation = <N extends string, I, R, P extends boolean = false, const W extends Operation["runsIn"] = undefined>(o: Operation<N, I, P, R> & { runsIn?: W }): Operation<N, I, P, R> & { runsIn?: W } => o;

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
    for (const p of pathParams(o.path)) if (o.input.oneOf?.some((v) => v.properties?.[p]?.const !== undefined)) problems.push(`${o.name}: ${p} says which other fields there are, so it goes with them in the body, not in the path`);
    if (o.public && o.scope !== null) problems.push(`${o.name}: a public operation has no scope`);
    if (o.forOthers !== undefined && (o.scope === null || o.runsIn !== "organization")) problems.push(`${o.name}: forOthers goes with a scope, on an operation its organization serves`);
    if (o.outsiders && (o.scope === null || o.charge === undefined || o.charge.evenUnpaid)) problems.push(`${o.name}: outsiders pay for what they do, so it has a scope and a charge that is never waived`);
    if (o.readOnly && o.scope !== null && isStepUp(o.scope)) problems.push(`${o.name}: only reads, so it must not need an approval each time, as ${o.scope} does`);
    if ((o.charge === undefined) === (o.free === undefined) && o.input.properties?.[ORGANIZATION_FIELD]) problems.push(`${o.name}: an operation on an organization says either what it costs (charge) or why it is free`);
    if (o.charge !== undefined && o.runsIn !== "organization") problems.push(`${o.name}: only an operation its organization serves is charged for`);
    for (const p of [o.charge?.also?.for, o.charge?.also?.unless]) if (p !== undefined && !atPointer(o.reply, p)) problems.push(`${o.name}: its charge reads ${p}, which its reply does not have`);
    if (o.whenDeleted && !o.input.properties?.[ORGANIZATION_FIELD]) problems.push(`${o.name}: whenDeleted is for an operation on an organization`);
    if (o.readOnly && o.destructive) problems.push(`${o.name}: cannot be both readOnly and destructive`);
    if (o.readOnly && o.method !== "GET") problems.push(`${o.name}: readOnly operations use GET`);
    if (!o.readOnly && o.method === "GET") problems.push(`${o.name}: GET operations are readOnly`);
    if (o.readOnly && o.repeatable) problems.push(`${o.name}: readOnly operations are always repeatable; leave it out`);
    for (const r of RESERVED_PARAM_NAMES) if (o.input.properties?.[r]) problems.push(`${o.name}: ${r} is reserved for every operation; leave it out of the input`);
    if (o.input.properties?.[IDEMPOTENCY_ARGUMENT]) problems.push(`${o.name}: ${IDEMPOTENCY_ARGUMENT} is what MCP tools call the Idempotency-Key; leave it out of the input`);
    if (o.webmcp && o.restOnly) problems.push(`${o.name}: a restOnly operation cannot be a WebMCP tool`);
    if (o.runsIn === "organization" && !pathParams(o.path).includes(ORGANIZATION_FIELD)) problems.push(`${o.name}: an operation its organization serves names the organization in its path`);
    if (o.reply.type !== undefined && o.reply.type !== "object") problems.push(`${o.name}: the reply is an object schema`);
    if (o.undo?.unless !== undefined && !atPointer(o.reply, o.undo.unless)) problems.push(`${o.name}: undo reads ${o.undo.unless}, which its reply does not have`);
    for (const [target, fields] of [...Object.entries(o.links ?? {}), ...Object.entries(o.undo?.calls ?? {})]) {
      const to = ops.find((x) => x.name === target);
      if (!to) { problems.push(`${o.name}: links to unknown operation ${target}`); continue; }
      for (const [field, pointer] of Object.entries(fields)) {
        if (!to.input.properties?.[field]) problems.push(`${o.name}: links to ${target}.${field}, which is not in its input`);
        if (!atPointer(o.reply, pointer)) problems.push(`${o.name}: link to ${target}.${field} reads ${pointer}, which its reply does not have`);
      }
    }
  }
  return problems;
}

/** One step into a schema: a list's item or an object's field, looking through oneOf (nullable). */
const step = (at: JsonSchema, key: string): JsonSchema | undefined =>
  (at.type === "array" && /^\d+$/.test(key) ? at.items : at.properties?.[key]) ?? at.oneOf?.map((v) => step(v, key)).find((v) => v !== undefined);

/** The schema of the value at a JSON pointer into values of a schema, if it has one there. */
export function atPointer(schema: JsonSchema, pointer: string): JsonSchema | null {
  if (!pointer.startsWith("/")) return null;
  let at: JsonSchema | undefined = schema;
  for (const raw of pointer.slice(1).split("/")) {
    at = step(at, raw.replace(/~1/g, "/").replace(/~0/g, "~"));
    if (!at) return null;
  }
  return at;
}

/** The value at a JSON pointer into a reply, or undefined. */
export const valueAt = (reply: unknown, pointer: string): unknown =>
  pointer.slice(1).split("/").reduce<unknown>((at, key) => (isRecord(at) && Object.hasOwn(at, key) ? at[key] : undefined), reply);

/** The calls that undo an answer no one received: none when there is nothing to undo. */
export function undoOf({ undo }: Operation, input: Record<string, unknown>, reply: unknown): { operation: string; input: Record<string, unknown> }[] {
  if (!undo || (undo.unless !== undefined && valueAt(reply, undo.unless) === true)) return [];
  const organization = input[ORGANIZATION_FIELD];
  return Object.entries(undo.calls).flatMap(([operation, fields]) => {
    const from = Object.entries(fields).map(([field, pointer]) => [field, valueAt(reply, pointer)] as const);
    if (from.some(([, v]) => v === undefined)) return [];
    return [{ operation, input: { ...defined({ [ORGANIZATION_FIELD]: organization }), ...Object.fromEntries(from) } }];
  });
}

/** How many there are in a reply to charge for. */
export function unitsOf({ for: what, unless }: ChargeFor, reply: unknown): number {
  const paid = (where: string, at: unknown) => valueAt(at, where) === true;
  const found = valueAt(reply, what);
  if (Array.isArray(found)) return found.filter((x) => unless === undefined || !paid(unless.slice(`${what}/0`.length), x)).length;
  return found === undefined || found === null || (unless !== undefined && paid(unless, reply)) ? 0 : 1;
}
