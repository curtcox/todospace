// What managers see: tasks and why they wait, workers, events, what is outstanding, its flow and its forecast.
import { SYSTEM_ACTOR } from "../actions.ts";
import { ASK_STATUS, AWAITED, PREREQUISITE_ID, PRINCIPAL_ID, queueName, TASK_ID, TASK_PLACE } from "../fields.ts";
import { type Infer, s } from "../schema.ts";
import { AGES_D, ATTEMPT_OUTCOMES, EVENT_TYPES, FORECAST_NOTES, IMPORTANCE, OPEN_VIEWS, TASK_STATES } from "../tasks.ts";
import { count, doneBy, EXTERNAL_ID, HOLDS_UP, LEASE_VIEW, nextAfter, nextBefore, PAUSED, TASK_DETAIL, TASK_NAME } from "./shared.ts";

export const TASK_LIST_REPLY = s.obj({
  tasks: s.arr(TASK_DETAIL),
  next: nextAfter(TASK_PLACE),
});

/** explain_task: why a task is or is not ready, and what its place in the order comes from. */
export const EXPLANATION = s.obj({
  task: TASK_ID,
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

export const SEARCH_REPLY = s.obj({ tasks: s.arr(TASK_DETAIL, { description: "The best matches first" }) });

/** A worker, as managers see it. */
const WORKER_FIELDS = {
  worker: PRINCIPAL_ID,
  asked_at: s.time({ description: "When it last asked for work, to the minute" }),
  said: { ...ASK_STATUS, description: "What it said of itself then" },
  holding: count,
  attempts: s.keyed(ATTEMPT_OUTCOMES, count, { description: "How its attempts ended" }),
  demonstrated: s.arr(s.obj({ capability: s.str({ minLength: 1 }), done: count, failed: count }), { description: "Attempts at tasks that needed each capability: finished, and failed or left to expire" }),
};
export const WORKER_VIEW = s.obj(WORKER_FIELDS);
export type WorkerView = Infer<typeof WORKER_VIEW>;

export const WORKERS_REPLY = s.obj({ workers: s.arr(WORKER_VIEW), next: nextAfter(PRINCIPAL_ID) });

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
  next: nextBefore(s.int({ minimum: 1 })),
});

/** get_worker: a worker, with what it has and had. */
export const WORKER_REPLY = s.obj({
  ...WORKER_FIELDS,
  leases: s.arr(LEASE_VIEW, { description: "What it holds, longest held first" }),
  recent: s.arr(s.obj({ task: TASK_ID, title: s.str(), number: s.int({ minimum: 1, description: "Which attempt at the task it was" }), started_at: s.time(), ended_at: s.nullable(s.time()), outcome: s.nullable(s.enum(ATTEMPT_OUTCOMES)) }), {
    description: "Its latest attempts, newest first, the first 20",
  }),
});

/** get_graph: the tasks around one, and what each waits for. */
export const GRAPH_REPLY = s.obj({
  tasks: s.arr(s.obj({ ...TASK_NAME, state: s.enum(TASK_STATES), view: s.nullable(s.enum(OPEN_VIEWS)), queue: queueName(), parent: s.nullable(TASK_ID, { description: "The task it is a part of" }), unmet: count }), { description: "The task asked about, then those nearest it" }),
  externals: s.arr(s.obj({ id: EXTERNAL_ID, external: AWAITED, happened_at: s.nullable(s.time()) }), { description: "Things outside the organization that they wait for" }),
  edges: s.arr(s.obj({ task: TASK_ID, after: PREREQUISITE_ID }), { description: "Each task shown and what it was said to wait for. A part also waits for all that the task it is a part of does, and that one for its parts" }),
  more: s.bool({ description: "There were more than 200 within these steps, and the nearest 200 are shown" }),
});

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

const TASK_NAMED = { task: TASK_ID, title: s.str(), state: s.enum(TASK_STATES) };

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
  blockers: s.arr(s.obj({ ...TASK_NAMED, holds_up: HOLDS_UP, effort: EFFORT }), {
    description: "Tasks that wait for no other and hold up the most work among those asked about, the most first; at most 10",
  }),
  blockers_external: s.arr(s.obj({ id: EXTERNAL_ID, external: AWAITED, holds_up: HOLDS_UP, effort: EFFORT }), {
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
