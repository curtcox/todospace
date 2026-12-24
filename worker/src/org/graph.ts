// Tasks and their dependencies inside the organization (PLAN §5.2): the edges, and refusing cycles.
// Each task's count of what it waits for is kept here as edges change, and by state.ts as tasks do;
// worker/src/analysis/readiness.ts defines what it must equal, and a test compares the two. Tasks
// are added by adding.ts.
import type { TaskState } from "@todospace/spec";
import { findCycle, readiness, type Graph, type GraphWalk } from "../analysis/readiness.ts";
import { ApiError } from "../errors.ts";
import type { OrgCall, OrgDb } from "./db.ts";
import { markPrerequisites } from "./order.ts";
import { satisfied, stateIs, unsatisfied } from "./sets.ts";
import { updateTask } from "./state.ts";

/** In SQL, whether an id is that of a prerequisite still waited for: an unfinished task, or something outside that has not happened. */
const unmetSql = (id: string): string =>
  `(EXISTS (SELECT 1 FROM tasks p WHERE p.id = ${id} AND ${unsatisfied("p")}) OR EXISTS (SELECT 1 FROM externals x WHERE x.id = ${id} AND x.happened_at IS NULL))`;

/** In SQL, whether what an edge (e) waits for still holds its task up. */
const UNMET_EDGE = unmetSql("e.after_id");

/** Each open task, and what it still waits for: tasks, and things outside the organization. */
export const edgesWaited = (db: OrgDb): (readonly [string, string])[] =>
  db
    .all<{ id: string; after: string }>(
      `SELECT e.task_id AS id, e.after_id AS after FROM tasks t CROSS JOIN edges e ON e.task_id = t.id WHERE ${stateIs("open", "t")} AND t.unmet > 0 AND ${UNMET_EDGE}`,
    )
    .map((w) => [w.id, w.after] as const);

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

/** Whether there is a task with this id. */
export const isTask = (db: OrgDb, id: string): boolean => db.one("SELECT id FROM tasks WHERE id = ?", id) !== undefined;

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
      `UPDATE tasks SET unmet = (SELECT COUNT(*) FROM edges e WHERE e.task_id = tasks.id AND ${UNMET_EDGE}) WHERE id = ?`,
      id,
    );
  }
  // More is waiting for what they wait for.
  if (declared.length > 0 || added.some((t) => t.parent !== undefined)) markPrerequisites(db, added.map((t) => t.id));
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
    const waits = db.one<{ yes: number }>(`SELECT ${unmetSql("?1")} AS yes`, after)?.yes === 1;
    updateTask(db, call, id, {}, { unmet: !waits ? 0 : had ? -1 : 1 });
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
            (SELECT COUNT(*) FROM tasks c WHERE c.parent = t.id AND ${satisfied("c")}) AS finished_parts
     FROM tasks t`,
  );
  for (const r of rows) {
    if (r.unmet !== want.unmet[r.id]) problems.push(`${r.id}: unmet is ${r.unmet}, should be ${want.unmet[r.id] ?? "?"}`);
    if (r.open_parts !== r.parts - r.finished_parts) problems.push(`${r.id}: open_parts is ${r.open_parts}, should be ${r.parts - r.finished_parts}`);
  }
  for (const id of want.rollup) problems.push(`${id}: every part is finished, so it should be done`);
  return problems;
}
