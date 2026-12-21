// Readiness (PLAN §5.2), as pure functions of a snapshot, checked against spec/vectors/readiness.json.
// The OrgDO keeps the same counts incrementally (worker/src/org/graph.ts); a test compares the two.
//
// - A task waits for its own prerequisites and for its ancestors' (parts inherit their parent's
//   dependencies, as in Tasklines).
// - A prerequisite is satisfied when it is done or cancelled. A decomposed task is not: it rolls up
//   to done when every part is finished.
// - An open task is blocked while anything it waits for is unsatisfied, later while its start date
//   is ahead, and ready otherwise.
import { isSatisfied, type OpenView, type TaskState } from "@todospace/spec";

interface GraphTask {
  id: string;
  state: TaskState;
  parent?: string | null;
  not_before?: number | null;
}

/** A snapshot: tasks, and edges as [task, the task it waits for]. */
export interface Graph {
  tasks: readonly GraphTask[];
  edges: readonly (readonly [string, string])[];
}

export interface Readiness {
  /** Unsatisfied prerequisites of every task, own and inherited, each counted once. */
  unmet: Record<string, number>;
  /** The view of each open task. */
  views: Record<string, OpenView>;
  /** Decomposed tasks whose parts are all finished: they should become done. */
  rollup: string[];
}

function index(g: Graph) {
  const byId = new Map(g.tasks.map((t) => [t.id, t]));
  const after = new Map<string, string[]>();
  for (const [task, prereq] of g.edges) after.set(task, [...(after.get(task) ?? []), prereq]);
  const children = new Map<string, string[]>();
  for (const t of g.tasks) if (t.parent) children.set(t.parent, [...(children.get(t.parent) ?? []), t.id]);
  return { byId, after, children };
}

/** Everything a task waits for: its own prerequisites, and each ancestor's. */
function prerequisites(id: string, ix: ReturnType<typeof index>): Set<string> {
  const all = new Set<string>();
  const seen = new Set<string>();
  let at: string | null | undefined = id;
  while (at && !seen.has(at)) {
    seen.add(at);
    for (const p of ix.after.get(at) ?? []) all.add(p);
    at = ix.byId.get(at)?.parent;
  }
  return all;
}

/** Which view an open task is in, from its unmet prerequisites and its start date (ms). */
export const openView = (unmet: number, notBefore: number | null | undefined, now: number): OpenView => (unmet > 0 ? "blocked" : (notBefore ?? 0) > now ? "later" : "ready");

export function readiness(g: Graph, now: number): Readiness {
  const ix = index(g);
  const satisfied = (id: string) => {
    const t = ix.byId.get(id);
    return t !== undefined && isSatisfied(t.state);
  };
  const unmet: Record<string, number> = {};
  const views: Record<string, OpenView> = {};
  for (const t of g.tasks) {
    const count = [...prerequisites(t.id, ix)].filter((p) => !satisfied(p)).length;
    unmet[t.id] = count;
    if (t.state !== "open") continue;
    views[t.id] = openView(count, t.not_before, now);
  }
  const rollup = g.tasks.filter((t) => t.state === "decomposed" && (ix.children.get(t.id) ?? []).every(satisfied)).map((t) => t.id);
  return { unmet, views, rollup };
}

/**
 * The graph as the cycle search walks it. waitsFor is one step: a task's prerequisites, its
 * ancestors' (which it inherits), and, for a decomposed task, its parts (it finishes only when they
 * do). A cycle in that relation can never finish.
 */
export interface GraphWalk {
  waitsFor(id: string): Iterable<string>;
  parts(id: string): Iterable<string>;
}

export function walk(g: Graph): GraphWalk {
  const ix = index(g);
  return {
    waitsFor: (id) => [...prerequisites(id, ix), ...(ix.children.get(id) ?? [])],
    parts: (id) => ix.children.get(id) ?? [],
  };
}

/**
 * Would adding these edges ([task, prerequisite]) make something wait for itself? Returns the
 * cycle as a path from a task back to it, or null. An edge added to a task is inherited by its
 * parts, so each part is searched from too. The search starts at the new edges, so it only visits
 * what they can reach (PLAN §5.2: limited to the affected component).
 */
export function findCycle(added: readonly (readonly [string, string])[], g: GraphWalk): string[] | null {
  const descendants = (id: string): string[] => [id, ...[...g.parts(id)].flatMap(descendants)];
  const edges = added.flatMap(([task, prereq]) => descendants(task).map((d) => [d, prereq] as const));
  const extra = new Map<string, string[]>();
  for (const [task, prereq] of edges) extra.set(task, [...(extra.get(task) ?? []), prereq]);
  const next = (id: string) => [...g.waitsFor(id), ...(extra.get(id) ?? [])];
  for (const [task, prereq] of edges) {
    if (prereq === task) return [task, task];
    // Depth-first from the prerequisite, looking for the task; prev remembers how each was reached.
    const prev = new Map<string, string | null>([[prereq, null]]);
    const stack = [prereq];
    for (let at = stack.pop(); at !== undefined; at = stack.pop()) {
      for (const n of next(at)) {
        if (prev.has(n)) continue;
        prev.set(n, at);
        if (n === task) {
          const back: string[] = [];
          for (let p: string | null | undefined = task; p !== null && p !== undefined; p = prev.get(p)) back.push(p);
          return [task, ...back.reverse()];
        }
        stack.push(n);
      }
    }
  }
  return null;
}
