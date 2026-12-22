// Tasks and their dependencies inside the organization (PLAN §5.2): inserting tasks with their
// edges, refusing cycles, and finishing a task, which updates every task waiting for it and rolls
// up its parent. Each task's unmet count is kept here; worker/src/analysis/readiness.ts defines
// what it must equal, and a test compares the two.
import { DEFAULT_QUEUE, SATISFIED_STATES, capabilitiesOf, isSatisfied, type ExternalRef, type NewTaskInput, type PartInput, type TaskState } from "@todospace/spec";
import { findCycle, readiness, type Graph, type GraphWalk } from "../analysis/readiness.ts";
import { iso } from "../time.ts";
import { titleKey } from "../analysis/words.ts";
import { ApiError } from "../errors.ts";
import { requireQueue, type OrgCall, type OrgDb } from "./db.ts";
import { newId } from "../ids.ts";
import { markPrerequisites } from "./order.ts";
import { columnsOf, requireSound, withDefaults } from "./fields.ts";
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
  est?: { p50: number; p90?: number };
  /** Existing task ids, or keys of tasks in the same call. */
  after?: readonly string[];
  /** A decomposed task this is a part of. */
  parent?: string;
  related_to?: string;
  /** Its reference outside todospace; the organization has at most one task for each. */
  external?: ExternalRef;
  tags?: readonly string[];
}

/** A part of a decomposed task: keeps_urgency gives it the task's value curve. */
export type Part = NewTask & { keeps_urgency?: boolean };

/** A task as the wire gives it (spec NEW_TASK), with times as ms. */
export function newTaskFrom(t: NewTaskInput & Pick<PartInput, "keeps_urgency">): Part {
  const { not_before, ...rest } = t;
  return { ...rest, ...(not_before !== undefined ? { not_before: Date.parse(not_before) } : {}) };
}

const satisfiedList = SATISFIED_STATES.map(() => "?").join(", ");

/** The graph as the cycle search walks it, read from the tables (edges include inherited ones). */
function storedWalk(db: OrgDb): GraphWalk {
  const parts = (id: string) => db.all<{ id: string }>("SELECT id FROM tasks WHERE parent = ?", id).map((r) => r.id);
  return {
    waitsFor: (id) => [...db.all<{ after_id: string }>("SELECT after_id FROM edges WHERE task_id = ?", id).map((r) => r.after_id), ...parts(id)],
    parts,
  };
}

/** Refuse dependencies that would make a task wait for itself. */
function requireNoCycle(db: OrgDb, declared: readonly (readonly [string, string])[]): void {
  const cycle = findCycle(declared, storedWalk(db));
  if (cycle) throw new ApiError("conflict", `these dependencies would make a task wait for itself: ${cycle.join(" → ")}`, { reason: "cycle", cycle });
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
    return { id, task, existing: known !== undefined, state: known?.state ?? "open" };
  });
  return { rows, byKey };
}

/** A call names a task there is not: the message says where. */
export const unknownTask = (message: string, ref: string): ApiError => new ApiError("not_found", message, { reason: "unknown_task", ref });

/** Parts go only under a decomposed task. */
function requireDecomposed(db: OrgDb, parent: string): void {
  const row = db.one<{ state: TaskState }>("SELECT state FROM tasks WHERE id = ?", parent);
  if (row === undefined) throw unknownTask(`parent: no task ${parent}`, parent);
  if (row.state !== "decomposed") throw new ApiError("conflict", `parts go under a decomposed task; ${parent} is ${row.state}`, { reason: "parent_not_decomposed" });
}

/** One task's row, open, its unmet count still to be worked out. */
function insertRow(db: OrgDb, call: OrgCall, { id, task: t }: Reported): void {
  const row = {
    id,
    state: "open" satisfies TaskState,
    ...columnsOf(withDefaults(t)),
    parent: t.parent ?? null,
    related_to: t.related_to ?? null,
    reported_by: call.actor,
    created_at: call.now,
    updated_at: call.now,
    external_source: t.external?.source ?? null,
    external_id: t.external?.id ?? null,
  };
  db.run(`INSERT INTO tasks (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row).map(() => "?").join(", ")})`, ...Object.values(row));
  indexTask(db, id, t);
}

/** An unfinished task from before this one whose title has the same words, if there is one (PLAN §5.9). */
export const possibleDuplicate = (db: OrgDb, id: string, title: string): string | null =>
  db.one<{ id: string }>("SELECT id FROM tasks WHERE title_key = ? AND id < ? AND state IN ('reported', 'open', 'leased', 'decomposed') ORDER BY id LIMIT 1", titleKey(title), id)?.id ?? null;

/** A part inherits everything its parent waits for, own or inherited (PLAN §5.2), and its parent waits for it. */
function joinParent(db: OrgDb, id: string, parent: string): void {
  db.run("INSERT OR IGNORE INTO edges (task_id, after_id, kind, via) SELECT ?, after_id, kind, COALESCE(via, ?) FROM edges WHERE task_id = ?", id, parent, parent);
  db.run("UPDATE tasks SET open_parts = open_parts + 1 WHERE id = ?", parent);
}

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
    const id = byKey.get(ref) ?? db.one<{ id: string }>("SELECT id FROM tasks WHERE id = ?", ref)?.id;
    if (id === undefined) throw unknownTask(`${at}: no task or key ${ref}`, ref);
    return id;
  };

  const declared: (readonly [string, string])[] = [];
  reported.forEach((row, i) => {
    if (row.existing) return;
    requireSound(row.task, `${field}[${i}].`);
    if (row.task.parent !== undefined) requireDecomposed(db, row.task.parent);
    if (row.task.related_to !== undefined) resolve(row.task.related_to, `${field}[${i}].related_to`);
    insertRow(db, call, row);
    for (const ref of row.task.after ?? []) declared.push([row.id, resolve(ref, `${field}[${i}].after`)]);
  });

  for (const [task, after] of declared) db.run("INSERT OR IGNORE INTO edges (task_id, after_id) VALUES (?, ?)", task, after);
  for (const { id, task } of rows) if (task.parent !== undefined) joinParent(db, id, task.parent);

  requireNoCycle(db, declared);

  for (const { id, task } of rows) {
    db.run(
      `UPDATE tasks SET unmet = (SELECT COUNT(*) FROM edges e JOIN tasks p ON p.id = e.after_id
                                 WHERE e.task_id = tasks.id AND p.state NOT IN (${satisfiedList}))
       WHERE id = ?`,
      ...SATISFIED_STATES,
      id,
    );
    db.event(call, "task.reported", id, { ...(task.key !== undefined ? { key: task.key } : {}), ...(task.parent !== undefined ? { parent: task.parent } : {}) });
  }
  const ids = rows.map((r) => r.id);
  if (rows.some((r) => r.task.parent !== undefined) || declared.length) markPrerequisites(db, ids);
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
 * A task is finished (done or cancelled): everything waiting for it has one fewer unmet
 * prerequisite, and a decomposed parent whose parts are now all finished rolls up to done.
 */
export function finishTask(db: OrgDb, call: OrgCall, id: string, state: (typeof SATISFIED_STATES)[number], data: Record<string, unknown> = {}): void {
  db.run("UPDATE tasks SET state = ?, updated_at = ?, version = version + 1 WHERE id = ?", state, call.now, id);
  db.event(call, state === "done" ? "task.done" : "task.cancelled", id, data);
  db.run("UPDATE tasks SET unmet = unmet - 1, updated_at = ?, version = version + 1 WHERE id IN (SELECT task_id FROM edges WHERE after_id = ?)", call.now, id);
  const parent = db.one<{ id: string; state: TaskState; open_parts: number }>(
    "SELECT p.id, p.state, p.open_parts FROM tasks t JOIN tasks p ON p.id = t.parent WHERE t.id = ?",
    id,
  );
  if (parent === undefined) return;
  db.run("UPDATE tasks SET open_parts = open_parts - 1 WHERE id = ?", parent.id);
  if (parent.state === "decomposed" && parent.open_parts === 1) finishTask(db, call, parent.id, "done", { rollup: true });
}

/**
 * A finished task is not, after all: what waits for it has one more unmet prerequisite, and the
 * tasks it is a part of, if they finished, are decomposed again. Answers those that changed.
 */
export function unfinishTask(db: OrgDb, call: OrgCall, id: string, state: "open" | "decomposed", data: Record<string, unknown> = {}): string[] {
  db.run("UPDATE tasks SET state = ?, updated_at = ?, version = version + 1 WHERE id = ?", state, call.now, id);
  db.event(call, "task.reopened", id, data);
  db.run("UPDATE tasks SET unmet = unmet + 1, updated_at = ?, version = version + 1 WHERE id IN (SELECT task_id FROM edges WHERE after_id = ?)", call.now, id);
  const parent = db.one<{ id: string; state: TaskState }>("SELECT p.id, p.state FROM tasks t JOIN tasks p ON p.id = t.parent WHERE t.id = ?", id);
  if (parent === undefined) return [id];
  db.run("UPDATE tasks SET open_parts = open_parts + 1 WHERE id = ?", parent.id);
  return [id, ...(isSatisfied(parent.state) ? unfinishTask(db, call, parent.id, "decomposed", { part: id }) : [])];
}

type Edge = { via: string | null };
const edgeOf = (db: OrgDb, id: string, after: string): Edge | undefined => db.one<Edge>("SELECT via FROM edges WHERE task_id = ? AND after_id = ?", id, after);
/** What a part of the task inherits of its edge. */
const inherited = (id: string, edge: Edge | undefined): Edge | undefined => edge && { via: edge.via ?? id };

/** Give a task this edge, or none, with its count of what it waits for; and so its parts, but for those that declare it themselves. */
function setEdge(db: OrgDb, call: OrgCall, id: string, after: string, edge: Edge | undefined): void {
  const had = edgeOf(db, id, after) !== undefined;
  if (edge === undefined) db.run("DELETE FROM edges WHERE task_id = ? AND after_id = ?", id, after);
  else db.run("INSERT INTO edges (task_id, after_id, via) VALUES (?, ?, ?) ON CONFLICT (task_id, after_id) DO UPDATE SET via = excluded.via", id, after, edge.via);
  if (had !== (edge !== undefined)) {
    db.run(`UPDATE tasks SET unmet = unmet + (SELECT COUNT(*) FROM tasks p WHERE p.id = ? AND p.state NOT IN (${satisfiedList})) * ?, updated_at = ?, version = version + 1 WHERE id = ?`, after, ...SATISFIED_STATES, had ? -1 : 1, call.now, id);
  }
  for (const part of db.all<{ id: string }>("SELECT id FROM tasks WHERE parent = ?", id)) {
    if (edgeOf(db, part.id, after)?.via !== null) setEdge(db, call, part.id, after, inherited(id, edge));
  }
}

/** Make a task wait for another, its parts too (PLAN §5.2). Nothing changes if it was declared to already. */
export function addEdge(db: OrgDb, call: OrgCall, id: string, after: string): void {
  if (edgeOf(db, id, after)?.via === null) return;
  requireNoCycle(db, [[id, after]]);
  setEdge(db, call, id, after, { via: null });
  db.event(call, "edge.added", id, { after });
  markPrerequisites(db, [after]);
}

/** A task no longer waits for another, unless a task it is a part of does. */
export function removeEdge(db: OrgDb, call: OrgCall, id: string, after: string): void {
  const edge = edgeOf(db, id, after);
  if (edge === undefined) throw new ApiError("not_found", `${id} does not wait for ${after}`, { reason: "no_edge" });
  if (edge.via !== null) throw new ApiError("conflict", `${id} waits for ${after} as a part of ${edge.via}: remove it there`, { reason: "inherited", via: edge.via });
  const parent = db.one<{ parent: string | null }>("SELECT parent FROM tasks WHERE id = ?", id)?.parent ?? null;
  setEdge(db, call, id, after, parent === null ? undefined : inherited(parent, edgeOf(db, parent, after)));
  db.event(call, "edge.removed", id, { after });
  markPrerequisites(db, [after]);
}

/** The graph as the analysis functions take it: declared edges only (they work out inheritance). */
export function snapshot(db: OrgDb): Graph {
  return {
    tasks: db.all<{ id: string; state: TaskState; parent: string | null; not_before: number | null }>("SELECT id, state, parent, not_before FROM tasks"),
    edges: db.all<{ task_id: string; after_id: string }>("SELECT task_id, after_id FROM edges WHERE via IS NULL").map((e) => [e.task_id, e.after_id] as const),
  };
}

/**
 * A task's work moves into its parts (PLAN §3.3): it becomes decomposed and waits for them. Each
 * part takes the task's queue, needs and importance unless it gives its own. A deadline is often why
 * a task is split, into what must be done by then and what can wait, so a part is as urgent as the
 * task only when it says so.
 */
export function decompose(db: OrgDb, call: OrgCall, id: string, parts: readonly Part[]): string[] {
  if (parts.length === 0) throw new ApiError("validation_failed", "a decomposition needs at least one part", { reason: "no_parts" });
  const from = db.one<{ queue: string; needs: string; importance: number; value_curve_json: string; created_at: number }>("SELECT queue, needs, importance, value_curve_json, created_at FROM tasks WHERE id = ?", id);
  if (from === undefined) throw new ApiError("not_found", `no task ${id}`);
  const inherited = { queue: from.queue, needs: capabilitiesOf(from.needs), importance: from.importance };
  const curve = curveFrom(from.value_curve_json);
  // A decay that began when the task was reported goes on from then.
  const urgency = { value_curve: curve.kind === "decay" ? { start_by: iso(from.created_at), ...curve } : curve };
  db.run("UPDATE tasks SET state = 'decomposed', updated_at = ?, version = version + 1 WHERE id = ?", call.now, id);
  db.event(call, "task.decomposed", id, { parts: parts.length });
  return insertTasks(db, call, parts.map(({ keeps_urgency, ...p }) => ({ ...inherited, ...(keeps_urgency ? urgency : {}), ...p, parent: id })), "parts");
}

/**
 * The full graph check: every stored count equals what the analysis
 * functions derive from a snapshot, and nothing that should have rolled up is waiting. Returns
 * the differences; none means the incremental updates kept up. Tests run it; ^cronly is to run it
 * nightly (PLAN §5.0).
 */
export function checkGraph(db: OrgDb, now: number): string[] {
  const want = readiness(snapshot(db), now);
  const problems: string[] = [];
  const rows = db.all<{ id: string; unmet: number; open_parts: number; finished_parts: number; parts: number }>(
    `SELECT t.id, t.unmet, t.open_parts,
            (SELECT COUNT(*) FROM tasks c WHERE c.parent = t.id) AS parts,
            (SELECT COUNT(*) FROM tasks c WHERE c.parent = t.id AND c.state IN (${satisfiedList})) AS finished_parts
     FROM tasks t`,
    ...SATISFIED_STATES,
  );
  for (const r of rows) {
    if (r.unmet !== want.unmet[r.id]) problems.push(`${r.id}: unmet is ${r.unmet}, should be ${want.unmet[r.id] ?? "?"}`);
    if (r.open_parts !== r.parts - r.finished_parts) problems.push(`${r.id}: open_parts is ${r.open_parts}, should be ${r.parts - r.finished_parts}`);
  }
  for (const id of want.rollup) problems.push(`${id}: every part is finished, so it should be done`);
  return problems;
}
