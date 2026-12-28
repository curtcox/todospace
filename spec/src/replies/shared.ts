// What replies of more than one area show: a task, a lease, when work will be done, and whether it is given out.
import { ASKS, EVERY, EXTERNAL_REF, idOf, PREREQUISITE_ID, PRINCIPAL_ID, queueName, TASK_ID, VALUE_CURVE } from "../fields.ts";
import { type Infer, s, type Schema } from "../schema.ts";
import { FORECAST_TIMES, IMPORTANCE, OPEN_VIEWS, SYSTEM_RULES, TASK_STATES } from "../tasks.ts";

export const count = s.int({ minimum: 0 });
/** Where a list goes on, newest last or first. */
export const nextAfter = <T>(place: Schema<T>) => s.nullable(place, { description: "Pass as after for the next page; null on the last" });
export const nextBefore = <T>(place: Schema<T>) => s.nullable(place, { description: "Pass as before for the next page; null on the last" });
export const HOLDS_UP = s.int({ minimum: 1, description: "Tasks that wait for it, directly or through others" });

/** What a worker is told about a lease it holds (PLAN §3.1). */
export const LEASE_GRANT = s.obj({
  id: idOf("lease", "The lease"),
  fence: s.int({ minimum: 1, description: "Send it with every call on this lease" }),
  expires_at: s.time(),
  heartbeat_every_s: s.int({ minimum: 1 }),
});
export type LeaseGrant = Infer<typeof LEASE_GRANT>;

/** A task's fields as every operation shows them; view is set for open tasks (PLAN §2.2). */
export const TASK_FIELDS = {
  id: TASK_ID,
  queue: queueName(),
  title: s.str(),
  body: s.str(),
  state: s.enum(TASK_STATES),
  view: s.nullable(s.enum(OPEN_VIEWS)),
  // Lower case, which can be longer than the name as given.
  needs: s.arr(s.str({ minLength: 1 })),
  importance: s.int({ minimum: IMPORTANCE.min, maximum: IMPORTANCE.max }),
  tags: s.arr(s.str()),
  asks: s.nullable(ASKS, { description: "What it asks whoever does it, who must answer for it to be done; null for a task that asks nothing" }),
  est: s.nullable(s.obj({ p50_h: s.num({ minimum: 0 }), p90_h: s.nullable(s.num({ minimum: 0 })) })),
  value_curve: VALUE_CURVE,
  not_before: s.nullable(s.time()),
  due: s.nullable(s.time({ description: "Its deadline, or the end of its window" })),
  every: s.nullable(EVERY),
  next: s.nullable(TASK_ID, { description: "For a repeating task that was done, the one reported after it" }),
  parent: s.nullable(TASK_ID),
  related_to: s.nullable(TASK_ID),
  origin: s.nullable(s.enum(SYSTEM_RULES), { description: "For a task the system added, the rule that did; related_to is the task it is about" }),
  external: s.nullable(EXTERNAL_REF, { description: "Its reference outside todospace, as its reporter gave it" }),
  attempts: { ...count, description: "How many times a worker has been given it; list_attempts says how each ended" },
  notes: { ...count, description: "How many notes there are on it, in list_notes" },
  reported_by: PRINCIPAL_ID,
  by_outsider: s.bool({ description: "Whether whoever reported it was no member of the organization, which was public: nobody there vouches for what it says" }),
  created_at: s.time(),
} satisfies Record<string, Schema>;
export const TASK_VIEW = s.obj(TASK_FIELDS);
export type TaskView = Infer<typeof TASK_VIEW>;

/** A task with what it waits for, and how much of it is left: get_task's answer, and each of list_tasks's. */
export const TASK_DETAIL_FIELDS = { ...TASK_FIELDS, unmet: s.int({ minimum: 0, description: "Prerequisites not yet done" }) };
export const TASK_DETAIL = s.obj({ ...TASK_DETAIL_FIELDS, after: s.arr(PREREQUISITE_ID, { description: "What it was said to wait for, finished or not: tasks, or things outside. It also waits for its parts, and for what a task it is a part of does" }) });
export type TaskDetail = Infer<typeof TASK_DETAIL>;

export const TASK_NAME = { id: TASK_ID, title: s.str() };

export const EXTERNAL_ID = idOf("external", "Its id here, which add_edge and remove_edge take");

/** A live lease, as a manager sees it. */
export const LEASE_VIEW = s.obj({ id: idOf("lease", "The lease"), task: TASK_ID, title: s.str(), worker: PRINCIPAL_ID, issued_at: s.time(), heartbeat_at: s.time(), expires_at: s.time() });
export type LeaseView = Infer<typeof LEASE_VIEW>;

/** Whether the organization gives out work. */
export const PAUSED = s.nullable(s.obj({ at: s.time(), by: PRINCIPAL_ID, reason: s.nullable(s.str()) }), { description: "Set while it is paused, and gives out no new work" });

const byThen = (description: string) => s.nullable(s.time(), { description: `${description}. Null when it is over ten years away` });
export const doneBy = (description: string) => s.nullable(s.obj({ p50: byThen(FORECAST_TIMES.p50), p85: byThen(FORECAST_TIMES.p85), p95: byThen(FORECAST_TIMES.p95) }), { description });
