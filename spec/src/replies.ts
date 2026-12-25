// What operations answer, declared as schemas beside the operation list (each operation's reply
// field names one). The Worker's runner checks every reply against its schema, OpenAPI publishes
// them, and their types are read from them: the Worker's handlers are typed to return them and
// the client's call() returns them, so none of these can drift apart.
import { keysOf, s, type Infer, type Schema } from "./schema.ts";
import { SKUS } from "./prices.ts";
import { DIRECTORY_EVENT_TYPES, PRINCIPAL_KINDS, ROLES, SCOPES, SYSTEM_ACTOR } from "./actions.ts";
import { SIGN_IN_METHODS } from "./environments.ts";
import { DIGESTS, WAKE } from "./limits.ts";
import { ALERT_ID, TOPIC_NAME, ASK_STATUS, AWAITED, CAPABILITY_NAME, EVERY, EVIDENCE, EXTERNAL_REF, FAILURE, INVITATION_CODE_SCHEMA, INVITATION_ID, ORGANIZATION_ID, PREREQUISITE_ID, MONTH, PRINCIPAL_ID, TASK_ID, TASK_PLACE, idOf, memberCapabilities, memberQueues, queueName, VALUE_CURVE } from "./fields.ts";
import { AGES_D, ALERT_SEVERITIES, ALERT_STATES, ATTEMPT_OUTCOMES, DETECTORS, DETECTOR_SUBJECTS, EVENT_TYPES, IMPORTANCE, OPEN_VIEWS, SYSTEM_RULES, TASK_STATES, TRY_AGAIN_REASONS, type AskOutcome, type ReportOutcome, FORECAST_NOTES, FORECAST_TIMES } from "./tasks.ts";
import { POLICY_DEFAULTS } from "./policies.ts";

const taskId = TASK_ID;
const principalId = PRINCIPAL_ID;
const count = s.int({ minimum: 0 });

/** whoami: the caller. */
export const ME = s.obj({
  id: principalId,
  member: s.str({ minLength: 1, description: "Who organizations know the caller as: their account, which an agent's own id begins with" }),
  kind: s.enum(PRINCIPAL_KINDS),
  display_name: s.str(),
  scopes: s.arr(s.enum(SCOPES)),
  limits: s.arr(s.obj({ scope: s.enum(SCOPES), resources: s.arr(s.str()) }), { description: "Scopes held only for some organizations or queues, and which: org:<organization>, or queue:<organization>/<name>; a * at the end stands for anything" }),
  online_scopes: s.arr(s.enum(SCOPES), { description: "Scopes among these that the credential's issuer decides each time they are used: they have a limited number of uses, or need someone's approval" }),
  credential_id: s.str(),
});
export type Me = Infer<typeof ME>;

/** How to say who is calling this instance. */
export const SIGN_IN = s.obj({
  methods: s.arr(s.enum(SIGN_IN_METHODS)),
  issuer: s.str({ description: "Whose credentials are accepted" }),
  audience: s.str({ description: "The site name a credential must be issued for" }),
});

/** What a worker is told about a lease it holds (PLAN §3.1). */
export const LEASE_GRANT = s.obj({
  id: idOf("lease", "The lease"),
  fence: s.int({ minimum: 1, description: "Send it with every call on this lease" }),
  expires_at: s.time(),
  heartbeat_every_s: s.int({ minimum: 1 }),
});
export type LeaseGrant = Infer<typeof LEASE_GRANT>;

/** A task's fields as every operation shows them; view is set for open tasks (PLAN §2.2). */
const TASK_FIELDS = {
  id: taskId,
  queue: queueName(),
  title: s.str(),
  body: s.str(),
  state: s.enum(TASK_STATES),
  view: s.nullable(s.enum(OPEN_VIEWS)),
  // Lower case, which can be longer than the name as given.
  needs: s.arr(s.str({ minLength: 1 })),
  importance: s.int({ minimum: IMPORTANCE.min, maximum: IMPORTANCE.max }),
  tags: s.arr(s.str()),
  est: s.nullable(s.obj({ p50_h: s.num({ minimum: 0 }), p90_h: s.nullable(s.num({ minimum: 0 })) })),
  value_curve: VALUE_CURVE,
  not_before: s.nullable(s.time()),
  due: s.nullable(s.time({ description: "Its deadline, or the end of its window" })),
  every: s.nullable(EVERY),
  next: s.nullable(taskId, { description: "For a repeating task that was done, the one reported after it" }),
  parent: s.nullable(taskId),
  related_to: s.nullable(taskId),
  origin: s.nullable(s.enum(SYSTEM_RULES), { description: "For a task the system added, the rule that did; related_to is the task it is about" }),
  external: s.nullable(EXTERNAL_REF, { description: "Its reference outside todospace, as its reporter gave it" }),
  attempts: { ...count, description: "How many times a worker has been given it; list_attempts says how each ended" },
  notes: { ...count, description: "How many notes there are on it, in list_notes" },
  reported_by: principalId,
  created_at: s.time(),
} satisfies Record<string, Schema>;
export const TASK_VIEW = s.obj(TASK_FIELDS);
export type TaskView = Infer<typeof TASK_VIEW>;

/** How to sleep until there is work, for an ask that said it can. */
export const WAKE_UP = s.obj(
  {
    topic: TOPIC_NAME,
    tag: s.str({ description: "Made for this ask: a message with it says to ask again" }),
    since: s.int({ description: "Listen from this time, in seconds since the epoch, so as not to miss one sent before you began" }),
    recheck_s: s.int({ minimum: 1, maximum: WAKE.recheck_s, description: "Ask again after this long though nothing came" }),
  },
  { description: "Listen at this SubEtha topic for a message with the tag, in place of asking again after retry_after_s. Only for an ask with wake, where an owner has set a topic" },
);
export type WakeUp = Infer<typeof WAKE_UP>;

export const ASK_REPLY = s.tagged("outcome", {}, {
  task: {
    lease: LEASE_GRANT,
    task: s.obj({ ...TASK_FIELDS, why: s.str({ description: "Why this task was chosen" }) }),
    resumed: s.bool({ description: "A lease you already held, given back at your WIP limit" }),
  },
  try_again_later: { retry_after_s: s.int({ minimum: 0 }), reason: s.enum(TRY_AGAIN_REASONS), "wake?": WAKE_UP },
} satisfies Record<AskOutcome, unknown>);
export type AskReply = Infer<typeof ASK_REPLY>;

export const REPORT_DONE_REPLY = s.tagged("outcome", { task: taskId }, {
  done: {},
  decomposed: { parts: s.arr(taskId), lease: s.nullable(LEASE_GRANT) },
  failed: {
    not_before: s.nullable(s.time({ description: "When the task is open again" })),
    changed: s.arr(s.str(), { description: "The fields of the task that changed for the next try" }),
    added: s.arr(s.obj({ id: taskId, rule: s.enum(SYSTEM_RULES) }), { description: "Tasks the system added about it" }),
  },
} satisfies Record<ReportOutcome, unknown>);
export type ReportDoneReply = Infer<typeof REPORT_DONE_REPLY>;

export const REPORT_NEEDED_REPLY = s.obj({
  created: s.arr(
    s.obj({
      id: taskId,
      key: s.nullable(s.str()),
      existing: s.bool({ description: "The organization already had a task with this external reference: this is that task, and nothing on it changed" }),
      state: s.enum(TASK_STATES, { description: "open for a new task; for an existing one, where it has got to" }),
      possible_duplicate_of: s.nullable(taskId, { description: "An unfinished task from before whose title has the same words" }),
    }),
    { description: "One for each task reported, in order" },
  ),
});

/** What cancel_task and reopen_task answer: the task first, then those that changed with it. */
export const CANCEL_REPLY = s.obj({ cancelled: s.arr(taskId, { description: "The task, then its parts and what the system added for it that were cancelled with it" }) });
export const REOPEN_REPLY = s.obj({ reopened: s.arr(taskId, { description: "The task, then the tasks it is a part of that wait for it again" }) });

export const FINISH_REPLY = s.obj({ finished: taskId });

export const RELEASE_REPLY = s.obj({ released: s.lit(true) });

export const MY_LEASES_REPLY = s.obj({ leases: s.arr(s.obj({ lease: LEASE_GRANT, task: TASK_VIEW })) });

/** A task with what it waits for, and how much of it is left: get_task's answer, and each of list_tasks's. */
export const TASK_DETAIL_FIELDS = { ...TASK_FIELDS, unmet: s.int({ minimum: 0, description: "Prerequisites not yet done" }) };
export const TASK_DETAIL = s.obj({ ...TASK_DETAIL_FIELDS, after: s.arr(PREREQUISITE_ID, { description: "What it was said to wait for, finished or not: tasks, or things outside. It also waits for its parts, and for what a task it is a part of does" }) });
export type TaskDetail = Infer<typeof TASK_DETAIL>;

export const TASK_LIST_REPLY = s.obj({
  tasks: s.arr(TASK_DETAIL),
  next: s.nullable(TASK_PLACE, { description: "Pass as after for the next page; null on the last" }),
});

/** A note on a task. */
export const NOTE_FIELDS = {
  id: s.int({ minimum: 1 }),
  at: s.time(),
  by: principalId,
  text: s.str(),
  evidence: EVIDENCE,
};
export const NOTE = s.obj(NOTE_FIELDS);
export type NoteView = Infer<typeof NOTE>;

export const NOTES_REPLY = s.obj({ notes: s.arr(NOTE), next: s.nullable(s.int({ minimum: 1 }), { description: "Pass as before for the next page; null on the last" }) });

/** One attempt at a task: a lease, and what its worker reported. */
export const ATTEMPT_FIELDS = {
  number: s.int({ minimum: 1, description: "1 for the first attempt at the task" }),
  worker: principalId,
  started_at: s.time(),
  ended_at: s.nullable(s.time(), { description: "Null while its lease lasts" }),
  outcome: s.nullable(s.enum(ATTEMPT_OUTCOMES)),
  effort_h: s.nullable(s.num({ minimum: 0 })),
  notes: s.nullable(s.str(), { description: "What its worker said of it, or why they gave it back" }),
  evidence: EVIDENCE,
  failure: s.nullable(FAILURE),
  late_report: s.nullable(s.obj({ at: s.time(), report: s.record(s.json()) }), { description: "What its worker reported after the lease had ended, which changed nothing" }),
  elsewhere: s.bool({ description: "Whether the work was done before this worker was given the task: finish_task said so" }),
};
export const ATTEMPT = s.obj(ATTEMPT_FIELDS);
export type AttemptView = Infer<typeof ATTEMPT>;

export const ATTEMPTS_REPLY = s.obj({ attempts: s.arr(ATTEMPT), next: s.nullable(s.int({ minimum: 1 }), { description: "Pass as before for the next page; null on the last" }) });

const TASK_NAME = { id: taskId, title: s.str() };

export const EXTERNAL_ID = idOf("external", "Its id here, which add_edge and remove_edge take");

/** satisfy_external: what happened, and how much it lets go on. */
export const SATISFY_EXTERNAL_REPLY = s.obj({
  id: EXTERNAL_ID,
  happened_at: s.time({ description: "When it was first said to have happened" }),
  waited: { ...count, description: "How many unfinished tasks waited for it until this call: 0 if it was known already" },
});

/** explain_task: why a task is or is not ready, and what its place in the order comes from. */
export const EXPLANATION = s.obj({
  task: taskId,
  state: s.enum(TASK_STATES),
  view: s.nullable(s.enum(OPEN_VIEWS)),
  because: s.str({ description: "Why it can be given to a worker now, or why not" }),
  waits_for: s.arr(s.obj({ ...TASK_NAME, state: s.enum(TASK_STATES) }), { description: "The unfinished tasks it waits for, the first 100" }),
  waits_for_external: s.arr(s.obj({ id: EXTERNAL_ID, external: AWAITED }), { description: "What it waits for outside the organization, the first 100" }),
  score: s.nullable(
    s.obj({
      value: s.num({ minimum: 0, description: "Higher goes first. It grows as the task waits, so compare scores of the same moment only" }),
      why: s.str(),
      changes_at: s.nullable(s.time({ description: "When something other than waiting changes it" })),
    }),
    { description: "For an open task" },
  ),
});
export type Explanation = Infer<typeof EXPLANATION>;

const POLICY_FIELDS = {
  kind: s.enum(keysOf(POLICY_DEFAULTS)),
  version: s.int({ minimum: 0, description: "0 for the defaults, which hold until a policy is set" }),
  settings: s.record(s.num()),
  set_by: s.nullable(principalId),
  set_at: s.nullable(s.time()),
};
/** One version of a policy. */
export const POLICY = s.obj(POLICY_FIELDS);
export type PolicyView = Infer<typeof POLICY>;

export const POLICIES_REPLY = s.obj({ policies: s.arr(POLICY) });

/** Which detectors are about what. */
const subjectsText = (): string => {
  const about = (what: "task" | "queue" | "worker"): string => DETECTORS.filter((d) => DETECTOR_SUBJECTS[d] === what).join(", ");
  return `What it is about: a task for ${about("task")}; a queue for ${about("queue")}; a worker for ${about("worker")}; what the tasks need, comma-separated, for unassignable. Null for the others`;
};

/** What a detector finds wrong. */
const FINDING = {
  detector: s.enum(DETECTORS),
  severity: s.enum(ALERT_SEVERITIES),
  subject: s.nullable(s.str(), { description: subjectsText() }),
  explanation: s.str(),
};
const FINDING_VIEW = s.obj(FINDING);
export type Finding = Infer<typeof FINDING_VIEW>;

export const ALERT = s.obj({
  id: ALERT_ID,
  ...FINDING,
  state: s.enum(ALERT_STATES, { description: "resolved once it is no longer so; open again if it comes back" }),
  first_seen: s.time({ description: "When it was last found after not being so" }),
  last_seen: s.time(),
  times: s.int({ minimum: 1, description: "How many times it has come up" }),
  muted_until: s.nullable(s.time()),
});
export type AlertView = Infer<typeof ALERT>;
export const ALERTS_REPLY = s.obj({ alerts: s.arr(ALERT, { description: "Newest first" }), next: s.nullable(ALERT_ID, { description: "Pass as after for the next page; null on the last" }) });

/** A topic at SubEtha that an owner set. The token it is used with is never shown. */
const TOPIC_FIELDS = {
  topic: TOPIC_NAME,
  set_by: principalId,
  set_at: s.time(),
  problem: s.nullable(s.obj({ message: s.str(), at: s.time() }), { description: "Why the last message could not be sent, or asked about; null once one is" }),
};
/** Where alerts are sent (PLAN §5.10). */
const ALERT_TOPIC = s.obj({
  ...TOPIC_FIELDS,
  ids_only: s.bool({ description: "Whether messages say what kind of thing is wrong and about which task, and no titles or names" }),
});
export type AlertTopicView = Infer<typeof ALERT_TOPIC>;
export const ALERT_TOPIC_OR_NONE = s.nullable(ALERT_TOPIC, { description: "Null while alerts are sent nowhere" });
export const ALERT_TOPIC_REPLY = s.obj({ sent_to: ALERT_TOPIC_OR_NONE });

/** Where idle workers are woken from (PLAN §8.6). */
const WAKE_TOPIC = s.obj(TOPIC_FIELDS);
export type WakeTopicView = Infer<typeof WAKE_TOPIC>;
export const WAKE_TOPIC_OR_NONE = s.nullable(WAKE_TOPIC, { description: "Null while idle workers are not woken, and ask again" });
export const WAKE_TOPIC_REPLY = s.obj({ sent_to: WAKE_TOPIC_OR_NONE });

export const SET_POLICY_REPLY = s.obj({
  ...POLICY_FIELDS,
  first: s.arr(s.obj({ ...TASK_NAME, why: s.str() }), { description: "For scoring: the tasks that are ready now, in their order under this policy, the first 20" }),
  would_alert: s.arr(FINDING_VIEW, { description: "For detector: what these settings find wrong now" }),
  would_add: s.arr(s.obj({ ...TASK_NAME, rule: s.enum(SYSTEM_RULES) }), { description: "For rule: the unfinished tasks it would add one about as they are, had it held all along, at most 20 for each rule. It adds them only as tasks are reported, fail or are done from now on" }),
});

export const SEARCH_REPLY = s.obj({ tasks: s.arr(TASK_DETAIL, { description: "The best matches first" }) });

/** A worker, as managers see it. */
const WORKER_FIELDS = {
  worker: principalId,
  asked_at: s.time({ description: "When it last asked for work, to the minute" }),
  said: { ...ASK_STATUS, description: "What it said of itself then" },
  holding: count,
  attempts: s.keyed(ATTEMPT_OUTCOMES, count, { description: "How its attempts ended" }),
  demonstrated: s.arr(s.obj({ capability: s.str({ minLength: 1 }), done: count, failed: count }), { description: "Attempts at tasks that needed each capability: finished, and failed or left to expire" }),
};
export const WORKER_VIEW = s.obj(WORKER_FIELDS);
export type WorkerView = Infer<typeof WORKER_VIEW>;

export const WORKERS_REPLY = s.obj({ workers: s.arr(WORKER_VIEW), next: s.nullable(principalId, { description: "Pass as after for the next page; null on the last" }) });

/** One thing that happened in an organization (PLAN §2.1). */
export const ORGANIZATION_EVENT = s.obj({
  seq: s.int({ minimum: 1 }),
  at: s.time(),
  actor: s.str({ description: `Who did it; ${SYSTEM_ACTOR} for what no caller did` }),
  credential: s.nullable(s.str(), { description: "The id of the credential it was done with; null for the system" }),
  type: s.enum(EVENT_TYPES),
  subject: s.nullable(s.str(), { description: "The task it happened to, the thing outside that did, the kind of policy set, or the queue or capability declared; null for the organization itself" }),
  data: s.record(s.json(), { description: "What else is known of it, by type" }),
});

export const EVENTS_REPLY = s.obj({
  events: s.arr(ORGANIZATION_EVENT),
  next: s.nullable(s.int({ minimum: 1 }), { description: "Pass as before for the next page; null on the last" }),
});

/** A live lease, as a manager sees it. */
export const LEASE_VIEW = s.obj({ id: idOf("lease", "The lease"), task: taskId, title: s.str(), worker: principalId, issued_at: s.time(), heartbeat_at: s.time(), expires_at: s.time() });
export type LeaseView = Infer<typeof LEASE_VIEW>;

/** get_worker: a worker, with what it has and had. */
export const WORKER_REPLY = s.obj({
  ...WORKER_FIELDS,
  leases: s.arr(LEASE_VIEW, { description: "What it holds, longest held first" }),
  recent: s.arr(s.obj({ task: taskId, title: s.str(), number: s.int({ minimum: 1, description: "Which attempt at the task it was" }), started_at: s.time(), ended_at: s.nullable(s.time()), outcome: s.nullable(s.enum(ATTEMPT_OUTCOMES)) }), {
    description: "Its latest attempts, newest first, the first 20",
  }),
});

/** get_graph: the tasks around one, and what each waits for. */
export const GRAPH_REPLY = s.obj({
  tasks: s.arr(s.obj({ ...TASK_NAME, state: s.enum(TASK_STATES), view: s.nullable(s.enum(OPEN_VIEWS)), queue: queueName(), parent: s.nullable(taskId, { description: "The task it is a part of" }), unmet: count }), { description: "The task asked about, then those nearest it" }),
  externals: s.arr(s.obj({ id: EXTERNAL_ID, external: AWAITED, happened_at: s.nullable(s.time()) }), { description: "Things outside the organization that they wait for" }),
  edges: s.arr(s.obj({ task: taskId, after: PREREQUISITE_ID }), { description: "Each task shown and what it was said to wait for. A part also waits for all that the task it is a part of does, and that one for its parts" }),
  more: s.bool({ description: "There were more than 200 within these steps, and the nearest 200 are shown" }),
});

/** A queue the organization has declared. */
export const QUEUE_VIEW = s.obj({ queue: queueName(), description: s.nullable(s.str()), needs_approval: s.bool({ description: "Whether finishing a task here, or moving it out, needs a fresh approval from the person behind the credential" }), declared_by: principalId, declared_at: s.time() });
export type QueueView = Infer<typeof QUEUE_VIEW>;
export const QUEUES_REPLY = s.obj({ queues: s.arr(QUEUE_VIEW, { description: "By name; none while any name will do" }) });
export const REMOVE_QUEUE_REPLY = s.obj({ removed: queueName() });

/** A capability an organization has declared (PLAN §5.5). */
export const CAPABILITY_VIEW = s.obj({
  capability: CAPABILITY_NAME,
  also_called: s.arr(CAPABILITY_NAME, { description: "Other names for the same" }),
  implies: s.arr(CAPABILITY_NAME, { description: "What whoever can do it can do too" }),
  declared_by: principalId,
  declared_at: s.time(),
});
export type CapabilityView = Infer<typeof CAPABILITY_VIEW>;
export const CAPABILITIES_REPLY = s.obj({ capabilities: s.arr(CAPABILITY_VIEW, { description: "By name. A name not declared means only itself" }) });
export const REMOVE_CAPABILITY_REPLY = s.obj({ removed: CAPABILITY_NAME });

/** Whether the organization gives out work. */
export const PAUSED = s.nullable(s.obj({ at: s.time(), by: principalId, reason: s.nullable(s.str()) }), { description: "Set while it is paused, and gives out no new work" });
export const PAUSE_REPLY = s.obj({ paused: PAUSED });
export type PauseReply = Infer<typeof PAUSE_REPLY>;

const hours = (description: string) => s.num({ minimum: 0, description });
/** What tasks take together, one after another. */
const EFFORT = s.obj({
  p50_h: hours("Hours of work, as likely over as under"),
  p90_h: hours("Hours of work, rarely over"),
  unestimated: s.int({ minimum: 0, description: "Tasks without an estimate, whose hours are not counted" }),
});
export type Effort = Infer<typeof EFFORT>;
/** Open tasks alike in something. */
const OPEN_GROUP = { open: count, ready: count, effort: EFFORT };

const TASK_NAMED = { task: taskId, title: s.str(), state: s.enum(TASK_STATES) };

/** get_outstanding (PLAN §4.1). */
export const OUTSTANDING = s.obj({
  by_state: s.arr(s.obj({ state: s.enum(TASK_STATES), count })),
  open: s.keyed(OPEN_VIEWS, count),
  unassignable: s.int({ minimum: 0, description: "Ready tasks that need what no worker about offers" }),
  effort: s.keyed(["open", ...OPEN_VIEWS, "leased"], EFFORT, { description: "What the open tasks take, those in each view, and those being worked on" }),
  by_queue: s.arr(s.obj({ queue: queueName(), ...OPEN_GROUP })),
  by_needs: s.arr(s.obj({ needs: s.arr(s.str({ minLength: 1 })), ...OPEN_GROUP }), { description: "By all the capabilities a task needs, the most tasks first; at most 50" }),
  by_importance: s.arr(s.obj({ importance: s.int({ minimum: IMPORTANCE.min, maximum: IMPORTANCE.max }), ...OPEN_GROUP })),
  by_age: s.arr(s.obj({ from_d: s.int({ minimum: 0, description: `At least this many days since it was reported: ${AGES_D.join(", ")}` }), ...OPEN_GROUP })),
  blockers: s.arr(s.obj({ ...TASK_NAMED, holds_up: s.int({ minimum: 1, description: "Tasks that wait for it, directly or through others" }), effort: EFFORT }), {
    description: "Tasks that wait for no other and hold up the most work among those asked about, the most first; at most 10",
  }),
  blockers_external: s.arr(s.obj({ id: EXTERNAL_ID, external: AWAITED, holds_up: s.int({ minimum: 1, description: "Tasks that wait for it, directly or through others" }), effort: EFFORT }), {
    description: "Things outside the organization that have not happened and hold up the most work among the tasks asked about, the most first; at most 10",
  }),
  leases: s.arr(LEASE_VIEW),
  paused: PAUSED,
});
export type Outstanding = Infer<typeof OUTSTANDING>;

/** How long tasks took, in hours. */
const TOOK = s.nullable(s.obj({ p50: hours("Half took at most this"), p85: hours("85% took at most this"), p95: hours("95% took at most this") }), { description: "Null when none was done" });

/** get_flow (PLAN §4.1): work coming in and going out, day by day. */
export const FLOW = s.obj({
  from: s.time(),
  until: s.time(),
  days: s.arr(
    s.obj({
      day: s.str({ pattern: "^\\d{4}-\\d{2}-\\d{2}$", description: "In UTC" }),
      reported: count,
      reopened: count,
      done: count,
      cancelled: count,
      unfinished: s.int({ minimum: 0, description: "Tasks not done or cancelled when the day ended, or now; a decomposed task counts beside its parts" }),
      in_progress: s.int({ minimum: 0, description: "Tasks workers held then" }),
    }),
    { description: "The oldest first; the last is today so far" },
  ),
  lead_h: { ...TOOK, description: "From report to done, of the tasks workers did in these days (the latest 5000)" },
  cycle_h: { ...TOOK, description: "From when a worker first took it to done, of those that one was given" },
  by_needs: s.arr(s.obj({ needs: s.arr(s.str({ minLength: 1 })), done: count }), { description: "What workers did in these days, by all the capabilities a task needs, the most first; at most 50" }),
});
export type Flow = Infer<typeof FLOW>;

const byThen = (description: string) => s.nullable(s.time(), { description: `${description}. Null when it is over ten years away` });
const doneBy = (description: string) => s.nullable(s.obj({ p50: byThen(FORECAST_TIMES.p50), p85: byThen(FORECAST_TIMES.p85), p95: byThen(FORECAST_TIMES.p95) }), { description });
const FORECAST_NOTE = s.obj({ note: s.enum(FORECAST_NOTES), tasks: s.int({ minimum: 1, description: "How many tasks it is about" }), text: s.str() });
export type ForecastNote = Infer<typeof FORECAST_NOTE>;

/** forecast (PLAN §4.2): when work will be done. */
export const FORECAST = s.obj({
  from: s.time(),
  tasks: s.int({ minimum: 0, description: "Unfinished tasks it is for; one in parts counts as its parts" }),
  left_out: s.int({ minimum: 0, description: "Others that were asked about, of which nobody can say when: notes says why" }),
  done_by: doneBy("When the last of the tasks it is for is done. Null when there are none"),
  chain: s.arr(
    s.obj({
      ...TASK_NAMED,
      share: s.num({ minimum: 0, maximum: 1, description: "In how much of the runs the end waited for it" }),
      waits_h: hours("On average, how long it is ready with nobody free to do it"),
      takes_h: hours("On average, how long it is worked on"),
    }),
    { description: "The tasks that drive the end most often, each waiting for the one before it; at most the last 20" },
  ),
  notes: s.arr(FORECAST_NOTE, { description: "What it takes for granted, and what it leaves out" }),
  learned_from: s.int({ minimum: 0, description: "How many of the latest attempts it goes by" }),
  runs: s.int({ minimum: 1, description: "How many times the work was played out" }),
});
export type ForecastReply = Infer<typeof FORECAST>;

/** What an organization came to since the digest before (PLAN §5.10), as it was when the digest was made. */
export const DIGEST = s.obj({
  from: s.time({ description: "The end of the digest before, or a day before this one" }),
  until: s.time({ description: "When it was made" }),
  reported: count,
  done: count,
  reopened: count,
  cancelled: count,
  failed: s.int({ minimum: 0, description: "Attempts that failed, or that nobody finished in time" }),
  tasks_done: s.arr(s.obj(TASK_NAME), { description: "What was done, the most important first; at most 20" }),
  open: s.keyed(OPEN_VIEWS, count, { description: "Open tasks at its end" }),
  leased: s.int({ minimum: 0, description: "Tasks workers held at its end" }),
  holding_up: s.arr(s.obj({ ...TASK_NAME, holds_up: s.int({ minimum: 1, description: "Tasks that wait for it, directly or through others" }) }), { description: "What held up the most work; at most 3" }),
  alerts: s.arr(s.obj({ id: ALERT_ID, ...FINDING, first_seen: s.time() }), { description: "What was wrong at its end and not muted, the newest first; at most 20" }),
  done_by: doneBy("When all the work there was would be done, by a forecast made then. Null when nothing was left, or nobody could say"),
  faults: s.arr(s.str(), { description: "What checking every task found wrong in how todospace keeps count of them, which is for whoever runs the instance to put right; at most 20. There should be none" }),
});
export type Digest = Infer<typeof DIGEST>;
export const SYSTEM_RUN_REPLY = s.obj({ already: s.bool({ description: `Whether there was a digest less than ${String(DIGESTS.every_h)} hours old, which this is: nothing was done` }), digest: DIGEST });
export const DIGESTS_REPLY = s.obj({ digests: s.arr(DIGEST, { description: "Newest first" }), next: s.nullable(s.time(), { description: "Pass as before for the next page; null on the last" }) });

/** A member's roles in one organization (PLAN §7). */
const roles = s.arr(s.enum(ROLES), { minItems: 1 });
/** The queues a member is limited to. */
const queues = s.nullable(memberQueues("Queues they may ask for work in and report work to; null for every queue"));
/** The capabilities a member is limited to. */
const capabilities = s.nullable(memberCapabilities("Capabilities they may offer when they ask for work; null for any"));

/** An organization, as one of its members sees it: with the caller's own roles and limits. */
export const ORGANIZATION_VIEW = s.obj({ id: ORGANIZATION_ID, name: s.str(), roles, queues, capabilities, created_at: s.time() });
export type OrganizationView = Infer<typeof ORGANIZATION_VIEW>;

/** An organization that was deleted, and can still be brought back. */
export const DELETED_ORGANIZATION = s.obj({
  id: ORGANIZATION_ID,
  name: s.str(),
  deleted_at: s.time(),
  deleted_by: principalId,
  erased_at: s.time({ description: "When everything it holds is erased for good. Until then restore_organization brings it back, and export_organization answers all of it" }),
});
export type DeletedOrganization = Infer<typeof DELETED_ORGANIZATION>;

export const MY_ORGANIZATIONS_REPLY = s.obj({ organizations: s.arr(ORGANIZATION_VIEW), deleted: s.arr(DELETED_ORGANIZATION, { description: "Those you own that were deleted and are not yet erased" }) });

export const INVITATION_REPLY = s.obj({
  id: INVITATION_ID,
  code: { ...INVITATION_CODE_SCHEMA, description: "Shown only now: pass it to the one you invite, who accepts it with accept_invitation" },
  roles,
  queues,
  capabilities,
  expires_at: s.time(),
});

/** One member of an organization. */
export const MEMBER = s.obj({ principal: principalId, display_name: s.str(), kind: s.enum(PRINCIPAL_KINDS), roles, queues, capabilities, joined_at: s.time() });
export type Member = Infer<typeof MEMBER>;

export const MEMBERS_REPLY = s.obj({ members: s.arr(MEMBER) });

export const REMOVE_MEMBER_REPLY = s.obj({ removed: principalId });

/** An invitation not yet accepted, as owners see it: never its code. */
export const INVITATION_VIEW = s.obj({ id: INVITATION_ID, roles, queues, capabilities, created_by: principalId, created_at: s.time(), expires_at: s.time() });

export const INVITATIONS_REPLY = s.obj({ invitations: s.arr(INVITATION_VIEW) });

export const REVOKE_INVITATION_REPLY = s.obj({ revoked: INVITATION_ID });

/** One change to an organization, its members or its invitations, with what it set. */
export const MEMBER_CHANGE = s.obj({
  seq: s.int({ minimum: 1 }),
  at: s.time(),
  actor: { ...principalId, description: "Who made the change" },
  credential: s.str({ description: "The id of the credential it was made with" }),
  type: s.enum(DIRECTORY_EVENT_TYPES),
  subject: s.str({ description: "The member, invitation or organization changed" }),
  "name?": s.str({ description: "What the organization was called from then on" }),
  "roles?": roles,
  "queues?": queues,
  "capabilities?": capabilities,
  "invitation?": { ...INVITATION_ID, description: "The invitation they joined with" },
  "expires_at?": s.time({ description: "When the invitation's code stops working" }),
});

export type MemberChange = Infer<typeof MEMBER_CHANGE>;

export const MEMBER_CHANGES_REPLY = s.obj({
  changes: s.arr(MEMBER_CHANGE),
  next: s.nullable(s.int({ minimum: 1 }), { description: "Pass as before for the next page; null on the last" }),
});

const microdollars = s.int({ minimum: 0 });
const budget = s.nullable(microdollars, { description: "The most it may spend in a calendar month (UTC), in micro-dollars; null for no limit" });
/** Who pays for an organization (PLAN §10): a member with an allowance for todospace in tally. */
export const payer = s.nullable(principalId, { description: "Who pays; null for nobody, so what costs anything is refused" });
export const PAYER_REPLY = s.obj({ payer });

/** One limit on spending: the organization's, or a member's. */
export const BUDGET_VIEW = s.obj({ principal: s.nullable(principalId, { description: "The member it is for; null for the organization's" }), monthly_microdollars: budget });

/** get_prices (PRINCIPLES §4.2.4). */
export const PRICES_REPLY = s.obj({
  operator: s.str({ description: "Whose prices they are: this instance's address" }),
  platform: s.str({ description: "What it runs on, whose own prices these are worked out from" }),
  currency: s.enum(["USD"]),
  unit: s.enum(["microdollars"]),
  prices: s.arr(
    s.obj({
      sku: s.enum(SKUS),
      each: s.str({ description: "What one is charged for" }),
      microdollars,
      rows_read: s.int({ minimum: 0, description: "Rows of the organization's tables one covers reading; more are charged as more_read" }),
      rows_written: s.int({ minimum: 0, description: "Rows one covers writing; more are charged as more_written" }),
      cost_microdollars: s.num({ minimum: 0, description: "The most it is reckoned to cost to provide" }),
      margin: s.num({ description: "What is left, as a part of what is kept of the price after refunds" }),
    }),
  ),
});

/** get_usage: what a month's calls came to. */
export const USAGE_REPLY = s.obj({
  payer,
  allowance_microdollars: s.nullable(microdollars, { description: "What is left of the payer's allowance, as they alone are told; null for anyone else, or if it has no limit or cannot be read now" }),
  month: MONTH,
  spent_microdollars: microdollars,
  monthly_microdollars: budget,
  members: s.arr(s.obj({ principal: principalId, spent_microdollars: microdollars, monthly_microdollars: budget }), { description: "Those who spent or have a budget, most spent first. An agent's calls are its account's" }),
  by_sku: s.arr(s.obj({ sku: s.enum(SKUS), units: count, spent_microdollars: microdollars })),
  prices: s.arr(s.obj({ sku: s.enum(SKUS), microdollars, each: s.str({ description: "What one is charged for" }) })),
});
export type Usage = Infer<typeof USAGE_REPLY>;
