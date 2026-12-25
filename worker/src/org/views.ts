// How the organization's tasks and leases are shown (spec/src/replies.ts): one task shape for every
// operation that returns one, and the reads behind the worker console and the manager view.
import { LIST_LIMITS, capabilitiesOf, type InputOf, type LeaseView, type OpenView, type ReplyOf, type SystemRule, type TaskDetail, type TaskState, type TaskView } from "@todospace/spec";
import { openView } from "../analysis/readiness.ts";
import { ApiError } from "../errors.ts";
import { allowsQueue } from "../analysis/queues.ts";
import { pageOf, wrongPlace } from "../page.ts";
import { iso, isoOrNull } from "../time.ts";
import { curveFrom } from "./texts.ts";
import { HEARTBEAT, type OrgCall, type OrgDb } from "./db.ts";
import { grantFor, heldBy, memberOf } from "./leases.ts";
import { READY, startsBy, stateIs } from "./sets.ts";

/** The columns of tasks that views show. A type, not an interface, so OrgDb reads it as a row. */
export type TaskRow = {
  id: string;
  queue: string;
  title: string;
  body: string;
  state: TaskState;
  needs: string;
  importance: number;
  tags_json: string;
  est_p50_h: number | null;
  est_p90_h: number | null;
  value_curve_json: string;
  not_before: number | null;
  due: number | null;
  unmet: number;
  every: string | null;
  next: string | null;
  parent: string | null;
  related_to: string | null;
  origin: SystemRule | null;
  external_source: string | null;
  external_id: string | null;
  attempts: number;
  notes: number;
  reported_by: string;
  outsider: string | null;
  created_at: number;
};

export const TASK_COLUMNS = "id, queue, title, body, state, needs, importance, tags_json, est_p50_h, est_p90_h, value_curve_json, not_before, due, unmet, every, next, parent, related_to, origin, external_source, external_id, attempts, notes, reported_by, outsider, created_at";

/**
 * Each open view as SQL over the tasks table: the rule openView (worker/src/analysis/readiness.ts)
 * states, for filtering and counting in the database. The list tests check the two agree.
 */
const VIEW_SQL: Record<OpenView, string> = {
  ready: `${READY} AND ${startsBy(":now")}`,
  blocked: `${stateIs("open")} AND unmet > 0`,
  later: `${READY} AND not_before > :now`,
};
/** VIEW_SQL at a time: the time is an integer the code computes, never caller text, so it is written in. */
const viewSql = (view: OpenView, now: number) => VIEW_SQL[view].replaceAll(":now", String(Math.floor(now)));

const stringList = (json: string): string[] => {
  const v: unknown = JSON.parse(json);
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
};

/** A task's title and state, for a reply that names it. */
export function taskNamed(db: OrgDb, id: string): { task: string; title: string; state: TaskState } {
  const task = db.one<{ title: string; state: TaskState }>("SELECT title, state FROM tasks WHERE id = ?", id);
  if (task === undefined) throw new Error(`no task ${id} to name`);
  return { task: id, ...task };
}

function toView(r: TaskRow, now: number): TaskView {
  return {
    id: r.id,
    queue: r.queue,
    title: r.title,
    body: r.body,
    state: r.state,
    view: r.state === "open" ? openView(r.unmet, r.not_before, now) : null,
    needs: capabilitiesOf(r.needs),
    importance: r.importance,
    tags: stringList(r.tags_json),
    est: r.est_p50_h === null ? null : { p50_h: r.est_p50_h, p90_h: r.est_p90_h },
    value_curve: curveFrom(r.value_curve_json),
    not_before: isoOrNull(r.not_before),
    due: isoOrNull(r.due),
    every: r.every,
    next: r.next,
    parent: r.parent,
    related_to: r.related_to,
    origin: r.origin,
    external: r.external_source === null || r.external_id === null ? null : { source: r.external_source, id: r.external_id },
    attempts: r.attempts,
    notes: r.notes,
    reported_by: r.reported_by,
    by_outsider: r.outsider !== null,
    created_at: iso(r.created_at),
  };
}

/** What a task was said to wait for, as a column of a query on tasks, by the name it has there. */
export const afterColumn = (tasks: string) => `(SELECT json_group_array(e.after_id) FROM edges e WHERE e.task_id = ${tasks}.id AND e.via IS NULL) AS after_json`;
export type DetailRow = TaskRow & { after_json: string };

/** A task as an export holds it, where what each waits for is a list of its own. */
export const toCounted = (r: TaskRow, now: number) => ({ ...toView(r, now), unmet: r.unmet });
export const toDetail = (r: DetailRow, now: number): TaskDetail => ({ ...toCounted(r, now), after: stringList(r.after_json) });

function taskRow(db: OrgDb, id: string): DetailRow {
  const r = db.one<DetailRow>(`SELECT ${TASK_COLUMNS}, ${afterColumn("tasks")} FROM tasks WHERE id = ?`, id);
  if (r === undefined) throw new ApiError("not_found", `no task ${id}`);
  return r;
}

export const taskView = (db: OrgDb, id: string, now: number): TaskView => toView(taskRow(db, id), now);

/** get_task: one task, as list_tasks shows it. */
export const taskDetail = (db: OrgDb, id: string, now: number): TaskDetail => toDetail(taskRow(db, id), now);

/** list_my_leases: the caller's live leases, in the queues they may work in, longest held first. */
export function myLeases(db: OrgDb, call: OrgCall): ReplyOf<"list_my_leases"> {
  const held = heldBy(db, call.actor, call.now).filter((l) => allowsQueue(call.queues, l.queue)).sort((a, b) => a.issued_at - b.issued_at);
  return { leases: held.map((l) => ({ lease: grantFor(db, l), task: taskView(db, l.task_id, call.now) })) };
}

/** Where in the list a page begins, as the last one said: each order has places of its own. */
function placeOf(after: string, byDue: boolean): { due: number; id: string } {
  const dot = after.indexOf(".");
  if (byDue !== dot > 0) throw wrongPlace("after is from a list in another order: pass the last page's next with the filters it was listed by");
  return { due: Number(after.slice(0, Math.max(0, dot))), id: after.slice(dot + 1) };
}

/**
 * list_tasks: newest first (ids sort by creation), or with due_before the soonest due first, a page
 * at a time. Tags and due times have an index of their own, which the query is made to read in order.
 */
export function listTasks(db: OrgDb, call: OrgCall, i: InputOf<"list_tasks">): ReplyOf<"list_tasks"> {
  const where: string[] = [];
  const args: (string | number)[] = [];
  const filter = (sql: string, ...values: (string | number)[]) => {
    where.push(sql);
    args.push(...values);
  };
  if (i.state !== undefined) filter("state = ?", i.state);
  if (i.view !== undefined) filter(viewSql(i.view, call.now));
  if (i.queue !== undefined) filter("queue = ?", i.queue);
  if (call.outsider === true) filter("outsider = ?", memberOf(call.actor));
  if (i.reported_by !== undefined) filter("reported_by = ?", i.reported_by);
  const place = i.after === undefined ? null : placeOf(i.after, i.due_before !== undefined);
  let [from, order] = ["tasks", "id DESC"];
  if (i.due_before !== undefined) {
    [from, order] = ["tasks INDEXED BY tasks_due", "due, id"];
    filter("due < ?", Date.parse(i.due_before));
    if (i.tag !== undefined) filter("EXISTS (SELECT 1 FROM task_tags WHERE tag = ? AND task_id = id)", i.tag);
    if (place !== null) filter("(due, id) > (?, ?)", place.due, place.id);
  } else if (i.tag !== undefined) {
    [from, order] = ["task_tags CROSS JOIN tasks ON id = task_id", "task_id DESC"];
    filter("tag = ?", i.tag);
    if (place !== null) filter("task_id < ?", place.id);
  } else if (place !== null) filter("id < ?", place.id);
  const limit = i.limit ?? LIST_LIMITS.default;
  const rows = db.all<DetailRow>(`SELECT ${TASK_COLUMNS}, ${afterColumn("tasks")} FROM ${from} ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY ${order} LIMIT ?`, ...args, limit + 1);
  const { page, next } = pageOf(rows, limit, (last) => `${i.due_before === undefined ? "" : `${String(last.due)}.`}${last.id}`);
  return { tasks: page.map((r) => toDetail(r, call.now)), next };
}

export type LeaseRow = { id: string; task: string; title: string; worker: string; issued_at: number; heartbeat_at: number; expires_at: number };
/** Of leases as l, and their tasks as t. */
export const LEASE_COLUMNS = "l.id, l.task_id AS task, t.title, l.worker, l.issued_at, l.heartbeat_at, l.expires_at";
export const toLease = (l: LeaseRow): LeaseView => ({ ...l, issued_at: iso(l.issued_at), heartbeat_at: iso(l.heartbeat_at), expires_at: iso(l.expires_at) });

/** Leases as managers see them, longest held first. */
export function leaseViews(db: OrgDb, where = "", ...args: (string | number)[]): LeaseView[] {
  const rows = db.all<LeaseRow>(
    `SELECT ${LEASE_COLUMNS} FROM leases l JOIN tasks t ON t.id = l.task_id ${where} ORDER BY l.issued_at`,
    ...args,
  );
  return rows.map(toLease);
}

/** The last event but for heartbeats: 0 before the first. It reads back past every heartbeat since. */
export const lastChange = (db: OrgDb): number => db.one<{ seq: number }>("SELECT seq FROM events WHERE type <> ? ORDER BY seq DESC LIMIT 1", HEARTBEAT)?.seq ?? 0;
