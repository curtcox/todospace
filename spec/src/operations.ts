// Every operation todospace offers, defined once (PLAN §9). The Worker serves each as a REST route
// and (unless restOnly) as an MCP tool; the website registers the WebMCP-marked ones; the CLI and
// the OpenAPI document are generated from this list. The Worker's handler table is typed by
// OperationName, so an operation without a handler does not compile.
import { isRecord, s, type Infer, type JsonSchema, type JsonValue, type Schema } from "./schema.ts";
import { ROLES, type Scope } from "./actions.ts";
import { ASK_STATUS, EXTERNAL_REF, INVITATION_CODE_SCHEMA, INVITATION_ID, ORGANIZATION_FIELD, ORGANIZATION_ID, PRINCIPAL_ID, TASK_ID, CAPABILITY_NAME, idOf, memberQueues, queueName, shownText, VALUE_CURVE } from "./fields.ts";
import { ASK_REPLY, EVENTS_REPLY, EXPLANATION, POLICIES_REPLY, SET_POLICY_REPLY, SIGN_IN, INVITATIONS_REPLY, INVITATION_REPLY, CANCEL_REPLY, REOPEN_REPLY, LEASE_GRANT, ME, MEMBER, MEMBERS_REPLY, MEMBER_CHANGES_REPLY, REMOVE_MEMBER_REPLY, REVOKE_INVITATION_REPLY, TASK_DETAIL, MY_LEASES_REPLY, MY_ORGANIZATIONS_REPLY, ORGANIZATION_VIEW, OUTSTANDING, RELEASE_REPLY, SEARCH_REPLY, REPORT_DONE_REPLY, REPORT_NEEDED_REPLY, TASK_LIST_REPLY, WORKERS_REPLY } from "./replies.ts";
import { ASK_LIMITS, EVIDENCE_KINDS, FAILURE_CLASSES, IMPORTANCE, OPEN_VIEWS, POLICY_DEFAULTS, TASK_STATES, type ReportOutcome, type SettingsKind } from "./tasks.ts";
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
  /** Answers anonymous callers too (scope must be null). */
  public?: P;
  input: Schema<I>;
  /** What it answers. The runner checks every reply against it. */
  reply: Schema<R>;
  links?: ReplyLinks;
  /** For a call that may be held (wait_s): what puts it right if the caller has gone when it ends. */
  undo?: Undo;
  tags: readonly string[];
  readOnly?: boolean;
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
   * its members, with the scopes their roles give (the runner checks).
   */
  runsIn?: "organization";
}

/** Declare an operation, keeping its literal type: its name, input and reply types, whether it is public and where it runs. */
export const defineOperation = <N extends string, I, R, P extends boolean = false, const W extends Operation["runsIn"] = undefined>(o: Operation<N, I, P, R> & { runsIn?: W }): Operation<N, I, P, R> & { runsIn?: W } => o;
const op = defineOperation;

const organization = ORGANIZATION_ID;
const lease = { organization, lease: idOf("lease", "The lease, from ask_for_work"), fence: s.int({ minimum: 1, description: "The lease's fence, from ask_for_work" }) };
const task = TASK_ID;
const queue = queueName();
/** One dependency: a task, and the one it waits for. */
const EDGE = s.obj({ organization, task, after: { ...TASK_ID, description: "The task it waits for" } });
const EDGE_PATH = "/v1/organizations/{organization}/tasks/{task}/after/{after}";
/** ask_for_work's lease, for the calls made on it. */
const ON_LEASE = { lease: "/lease/id", fence: "/lease/fence" };

/** How long an invitation's code works, in hours. */
export const INVITATION_LIMITS = { default_h: 168, max_h: 720 } as const;

/** How many items a list operation returns. */
export const LIST_LIMITS = { default: 50, max: 200 } as const;
const listLimit = s.int({ minimum: 1, maximum: LIST_LIMITS.max, description: `At most this many; default ${String(LIST_LIMITS.default)}` });

/** A policy's settings, with the values they may have. One left out is its default. */
const DAYS_S = 86_400;
const seconds = (minimum: number, maximum: number, description: string) => s.int({ minimum, maximum, description });
const SETTINGS = {
  scoring: {
    "aging_days?": s.num({ minimum: 1, maximum: 3650, description: "scoring: a score doubles each time a task has waited this many days more" }),
    "per_waiting?": s.num({ minimum: 0, maximum: 100, description: "scoring: how much of itself a score gains for each task waiting for it" }),
    "default_p50_h?": s.num({ minimum: 0.25, maximum: 1000, description: "scoring: the hours assumed of a task with no estimate" }),
  },
  wip: {
    "per_worker?": s.int({ minimum: 1, maximum: 100, description: "wip: how many tasks a worker holds at once, unless its ask says max_tasks; at most per_worker_max" }),
    "per_worker_max?": s.int({ minimum: 1, maximum: 100, description: "wip: the most max_tasks may ask for" }),
  },
  lease: {
    "factor?": s.num({ minimum: 0.1, maximum: 100, description: "lease: a lease lasts the estimate's p90 times this" }),
    "min_s?": seconds(60, 7 * DAYS_S, "lease: but at least this many seconds"),
    "max_s?": seconds(60, 7 * DAYS_S, "lease: and at most this many"),
    "default_s?": seconds(60, 7 * DAYS_S, "lease: how long with no estimate"),
    "backoff_base_s?": seconds(0, 7 * DAYS_S, "lease: how long a task waits after its first expiry or failure, doubling with each"),
    "backoff_max_s?": seconds(0, 7 * DAYS_S, "lease: the longest it waits"),
  },
} satisfies { [K in SettingsKind]: { [F in `${keyof (typeof POLICY_DEFAULTS)[K] & string}?`]: Schema<number> } };

const tag = s.str({ minLength: 1, maxLength: 64 });

const NEW_TASK_FIELDS = {
  "key?": s.str({ minLength: 1, maxLength: 64, description: "A local name, so other tasks in the same call can wait for this one" }),
  title: shownText(200),
  "body?": s.str({ maxLength: 20000 }),
  "queue?": { ...queue, description: "Default: default, or a part's parent's queue" },
  "needs?": s.arr(CAPABILITY_NAME, { maxItems: 20, description: "Capabilities a worker must offer to be given this task" }),
  "importance?": s.int({ minimum: IMPORTANCE.min, maximum: IMPORTANCE.max }),
  "value_curve?": { ...VALUE_CURVE, description: "How the task's value changes with time; default standard" },
  "not_before?": s.time({ description: "Not ready before then" }),
  "est?": s.obj({ p50: s.num({ minimum: 0, description: "Hours, as likely over as under" }), "p90?": s.num({ minimum: 0, description: "Hours, rarely over; at least p50" }) }),
  "after?": s.arr(s.str({ minLength: 1, maxLength: 80 }), { maxItems: 100, description: "Tasks this one waits for: ids, or keys in the same call" }),
  "parent?": task,
  "related_to?": task,
  "external?": { ...EXTERNAL_REF, description: "The task's reference outside todospace. report_needed answers one it already has a task for with that task, unchanged, so reporting it again adds nothing" },
  "tags?": s.arr(tag, { maxItems: 20 }),
};
/** What edit_task may change: a field left out stays as it is, and null takes away one a task need not have. */
const EDIT_FIELDS = {
  "title?": NEW_TASK_FIELDS.title,
  "body?": NEW_TASK_FIELDS["body?"],
  "queue?": queue,
  "needs?": NEW_TASK_FIELDS["needs?"],
  "importance?": NEW_TASK_FIELDS["importance?"],
  "value_curve?": VALUE_CURVE,
  "not_before?": s.nullable(NEW_TASK_FIELDS["not_before?"], { description: "Not ready before then; null for no such time" }),
  "est?": s.nullable(NEW_TASK_FIELDS["est?"], { description: "Null for no estimate" }),
  "tags?": { ...NEW_TASK_FIELDS["tags?"], description: "All its tags, in place of those it has" },
};

/** A task to create (PLAN §3.4), as report_needed takes it. */
export const NEW_TASK = s.obj(NEW_TASK_FIELDS);
export type NewTaskInput = Infer<typeof NEW_TASK>;

/** A part has a parent: the task it is split from. */
const { "parent?": _parent, ...PART_FIELDS } = NEW_TASK_FIELDS;
/** A part of a decomposed task, in report_done. Whether it is as urgent as the task is for whoever splits it to say. */
const PART = s.obj({
  ...PART_FIELDS,
  "keeps_urgency?": s.bool({ description: "It must be done by the task's deadline, or is as urgent in the way the task's value_curve says. Without it, or a value_curve of its own, the part can wait" }),
});
export type PartInput = Infer<typeof PART>;

export const OPERATIONS = [
  // ---- Meta
  op({
    name: "whoami",
    method: "GET",
    path: "/v1/me",
    summary: "Who the caller is: principal id, kind, display name and the scopes this credential holds",
    scope: null,
    input: s.obj({}),
    reply: ME,
    tags: ["account"],
    readOnly: true,
    webmcp: true,
  }),

  op({
    name: "get_sign_in",
    method: "GET",
    path: "/v1/sign-in",
    summary: "How to sign in here: the kinds of credential accepted, who issues them, and the site name they must be for",
    scope: null,
    public: true,
    input: s.obj({}),
    reply: SIGN_IN,
    tags: ["account"],
    readOnly: true,
    // The MCP server asks for a credential first, and says how to get one.
    restOnly: true,
  }),

  // ---- Directory (PLAN §7): organizations, and who belongs to them
  op({
    name: "create_organization",
    method: "POST",
    path: "/v1/organizations",
    summary: "Make an organization. You are its owner; invite others with invite_member",
    scope: null,
    input: s.obj({ name: shownText(100, "What members see it called") }),
    reply: ORGANIZATION_VIEW,
    links: { invite_member: { organization: "/id" }, list_members: { organization: "/id" }, report_needed: { organization: "/id" }, ask_for_work: { organization: "/id" }, list_tasks: { organization: "/id" }, get_outstanding: { organization: "/id" } },
    tags: ["directory"],
  }),
  op({
    name: "list_my_organizations",
    method: "GET",
    path: "/v1/organizations",
    summary: "The organizations you belong to, with your roles in each",
    scope: null,
    input: s.obj({}),
    reply: MY_ORGANIZATIONS_REPLY,
    tags: ["directory"],
    readOnly: true,
    webmcp: true,
  }),
  op({
    name: "invite_member",
    method: "POST",
    path: "/v1/organizations/{organization}/invitations",
    summary: "Invite someone: a single-use code that gives the roles named to whoever accepts it before it expires",
    scope: "admin:members",
    input: s.obj({
      organization,
      roles: s.arr(s.enum(ROLES), { minItems: 1, maxItems: ROLES.length, description: "What the invited member may do" }),
      "queues?": memberQueues("Limit them to asking for work in these queues and reporting work to them; default every queue"),
      "expires_in_h?": s.int({ minimum: 1, maximum: INVITATION_LIMITS.max_h, description: `Hours until the code stops working; default ${String(INVITATION_LIMITS.default_h)}` }),
    }),
    reply: INVITATION_REPLY,
    links: { accept_invitation: { code: "/code" }, revoke_invitation: { invitation: "/id" } },
    tags: ["directory"],
  }),
  op({
    name: "list_invitations",
    method: "GET",
    path: "/v1/organizations/{organization}/invitations",
    summary: "Invitations not yet accepted, and not expired or revoked: their ids and roles, never their codes",
    scope: "admin:members",
    input: s.obj({ organization }),
    reply: INVITATIONS_REPLY,
    tags: ["directory"],
    readOnly: true,
  }),
  op({
    name: "revoke_invitation",
    method: "DELETE",
    path: "/v1/organizations/{organization}/invitations/{invitation}",
    summary: "Revoke an invitation not yet accepted, so its code no longer works",
    scope: "admin:members",
    input: s.obj({ organization, invitation: INVITATION_ID }),
    reply: REVOKE_INVITATION_REPLY,
    tags: ["directory"],
  }),
  op({
    name: "accept_invitation",
    method: "POST",
    path: "/v1/invitations/accept",
    summary: "Join an organization with an invitation's code, with the roles it names",
    scope: null,
    input: s.obj({ code: INVITATION_CODE_SCHEMA }),
    reply: ORGANIZATION_VIEW,
    tags: ["directory"],
  }),
  op({
    name: "list_members",
    method: "GET",
    path: "/v1/organizations/{organization}/members",
    summary: "The organization's members, with their roles",
    scope: "admin:members",
    input: s.obj({ organization }),
    reply: MEMBERS_REPLY,
    tags: ["directory"],
    readOnly: true,
  }),
  op({
    name: "set_member_roles",
    method: "PUT",
    path: "/v1/organizations/{organization}/members/{principal}/roles",
    summary: "Give a member these roles in place of theirs. Without a role that works, the tasks they hold are open again. An organization always keeps an owner",
    scope: "admin:members",
    input: s.obj({ organization, principal: PRINCIPAL_ID, roles: s.arr(s.enum(ROLES), { minItems: 1, maxItems: ROLES.length, description: "What the member may do from now on" }) }),
    reply: MEMBER,
    tags: ["directory"],
  }),
  op({
    name: "set_member_queues",
    method: "PUT",
    path: "/v1/organizations/{organization}/members/{principal}/queues",
    summary: "Limit a member to asking for work in these queues and reporting work to them, or lift the limit. The tasks they hold in other queues are open again. They still see every queue",
    scope: "admin:members",
    input: s.obj({ organization, principal: PRINCIPAL_ID, "queues?": memberQueues("Leave out for every queue") }),
    reply: MEMBER,
    tags: ["directory"],
  }),
  op({
    name: "remove_member",
    method: "DELETE",
    path: "/v1/organizations/{organization}/members/{principal}",
    summary: "Remove a member. Their calls are refused from now on, and the tasks they hold are open again. An organization always keeps an owner",
    scope: "admin:members",
    input: s.obj({ organization, principal: PRINCIPAL_ID }),
    reply: REMOVE_MEMBER_REPLY,
    tags: ["directory"],
    destructive: true,
  }),
  op({
    name: "list_member_changes",
    method: "GET",
    path: "/v1/organizations/{organization}/member-changes",
    summary: "What was done to the organization's members and invitations, newest first: who did it, with which credential, and what it set",
    scope: "admin:members",
    input: s.obj({
      organization,
      "limit?": listLimit,
      "before?": s.int({ minimum: 1, description: "The last page's next: only changes before this one" }),
    }),
    reply: MEMBER_CHANGES_REPLY,
    tags: ["directory"],
    readOnly: true,
  }),

  // ---- Worker (PLAN §3)
  op({
    name: "ask_for_work",
    method: "POST",
    path: "/v1/organizations/{organization}/work/ask",
    summary: "Ask for a task: a lease on the best ready task you can do, or try_again_later with when and why. Only your own queues, if an owner limited you to some. At your WIP limit, a lease you hold comes back instead (resumed)",
    scope: "work:ask",
    input: s.obj({
      organization,
      "queues?": s.arr(queue, { minItems: 1, maxItems: 50, description: "Only tasks in these queues" }),
      "status?": ASK_STATUS,
      "wait_s?": s.int({ minimum: 0, maximum: ASK_LIMITS.max_wait_s, description: "Hold the request up to this long for work to become ready" }),
    }),
    reply: ASK_REPLY,
    links: { heartbeat: ON_LEASE, release: ON_LEASE, report_done: ON_LEASE },
    undo: { calls: { release: ON_LEASE }, unless: "/resumed" },
    runsIn: "organization",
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
          parts: s.arr(PART, { minItems: 1, maxItems: 100, description: "The parts; each inherits the task's queue, needs and importance unless it gives its own, but its value_curve only with keeps_urgency" }),
          "keep_first?": s.bool({ description: "Lease the first part to you, if it is ready" }),
        },
        failed: { failure: s.obj({ class: s.enum(FAILURE_CLASSES), "detail?": s.str({ maxLength: 20000 }) }, { description: "Why" }) },
      } satisfies Record<ReportOutcome, unknown>,
    ),
    reply: REPORT_DONE_REPLY,
    runsIn: "organization",
    tags: ["work"],
    dryRun: true,
  }),
  op({
    name: "report_needed",
    method: "POST",
    path: "/v1/organizations/{organization}/tasks",
    summary: "Report work that needs doing: one or more tasks, with dependencies among them by key or on existing tasks by id. Limited to some queues by an owner, you name one of them in each task",
    scope: "tasks:report",
    input: s.obj({ organization, tasks: s.arr(NEW_TASK, { minItems: 1, maxItems: 100 }) }),
    reply: REPORT_NEEDED_REPLY,
    links: { ask_for_work: {}, get_task: { task: "/created/0/id" }, cancel_task: { task: "/created/0/id" }, explain_task: { task: "/created/0/id" } },
    runsIn: "organization",
    tags: ["work"],
    dryRun: true,
    webmcp: true,
  }),
  op({
    name: "cancel_task",
    method: "POST",
    path: "/v1/organizations/{organization}/tasks/{task}/cancel",
    summary: "Cancel a task that is not to be done, with its unfinished parts. Whoever holds one loses the lease, and what waited for it no longer does. For its reporter, or an owner",
    scope: "tasks:report",
    forOthers: "admin:tasks",
    input: s.obj({ organization, task, "reason?": s.str({ maxLength: 2000, description: "Why, for the task's events" }) }),
    reply: CANCEL_REPLY,
    links: { reopen_task: { task: "/cancelled/0" } },
    runsIn: "organization",
    tags: ["work"],
    dryRun: true,
  }),
  op({
    name: "reopen_task",
    method: "POST",
    path: "/v1/organizations/{organization}/tasks/{task}/reopen",
    summary: "Open a done or cancelled task again. What waits for it is blocked again, and so is a task it is a part of. A task that was split is reopened by its parts. For its reporter, or an owner",
    scope: "tasks:report",
    forOthers: "admin:tasks",
    input: s.obj({ organization, task, "reason?": s.str({ maxLength: 2000, description: "Why, for the task's events" }) }),
    reply: REOPEN_REPLY,
    links: { cancel_task: { task: "/reopened/0" } },
    runsIn: "organization",
    tags: ["work"],
    dryRun: true,
  }),
  op({
    name: "edit_task",
    method: "PATCH",
    path: "/v1/organizations/{organization}/tasks/{task}",
    summary: "Change what an unfinished task says: only the fields given. While a worker holds it, its queue, needs and not_before stay. For its reporter, or an owner",
    scope: "tasks:report",
    forOthers: "admin:tasks",
    input: s.obj({ organization, task, ...EDIT_FIELDS }),
    reply: TASK_DETAIL,
    repeatable: true,
    runsIn: "organization",
    tags: ["work"],
    dryRun: true,
  }),
  op({
    name: "add_edge",
    method: "PUT",
    path: EDGE_PATH,
    summary: "Make an unfinished task wait for another, and its parts with it. For its reporter, or an owner",
    scope: "tasks:report",
    forOthers: "admin:tasks",
    input: EDGE,
    reply: TASK_DETAIL,
    repeatable: true,
    runsIn: "organization",
    tags: ["work"],
    dryRun: true,
  }),
  op({
    name: "remove_edge",
    method: "DELETE",
    path: EDGE_PATH,
    summary: "Stop a task waiting for another. What a part waits for because the task it is a part of does is removed there. For its reporter, or an owner",
    scope: "tasks:report",
    forOthers: "admin:tasks",
    input: EDGE,
    reply: TASK_DETAIL,
    runsIn: "organization",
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
    reply: MY_LEASES_REPLY,
    runsIn: "organization",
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
    reply: LEASE_GRANT,
    repeatable: true,
    runsIn: "organization",
    tags: ["work"],
  }),
  op({
    name: "release",
    method: "POST",
    path: "/v1/organizations/{organization}/leases/{lease}/release",
    summary: "Give a leased task back without failing it; it is open again at once",
    scope: "work:ask",
    input: s.obj({ ...lease, "reason?": s.str({ maxLength: 2000 }) }),
    reply: RELEASE_REPLY,
    runsIn: "organization",
    tags: ["work"],
  }),

  // ---- Manager (PLAN §4): reads only
  op({
    name: "list_tasks",
    method: "GET",
    path: "/v1/organizations/{organization}/tasks",
    summary: "Tasks, newest first, filtered by state, open view (ready, blocked, later), queue, tag or reporter; or those due before a time, soonest first",
    scope: "tasks:read",
    input: s.obj({
      organization,
      "state?": s.enum(TASK_STATES),
      "view?": s.enum(OPEN_VIEWS, { description: "Open tasks in this view only" }),
      "queue?": queue,
      "tag?": tag,
      "reported_by?": PRINCIPAL_ID,
      "due_before?": s.time({ description: "Only tasks with a deadline, or a window that ends, before then; the soonest first" }),
      "limit?": listLimit,
      "after?": { ...task, description: "The last page's next: only tasks that come after this one" },
    }),
    reply: TASK_LIST_REPLY,
    runsIn: "organization",
    tags: ["manage"],
    readOnly: true,
    webmcp: true,
  }),
  op({
    name: "search_tasks",
    method: "GET",
    path: "/v1/organizations/{organization}/search",
    summary: "Tasks with all of these words, or words that start with them, in the title and body or in the notes of one attempt; the best matches first",
    scope: "tasks:read",
    input: s.obj({ organization, text: s.str({ minLength: 1, maxLength: 200, pattern: "\\S", description: "The words to find, in any order" }), "state?": s.enum(TASK_STATES), "queue?": queue, "limit?": listLimit }),
    reply: SEARCH_REPLY,
    runsIn: "organization",
    tags: ["manage"],
    readOnly: true,
    webmcp: true,
  }),
  op({
    name: "get_task",
    method: "GET",
    path: "/v1/organizations/{organization}/tasks/{task}",
    summary: "One task: its state, what it needs and how many prerequisites it still waits for",
    scope: "tasks:read",
    input: s.obj({ organization, task }),
    reply: TASK_DETAIL,
    runsIn: "organization",
    tags: ["manage"],
    readOnly: true,
    webmcp: true,
  }),
  op({
    name: "get_outstanding",
    method: "GET",
    path: "/v1/organizations/{organization}/outstanding",
    summary: "Outstanding work: tasks by state, open tasks by view and queue, and who holds which lease",
    scope: "tasks:read",
    input: s.obj({ organization }),
    reply: OUTSTANDING,
    runsIn: "organization",
    tags: ["manage"],
    readOnly: true,
    webmcp: true,
  }),
  op({
    name: "explain_task",
    method: "GET",
    path: "/v1/organizations/{organization}/tasks/{task}/explanation",
    summary: "Why a task can or cannot be given to a worker now, what it waits for, and what its score comes from",
    scope: "tasks:read",
    input: s.obj({ organization, task }),
    reply: EXPLANATION,
    runsIn: "organization",
    tags: ["manage"],
    readOnly: true,
    webmcp: true,
  }),
  op({
    name: "list_workers",
    method: "GET",
    path: "/v1/organizations/{organization}/workers",
    summary: "Everyone who has asked for work: what they said when they last asked, how many tasks they hold, and how their attempts ended, in all and by capability",
    scope: "events:read",
    input: s.obj({ organization, "limit?": listLimit, "after?": { ...PRINCIPAL_ID, description: "The last page's next: only workers after this one" } }),
    reply: WORKERS_REPLY,
    runsIn: "organization",
    tags: ["manage"],
    readOnly: true,
  }),
  op({
    name: "list_events",
    method: "GET",
    path: "/v1/organizations/{organization}/events",
    summary: "What happened in the organization, or to one task, newest first: who did it, and with which credential. Changes to members are in list_member_changes",
    scope: "events:read",
    input: s.obj({
      organization,
      "task?": { ...TASK_ID, description: "Only what happened to this task" },
      "limit?": listLimit,
      "before?": s.int({ minimum: 1, description: "The last page's next: only events before this one" }),
    }),
    reply: EVENTS_REPLY,
    runsIn: "organization",
    tags: ["manage"],
    readOnly: true,
  }),

  // ---- Owner (PLAN §2.1): policies, which are data
  op({
    name: "list_policies",
    method: "GET",
    path: "/v1/organizations/{organization}/policies",
    summary: "The organization's settings in force: how ready tasks are ordered (scoring), how many a worker holds (wip), and how long leases last (lease)",
    scope: "tasks:read",
    input: s.obj({ organization }),
    reply: POLICIES_REPLY,
    runsIn: "organization",
    tags: ["admin"],
    readOnly: true,
  }),
  op({
    name: "set_policy",
    method: "POST",
    path: "/v1/organizations/{organization}/policies",
    summary: "Replace the settings of one kind; those left out are their defaults. For scoring it answers which ready tasks now come first, so a dry run shows what a change would do",
    scope: "admin:policies",
    input: s.tagged("kind", { organization }, SETTINGS),
    reply: SET_POLICY_REPLY,
    runsIn: "organization",
    tags: ["admin"],
    dryRun: true,
  }),
] as const;

export type KnownOperation = (typeof OPERATIONS)[number];
export type OperationName = KnownOperation["name"];
/** The validated input of a named operation. */
export type InputOf<N extends OperationName> = Infer<Extract<KnownOperation, { name: N }>["input"]>;
type ReplySchemaOf<N extends OperationName> = Infer<Extract<KnownOperation, { name: N }>["reply"]>;

/** Every reply is JSON, which is what the REST surface sends: a reply schema that is not does not compile. */
type JsonReplies<T extends Record<OperationName, JsonValue>> = T;
export type Replies = JsonReplies<{ [N in OperationName]: ReplySchemaOf<N> }>;

/** What a named operation answers: JSON (Replies checks it), which Extract lets generic code see. */
export type ReplyOf<N extends OperationName> = Extract<ReplySchemaOf<N>, JsonValue>;

/** Operations its Durable Object serves (runsIn): their input names the organization. */
export type OrgOperationName = KnownOperation extends infer K ? (K extends { name: infer N; runsIn?: infer W } ? ("organization" extends W ? N : never) : never) : never;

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
    for (const p of pathParams(o.path)) if (o.input.oneOf?.some((v) => v.properties?.[p]?.const !== undefined)) problems.push(`${o.name}: ${p} says which other fields there are, so it goes with them in the body, not in the path`);
    if (o.public && o.scope !== null) problems.push(`${o.name}: a public operation has no scope`);
    if (o.forOthers !== undefined && (o.scope === null || o.runsIn !== "organization")) problems.push(`${o.name}: forOthers goes with a scope, on an operation its organization serves`);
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
    return [{ operation, input: { ...(organization === undefined ? {} : { [ORGANIZATION_FIELD]: organization }), ...Object.fromEntries(from) } }];
  });
}
