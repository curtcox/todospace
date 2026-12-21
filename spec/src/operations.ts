// Every operation todospace offers, defined once (PLAN §9). The Worker serves each as a REST route
// and (unless restOnly) as an MCP tool; the website registers the WebMCP-marked ones; the CLI and
// the OpenAPI document are generated from this list. The Worker's handler table is typed by
// OperationName, so an operation without a handler does not compile.
import { s, type Infer, type Schema } from "./schema.ts";
import type { Scope } from "./actions.ts";
import { ASK_LIMITS, EVIDENCE_KINDS, FAILURE_CLASSES, ID_PREFIXES, IMPORTANCE, OPEN_VIEWS, TASK_STATES, VALUE_CURVE_KINDS, type IdKind, type ReportOutcome } from "./tasks.ts";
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

/** An id of the given kind: its prefix and a ULID (or, for organizations until the directory exists, a name). */
const id = (kind: IdKind, description: string) => s.str({ pattern: `^${ID_PREFIXES[kind]}[0-9A-Za-z_-]{1,64}$`, description });
const organization = id("organization", "The organization");
const lease = { organization, lease: id("lease", "The lease, from ask_for_work"), fence: s.int({ minimum: 1, description: "The lease's fence, from ask_for_work" }) };
const capability = s.str({ minLength: 1, maxLength: 64 });
const task = id("task", "A task");
const queue = s.str({ pattern: "^[a-z0-9][a-z0-9_-]{0,63}$", description: "A queue" });

/** How many items a list operation returns. */
export const LIST_LIMITS = { default: 50, max: 200 } as const;

/** A task to create (PLAN §3.4): in report_needed, and as a part in report_done. */
export const NEW_TASK = s.obj({
  "key?": s.str({ minLength: 1, maxLength: 64, description: "A local name, so other tasks in the same call can wait for this one" }),
  title: s.str({ minLength: 1, maxLength: 200 }),
  "body?": s.str({ maxLength: 20000 }),
  "queue?": { ...queue, description: "Default: default, or a part's parent's queue" },
  "needs?": s.arr(capability, { maxItems: 20, description: "Capabilities a worker must offer to be given this task" }),
  "importance?": s.int({ minimum: IMPORTANCE.min, maximum: IMPORTANCE.max }),
  "value_curve?": s.obj({
    kind: s.enum(VALUE_CURVE_KINDS),
    "due?": s.time({ description: "deadline: full value until then" }),
    "start_by?": s.time({ description: "decay: value falls after then" }),
    "from?": s.time({ description: "window: valuable from then" }),
    "until?": s.time({ description: "window: valuable until then" }),
  }),
  "not_before?": s.time({ description: "Not ready before then" }),
  "est?": s.obj({ p50: s.num({ minimum: 0, description: "Hours, as likely over as under" }), "p90?": s.num({ minimum: 0, description: "Hours, rarely over" }) }),
  "after?": s.arr(s.str({ minLength: 1, maxLength: 80 }), { maxItems: 100, description: "Tasks this one waits for: ids, or keys in the same call" }),
  "parent?": task,
  "related_to?": task,
  "tags?": s.arr(s.str({ minLength: 1, maxLength: 64 }), { maxItems: 20 }),
});
export type NewTaskInput = Infer<typeof NEW_TASK>;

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

  // ---- Worker (PLAN §3)
  op({
    name: "ask_for_work",
    method: "POST",
    path: "/v1/organizations/{organization}/work/ask",
    summary: "Ask for a task: a lease on the best ready task you can do, or try_again_later with when and why. At your WIP limit, a lease you hold comes back instead (resumed)",
    scope: "work:ask",
    input: s.obj({
      organization,
      "queues?": s.arr(s.str({ minLength: 1, maxLength: 64 }), { minItems: 1, maxItems: 50, description: "Only tasks in these queues" }),
      "status?": s.obj({
        "capabilities?": s.arr(capability, { maxItems: 100, description: "What you can do now; a task is yours only if you offer everything it needs" }),
        "available_until?": s.time({ description: "When you stop taking work" }),
        "max_tasks?": s.int({ minimum: 1, description: "Your own WIP limit; the organization's wip policy caps it" }),
        "load?": s.num({ minimum: 0, maximum: 1, description: "A hint: how busy you are, 0 to 1" }),
        "max_effort_h?": s.num({ minimum: 0, description: "Only tasks estimated to take at most this many hours" }),
        "note?": s.str({ maxLength: 2000 }),
      }),
      "wait_s?": s.int({ minimum: 0, maximum: ASK_LIMITS.max_wait_s, description: "Hold the request up to this long for work to become ready" }),
    }),
    tags: ["work"],
  }),
  op({
    name: "report_done",
    method: "POST",
    path: "/v1/organizations/{organization}/leases/{lease}/report",
    summary: "Report a leased task done, decomposed into parts, or failed. A late report (stale fence, ended lease) gets lease_lost and is kept for review",
    scope: "work:report",
    input: s.tagged(
      "outcome",
      {
        ...lease,
        "effort_h?": s.num({ minimum: 0, description: "Hours spent" }),
        "evidence?": s.arr(s.obj({ kind: s.enum(EVIDENCE_KINDS), ref: s.str({ minLength: 1, maxLength: 2000 }) }), { maxItems: 50 }),
        "notes?": s.str({ maxLength: 20000 }),
      },
      {
        done: {},
        decomposed: {
          parts: s.arr(NEW_TASK, { minItems: 1, maxItems: 100, description: "The parts; each inherits the task's queue, needs and importance unless it gives its own" }),
          "keep_first?": s.bool({ description: "Lease the first part to you, if it is ready" }),
        },
        failed: { failure: s.obj({ class: s.enum(FAILURE_CLASSES), "detail?": s.str({ maxLength: 20000 }) }, { description: "Why" }) },
      } satisfies Record<ReportOutcome, unknown>,
    ),
    tags: ["work"],
    dryRun: true,
  }),
  op({
    name: "report_needed",
    method: "POST",
    path: "/v1/organizations/{organization}/tasks",
    summary: "Report work that needs doing: one or more tasks, with dependencies among them by key or on existing tasks by id",
    scope: "tasks:report",
    input: s.obj({ organization, tasks: s.arr(NEW_TASK, { minItems: 1, maxItems: 100 }) }),
    tags: ["work"],
    dryRun: true,
  }),
  op({
    name: "list_my_leases",
    method: "GET",
    path: "/v1/organizations/{organization}/leases",
    summary: "The leases you hold, with their tasks: what to carry on with after a restart",
    scope: "work:ask",
    input: s.obj({ organization }),
    tags: ["work"],
    readOnly: true,
  }),
  op({
    name: "heartbeat",
    method: "POST",
    path: "/v1/organizations/{organization}/leases/{lease}/heartbeat",
    summary: "Extend a lease: it lasts its time-to-live from now. Send one every heartbeat_every_s",
    scope: "work:ask",
    input: s.obj({ ...lease, "progress?": s.num({ minimum: 0, maximum: 1, description: "How far along, 0 to 1" }), "note?": s.str({ maxLength: 2000 }) }),
    tags: ["work"],
  }),
  op({
    name: "release",
    method: "POST",
    path: "/v1/organizations/{organization}/leases/{lease}/release",
    summary: "Give a leased task back without failing it; it is open again at once",
    scope: "work:ask",
    input: s.obj({ ...lease, "reason?": s.str({ maxLength: 2000 }) }),
    tags: ["work"],
  }),

  // ---- Manager (PLAN §4): reads only
  op({
    name: "list_tasks",
    method: "GET",
    path: "/v1/organizations/{organization}/tasks",
    summary: "Tasks, newest first, filtered by state, by open view (ready, blocked, later) or by queue",
    scope: "tasks:read",
    input: s.obj({
      organization,
      "state?": s.enum(TASK_STATES),
      "view?": s.enum(OPEN_VIEWS, { description: "Open tasks in this view only" }),
      "queue?": queue,
      "limit?": s.int({ minimum: 1, maximum: LIST_LIMITS.max, description: `At most this many; default ${String(LIST_LIMITS.default)}` }),
      "after?": task,
    }),
    tags: ["manage"],
    readOnly: true,
  }),
  op({
    name: "get_outstanding",
    method: "GET",
    path: "/v1/organizations/{organization}/outstanding",
    summary: "Outstanding work: tasks by state, open tasks by view and queue, and who holds which lease",
    scope: "tasks:read",
    input: s.obj({ organization }),
    tags: ["manage"],
    readOnly: true,
  }),
] as const;

export type KnownOperation = (typeof OPERATIONS)[number];
export type OperationName = KnownOperation["name"];
/** The validated input of a named operation. */
export type InputOf<N extends OperationName> = Infer<Extract<KnownOperation, { name: N }>["input"]>;

/** Operations on one organization: their input names it, and its Durable Object runs them. */
export type OrgOperationName = { [N in OperationName]: InputOf<N> extends { organization: string } ? N : never }[OperationName];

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
