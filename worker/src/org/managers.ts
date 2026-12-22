// What a manager looks into (PLAN §4.3): the graph around one task, and one worker.
import type { InputOf, ReplyOf, TaskState } from "@todospace/spec";
import { openView } from "../analysis/readiness.ts";
import { iso, isoOrNull } from "../time.ts";
import type { OrgCall, OrgDb } from "./db.ts";
import { unknownTask } from "./graph.ts";
import { leaseViews } from "./views.ts";
import { findWorker } from "./workers.ts";

/** How much each answer holds. */
const SHOWN = { tasks: 200, steps: 2, attempts: 20 } as const;

type Node = { id: string; title: string; state: TaskState; queue: string; parent: string | null; unmet: number; not_before: number | null };
const findNode = (db: OrgDb, id: string): Node | undefined => db.one<Node>("SELECT id, title, state, queue, parent, unmet, not_before FROM tasks WHERE id = ?", id);
type Outside = { id: string; source: string; external_id: string; happened_at: number | null };

/** What is one step from a task: what it was said to wait for, what was said to wait for it, its parts, and the task it is a part of. */
function* besides(db: OrgDb, { id, parent }: Node): Iterable<string> {
  if (parent !== null) yield parent;
  // Read whole, since what is found is looked up between them; no more than could be shown.
  for (const query of ["SELECT after_id AS id FROM edges WHERE task_id = ? AND via IS NULL LIMIT ?", "SELECT id FROM tasks WHERE parent = ? LIMIT ?", "SELECT task_id AS id FROM edges WHERE after_id = ? AND via IS NULL LIMIT ?"]) {
    for (const row of db.all<{ id: string }>(query, id, SHOWN.tasks + 1)) yield row.id;
  }
}

type Around = { tasks: Map<string, Node>; externals: Map<string, Outside>; more: boolean };

/**
 * What is within some steps of a task, going outward, so the nearest are found when there are too
 * many. Things outside the organization are not gone through: what else waits for them has nothing
 * to do with this task.
 */
function nearest(db: OrgDb, start: Node, steps: number): Around {
  const found: Around = { tasks: new Map([[start.id, start]]), externals: new Map(), more: false };
  const { tasks, externals } = found;
  const reached = [{ task: start, step: 0 }];
  // Grows as it is gone through.
  for (const { task, step } of reached) {
    if (step === steps) break;
    for (const id of besides(db, task)) {
      if (tasks.has(id) || externals.has(id)) continue;
      if (tasks.size + externals.size === SHOWN.tasks) return { ...found, more: true };
      const node = findNode(db, id);
      if (node !== undefined) {
        tasks.set(id, node);
        reached.push({ task: node, step: step + 1 });
        continue;
      }
      const outside = db.one<Outside>("SELECT id, source, external_id, happened_at FROM externals WHERE id = ?", id);
      if (outside !== undefined) externals.set(id, outside);
    }
  }
  return found;
}

/** get_graph */
export function getGraph(db: OrgDb, call: OrgCall, { task, steps = SHOWN.steps }: InputOf<"get_graph">): ReplyOf<"get_graph"> {
  const start = findNode(db, task);
  if (start === undefined) throw unknownTask(`no task ${task}`, task);
  const { tasks, externals, more } = nearest(db, start, steps);
  const edges = [...tasks.keys()].flatMap((id) =>
    db
      .all<{ after: string }>("SELECT after_id AS after FROM edges WHERE task_id = ? AND via IS NULL", id)
      .filter(({ after }) => tasks.has(after) || externals.has(after))
      .map(({ after }) => ({ task: id, after })),
  );
  return {
    tasks: [...tasks.values()].map(({ not_before, ...t }) => ({ ...t, view: t.state === "open" ? openView(t.unmet, not_before, call.now) : null })),
    externals: [...externals.values()].map((x) => ({ id: x.id, external: { source: x.source, id: x.external_id }, happened_at: isoOrNull(x.happened_at) })),
    edges,
    more,
  };
}

/** get_worker */
export function getWorker(db: OrgDb, call: OrgCall, { worker }: InputOf<"get_worker">): ReplyOf<"get_worker"> {
  const view = findWorker(db, call, worker);
  // An attempt is a row for good, so the latest has the highest rowid, which the index on worker is in the order of.
  const recent = db.all<{ task: string; title: string; number: number; started_at: number; ended_at: number | null; outcome: ReplyOf<"get_worker">["recent"][number]["outcome"] }>(
    "SELECT a.task_id AS task, t.title, a.number, a.started_at, a.ended_at, a.outcome FROM attempts a CROSS JOIN tasks t ON t.id = a.task_id WHERE a.worker = ? ORDER BY a.rowid DESC LIMIT ?",
    worker,
    SHOWN.attempts,
  );
  return {
    ...view,
    leases: leaseViews(db, "WHERE l.worker = ? AND l.expires_at > ?", worker, call.now),
    recent: recent.map((a) => ({ ...a, started_at: iso(a.started_at), ended_at: isoOrNull(a.ended_at) })),
  };
}
