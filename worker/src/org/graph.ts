// Tasks and their dependencies inside the organization (PLAN §5.2): the edges, refusing cycles, and
// finishing a task, which updates every task waiting for it and rolls up its parent. Each task's
// unmet count is kept here; worker/src/analysis/readiness.ts defines what it must equal, and a test
// compares the two. Tasks are added by adding.ts.
import { SATISFIED_STATES, isSatisfied, type TaskState } from "@todospace/spec";
import { findCycle, readiness, type Graph, type GraphWalk } from "../analysis/readiness.ts";
import { ApiError } from "../errors.ts";
import type { OrgCall, OrgDb } from "./db.ts";
import { markPrerequisites } from "./order.ts";

/** SATISFIED_STATES in SQL. */
export const satisfiedList = SATISFIED_STATES.map((state) => `'${state}'`).join(", ");

/** In SQL, whether an id is that of a prerequisite still waited for: an unfinished task, or something outside that has not happened. */
const unmetSql = (id: string): string =>
  `(EXISTS (SELECT 1 FROM tasks p WHERE p.id = ${id} AND p.state NOT IN (${satisfiedList})) OR EXISTS (SELECT 1 FROM externals x WHERE x.id = ${id} AND x.happened_at IS NULL))`;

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

/** A call names a task there is not: the message says where. */
export const unknownTask = (message: string, ref: string): ApiError => new ApiError("not_found", message, { reason: "unknown_task", ref });

/** A part inherits everything its parent waits for, own or inherited (PLAN §5.2), and its parent waits for it. */
function joinParent(db: OrgDb, id: string, parent: string): void {
  db.run("INSERT OR IGNORE INTO edges (task_id, after_id, kind, via) SELECT ?, after_id, kind, COALESCE(via, ?) FROM edges WHERE task_id = ?", id, parent, parent);
  db.run("UPDATE tasks SET open_parts = open_parts + 1 WHERE id = ?", parent);
}

/** Put new tasks in the graph: their declared edges, those a part inherits, and the count of what each waits for. */
export function connect(db: OrgDb, added: readonly { id: string; parent: string | undefined }[], declared: readonly (readonly [string, string])[]): void {
  for (const [task, after] of declared) db.run("INSERT OR IGNORE INTO edges (task_id, after_id) VALUES (?, ?)", task, after);
  for (const { id, parent } of added) if (parent !== undefined) joinParent(db, id, parent);
  requireNoCycle(db, declared);
  for (const { id } of added) {
    db.run(
      `UPDATE tasks SET unmet = (SELECT COUNT(*) FROM edges e WHERE e.task_id = tasks.id AND ${unmetSql("e.after_id")}) WHERE id = ?`,
      id,
    );
  }
}

/** Everything waiting for this has one more unmet prerequisite, or one fewer. */
export function changeUnmet(db: OrgDb, call: OrgCall, id: string, by: 1 | -1): void {
  db.run("UPDATE tasks SET unmet = unmet + ?, updated_at = ?, version = version + 1 WHERE id IN (SELECT task_id FROM edges WHERE after_id = ?)", by, call.now, id);
}

/**
 * A task is finished (done or cancelled): everything waiting for it has one fewer unmet
 * prerequisite, and a decomposed parent whose parts are now all finished rolls up to done.
 */
export function finishTask(db: OrgDb, call: OrgCall, id: string, state: (typeof SATISFIED_STATES)[number], data: Record<string, unknown> = {}): void {
  db.run("UPDATE tasks SET state = ?, updated_at = ?, version = version + 1 WHERE id = ?", state, call.now, id);
  db.event(call, state === "done" ? "task.done" : "task.cancelled", id, data);
  changeUnmet(db, call, id, -1);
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
  changeUnmet(db, call, id, 1);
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
    db.run(`UPDATE tasks SET unmet = unmet + ${unmetSql("?1")} * ?2, updated_at = ?3, version = version + 1 WHERE id = ?4`, after, had ? -1 : 1, call.now, id);
  }
  for (const part of db.all<{ id: string }>("SELECT id FROM tasks WHERE parent = ?", id)) {
    if (edgeOf(db, part.id, after)?.via !== null) setEdge(db, call, part.id, after, inherited(id, edge));
  }
}

/** Make a task wait for another, or for something outside, its parts too (PLAN §5.2). Nothing changes if it was declared to already. */
export function addEdge(db: OrgDb, call: OrgCall, id: string, after: string): void {
  if (edgeOf(db, id, after)?.via === null) return;
  requireNoCycle(db, [[id, after]]);
  setEdge(db, call, id, after, { via: null });
  db.event(call, "edge.added", id, { after });
  markPrerequisites(db, [after]);
}

/** The task it is a part of. */
export const parentOf = (db: OrgDb, id: string): string | null => db.one<{ parent: string | null }>("SELECT parent FROM tasks WHERE id = ?", id)?.parent ?? null;

/** A task no longer waits for another, unless a task it is a part of does. */
export function removeEdge(db: OrgDb, call: OrgCall, id: string, after: string): void {
  const edge = edgeOf(db, id, after);
  if (edge === undefined) throw new ApiError("not_found", `${id} does not wait for ${after}`, { reason: "no_edge" });
  if (edge.via !== null) throw new ApiError("conflict", `${id} waits for ${after} as a part of ${edge.via}: remove it there`, { reason: "inherited", via: edge.via });
  const parent = parentOf(db, id);
  setEdge(db, call, id, after, parent === null ? undefined : inherited(parent, edgeOf(db, parent, after)));
  db.event(call, "edge.removed", id, { after });
  markPrerequisites(db, [after]);
}

/**
 * The graph as the analysis functions take it: declared edges only (they work out inheritance), but
 * for those to things outside that have happened. Those that have not are no task, so are unmet.
 */
export function snapshot(db: OrgDb): Graph {
  return {
    tasks: db.all<{ id: string; state: TaskState; parent: string | null; not_before: number | null }>("SELECT id, state, parent, not_before FROM tasks"),
    edges: db.all<{ task_id: string; after_id: string }>("SELECT task_id, after_id FROM edges WHERE via IS NULL AND after_id NOT IN (SELECT id FROM externals WHERE happened_at IS NOT NULL)").map((e) => [e.task_id, e.after_id] as const),
  };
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
  );
  for (const r of rows) {
    if (r.unmet !== want.unmet[r.id]) problems.push(`${r.id}: unmet is ${r.unmet}, should be ${want.unmet[r.id] ?? "?"}`);
    if (r.open_parts !== r.parts - r.finished_parts) problems.push(`${r.id}: open_parts is ${r.open_parts}, should be ${r.parts - r.finished_parts}`);
  }
  for (const id of want.rollup) problems.push(`${id}: every part is finished, so it should be done`);
  return problems;
}
