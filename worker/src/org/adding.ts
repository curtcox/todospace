// Adding tasks to the organization (PLAN §3.3, §3.4): those reported, and the parts of one that is
// decomposed. What they wait for, and the counts of it, are graph.ts's.
import { DEFAULT_QUEUE, capabilitiesOf, defined, type Asks, type ExternalRef, type NewTaskInput, type PartInput, type SystemRule, type TaskState } from "@todospace/spec";
import { titleKey } from "../analysis/words.ts";
import { ApiError } from "../errors.ts";
import { newId } from "../ids.ts";
import { iso } from "../time.ts";
import { requireQueue, type OrgCall, type OrgDb } from "./db.ts";
import { columnsOf, requireSound, withDefaults } from "./fields.ts";
import { connect, isTask, unknownTask } from "./graph.ts";
import { requireDeclared } from "./queues.ts";
import { memberOf } from "./leases.ts";
import { externalId } from "./outside.ts";
import { UNFINISHED_STATES, stateIn } from "./sets.ts";
import { changeState, insertTask } from "./state.ts";
import { curveFrom, indexTask } from "./texts.ts";

/** A task to add, as report_needed and decomposition give it (PLAN §3.4). */
export interface NewTask {
  /** A local name, so other tasks in the same call can wait for it. */
  key?: string;
  title: string;
  body?: string;
  queue?: string;
  needs?: readonly string[];
  importance?: number;
  value_curve?: NewTaskInput["value_curve"];
  not_before?: number;
  every?: string;
  est?: { p50: number; p90?: number };
  /** Existing task ids, or keys of tasks in the same call. */
  after?: readonly string[];
  /** What it waits for outside the organization. */
  after_external?: readonly ExternalRef[];
  /** A decomposed task this is a part of. */
  parent?: string;
  related_to?: string;
  /** The rule by which the system adds it, about the task in related_to. */
  origin?: SystemRule;
  /** The repeating task that was done, which this is the next of, and who reported that. */
  follows?: { task: string; reported_by: string };
  /** Its reference outside todospace; the organization has at most one task for each. */
  external?: ExternalRef;
  tags?: readonly string[];
  /** What it asks whoever does it. */
  asks?: Asks;
}

/** A part of a decomposed task: keeps_urgency gives it the task's value curve. */
export type Part = NewTask & { keeps_urgency?: boolean };

/** A task as the wire gives it (spec NEW_TASK), with times as ms. */
export function newTaskFrom(t: NewTaskInput & Pick<PartInput, "keeps_urgency">): Part {
  const { not_before, ...rest } = t;
  return { ...rest, ...(not_before !== undefined ? { not_before: Date.parse(not_before) } : {}) };
}

/** A reported task with its id: the one it will have, or the one of the task that already has its external reference. */
export interface Reported {
  id: string;
  task: NewTask;
  existing: boolean;
  state: TaskState;
}

/** The task with this external reference. */
const withReference = (db: OrgDb, { source, id }: ExternalRef): { id: string; state: TaskState } | undefined =>
  db.one<{ id: string; state: TaskState }>("SELECT id, state FROM tasks WHERE external_source = ? AND external_id = ?", source, id);

/** Ids for the tasks, in order, refusing a key or an external reference used twice. */
function identify(db: OrgDb, call: OrgCall, tasks: readonly NewTask[], field: string): { rows: Reported[]; byKey: ReadonlyMap<string, string> } {
  const byKey = new Map<string, string>();
  const references = new Set<string>();
  const rows = tasks.map((task, i) => {
    const { external } = task;
    if (external !== undefined) {
      const reference = JSON.stringify([external.source, external.id]);
      if (references.has(reference)) throw new ApiError("validation_failed", `${field}[${i}].external: an earlier task in this call has the same reference`, { reason: "duplicate_reference", external });
      references.add(reference);
    }
    const known = external && withReference(db, external);
    const id = known?.id ?? newId("task", call.now);
    if (task.key !== undefined) {
      if (byKey.has(task.key)) throw new ApiError("validation_failed", `the key ${task.key} is used twice`, { reason: "duplicate_key", key: task.key });
      byKey.set(task.key, id);
    }
    return { id, task, existing: known !== undefined, state: known?.state ?? newStateOf(call) };
  });
  return { rows, byKey };
}

/** Parts go only under a decomposed task. Answers its queue. */
function requireDecomposed(db: OrgDb, parent: string): string {
  const row = db.one<{ state: TaskState; queue: string }>("SELECT state, queue FROM tasks WHERE id = ?", parent);
  if (row === undefined) throw unknownTask(`parent: no task ${parent}`, parent);
  if (row.state !== "decomposed") throw new ApiError("conflict", `parts go under a decomposed task; ${parent} is ${row.state}`, { reason: "parent_not_decomposed" });
  return row.queue;
}

/** What a new task is: open, unless its reporter is no member. Then an owner is to accept it first (PLAN §2.5). */
const newStateOf = (call: OrgCall) => (call.outsider === true ? "reported" : "open") satisfies TaskState;

/** One task's row, its unmet count still to be worked out. */
function insertRow(db: OrgDb, call: OrgCall, { id, task: t }: Reported): void {
  insertTask(db, call, id, {
    ...columnsOf(withDefaults(t)),
    parent: t.parent ?? null,
    related_to: t.related_to ?? null,
    origin: t.origin ?? null,
    starts: t.not_before ?? null,
    reported_by: t.follows?.reported_by ?? call.actor,
    outsider: call.outsider === true ? memberOf(call.actor) : null,
    external_source: t.external?.source ?? null,
    external_id: t.external?.id ?? null,
  }, newStateOf(call));
  indexTask(db, id, t);
}

/** An unfinished task from before this one whose title has the same words, if there is one (PLAN §5.9). */
export const possibleDuplicate = (db: OrgDb, id: string, title: string): string | null =>
  db.one<{ id: string }>(`SELECT id FROM tasks WHERE title_key = ? AND id < ? AND ${stateIn(UNFINISHED_STATES)} ORDER BY id LIMIT 1`, titleKey(title), id)?.id ?? null;

/**
 * Insert tasks, all open, in queues the caller may report to, with their edges. One whose external
 * reference the organization has already is not inserted, and changes nothing on the task that has
 * it, which its key then names. Returns each task's id, in order. A refusal names a task by the
 * input field it came in.
 */
export function reportTasks(db: OrgDb, call: OrgCall, tasks: readonly NewTask[], field = "tasks"): Reported[] {
  for (const t of tasks) requireQueue(call, t.queue ?? DEFAULT_QUEUE);
  const { rows: reported, byKey } = identify(db, call, tasks, field);
  const rows = reported.filter((r) => !r.existing);
  db.countNewTasks(rows.length, call.now);
  const resolve = (ref: string, at: string): string => {
    const id = byKey.get(ref) ?? (isTask(db, ref) ? ref : undefined);
    if (id === undefined) throw unknownTask(`${at}: no task or key ${ref}`, ref);
    return id;
  };

  const declared: (readonly [string, string])[] = [];
  reported.forEach((row, i) => {
    if (row.existing) return;
    requireSound(row.task, `${field}[${i}].`);
    const { origin, follows, parent, queue = DEFAULT_QUEUE } = row.task;
    const whole = parent === undefined ? undefined : requireDecomposed(db, parent);
    // What the system adds goes where the task it is about, or follows, is.
    requireDeclared(db, queue, origin === undefined && follows === undefined ? whole : queue);
    if (row.task.related_to !== undefined) resolve(row.task.related_to, `${field}[${i}].related_to`);
    insertRow(db, call, row);
    for (const ref of row.task.after ?? []) declared.push([row.id, resolve(ref, `${field}[${i}].after`)]);
    for (const ref of row.task.after_external ?? []) declared.push([row.id, externalId(db, call, ref)]);
  });

  connect(db, rows.map(({ id, task }) => ({ id, parent: task.parent })), declared);
  for (const { id, task } of rows) {
    db.event(call, "task.reported", id, { ...defined({ key: task.key, parent: task.parent }), ...(task.origin !== undefined ? { rule: task.origin, about: task.related_to } : {}), ...(task.follows !== undefined ? { follows: task.follows.task } : {}) });
  }
  return reported;
}

/** Insert tasks that must all be new. Returns each one's id, in order. */
export function insertTasks(db: OrgDb, call: OrgCall, tasks: readonly NewTask[], field?: string): string[] {
  return reportTasks(db, call, tasks, field).map(({ id, task: { external }, existing }) => {
    if (existing) throw new ApiError("conflict", `${id} already has the external reference ${external?.id ?? ""}`, { reason: "reference_taken", task: id, external });
    return id;
  });
}

/**
 * A task's work moves into its parts (PLAN §3.3): it becomes decomposed and waits for them. Each
 * part takes the task's queue, needs and importance unless it gives its own. A deadline is often why
 * a task is split, into what must be done by then and what can wait, so a part is as urgent as the
 * task only when it says so. needs, if given, is what they need instead of what the task does.
 */
export function decompose(db: OrgDb, call: OrgCall, id: string, parts: readonly Part[], needs?: readonly string[]): string[] {
  if (parts.length === 0) throw new ApiError("validation_failed", "a decomposition needs at least one part", { reason: "no_parts" });
  const from = db.one<{ queue: string; needs: string; importance: number; value_curve_json: string; created_at: number }>("SELECT queue, needs, importance, value_curve_json, created_at FROM tasks WHERE id = ?", id);
  if (from === undefined) throw new ApiError("not_found", `no task ${id}`);
  const inherited = { queue: from.queue, needs: needs ?? capabilitiesOf(from.needs), importance: from.importance };
  const curve = curveFrom(from.value_curve_json);
  // A decay that began when the task was reported goes on from then.
  const urgency = { value_curve: curve.kind === "decay" ? { start_by: iso(from.created_at), ...curve } : curve };
  changeState(db, call, id, "decomposed", { data: { parts: parts.length } });
  return insertTasks(db, call, parts.map(({ keeps_urgency, ...p }) => ({ ...inherited, ...(keeps_urgency ? urgency : {}), ...p, parent: id })), "parts");
}
