// The stored order of ready tasks (PLAN §5.1, §5.3): each one's key from worker/src/analysis/score.ts,
// and when it must be worked out again (rescore_at: 0 for now, null for never). Whatever changes a
// key marks its task; an ask first works out those that are marked or due, then reads in order.
import { DEFAULT_VALUE_CURVE, VALUE_CURVE_KINDS, isRecord, parseJson } from "@todospace/spec";
import { byBest, type Candidate, type Group, type ReadyTasks } from "../analysis/assign.ts";
import { scoreOf, type Score, type Scored } from "../analysis/score.ts";
import type { OrgDb } from "./db.ts";
import { scoringPolicy } from "./policies.ts";
import { READY, WORKABLE_STATES, startsBy, stateIn, stateIs } from "./sets.ts";

/** Tasks counted as waiting for one, and tasks marked at once: past this the order is near enough. */
export const REACH = 1000;

/** How many of a group an ask reads at first: most need only the best, and the next to see that it is. */
const FIRST_READ = 4;

export type OrderRow = { id: string; importance: number; value_curve_json: string; est_p50_h: number | null; created_at: number };
export const ORDER_COLUMNS = "id, importance, value_curve_json, est_p50_h, created_at";

/**
 * Walks of the graph join with CROSS JOIN, which SQLite takes as the order to read in: from the few
 * tasks found so far, never from every open task.
 *
 * Open tasks that wait for one, directly, through others, or for the decomposed task it is a part of.
 */
const waitingFor = (db: OrgDb, id: string): number =>
  db.one<{ n: number }>(
    `WITH RECURSIVE down (id) AS (
       SELECT ?
       UNION SELECT e.task_id FROM down CROSS JOIN edges e ON e.after_id = down.id
       UNION SELECT t.parent FROM down CROSS JOIN tasks t ON t.id = down.id WHERE t.parent IS NOT NULL
       LIMIT ${String(REACH)}
     )
     SELECT COUNT(*) AS n FROM down CROSS JOIN tasks t ON t.id = down.id WHERE t.id <> ? AND ${stateIs("open", "t")}`,
    id,
    id,
  )?.n ?? 0;

const time = (v: unknown): number | undefined => (typeof v === "string" ? Date.parse(v) : undefined);

/** What a task's score comes from, with so many waiting for it. */
export function scoredAs(r: OrderRow, waiting: number): Scored {
  const given = parseJson(r.value_curve_json);
  const times = isRecord(given) ? given : {};
  const curve: Scored["curve"] = { kind: VALUE_CURVE_KINDS.find((k) => k === times.kind) ?? DEFAULT_VALUE_CURVE.kind };
  for (const name of ["due", "start_by", "from", "until"] as const) {
    const at = time(times[name]);
    if (at !== undefined) curve[name] = at;
  }
  return { importance: r.importance, curve, est_p50_h: r.est_p50_h, created_at: r.created_at, waiting };
}
const scored = (db: OrgDb, r: OrderRow): Scored => scoredAs(r, waitingFor(db, r.id));

/** A task's score now. */
export function scoreNow(db: OrgDb, id: string, now: number): Score {
  const row = db.one<OrderRow>(`SELECT ${ORDER_COLUMNS} FROM tasks WHERE id = ?`, id);
  if (row === undefined) throw new Error(`no task ${id} to score`);
  return scoreOf(scored(db, row), scoringPolicy(db), now);
}

/** Mark tasks that are new, changed, cancelled or open again, and what they wait for: more or less is waiting for it now. */
export function markPrerequisites(db: OrgDb, changed: readonly string[]): void {
  db.run(
    `WITH RECURSIVE up (id) AS (
       SELECT value FROM json_each(?)
       UNION SELECT e.after_id FROM up CROSS JOIN edges e ON e.task_id = up.id
       UNION SELECT t.id FROM up CROSS JOIN tasks t ON t.parent = up.id
       LIMIT ${String(REACH + changed.length)}
     )
     UPDATE tasks SET rescore_at = 0 WHERE id IN (SELECT id FROM up)`,
    JSON.stringify(changed),
  );
}

/** Mark every task that may be given out, now or once it is open again: the policy is new. */
export function markAll(db: OrgDb): void {
  db.run(`UPDATE tasks SET rescore_at = 0 WHERE ${stateIn(WORKABLE_STATES)}`);
}

/** Work out the keys that are marked or due. */
function rescore(db: OrgDb, now: number): void {
  const due = db.all<OrderRow>(`SELECT ${ORDER_COLUMNS} FROM tasks INDEXED BY tasks_rescore WHERE ${READY} AND rescore_at <= ?`, now);
  if (!due.length) return;
  const policy = scoringPolicy(db);
  for (const r of due) {
    const { key, until } = scoreOf(scored(db, r), policy, now);
    db.run("UPDATE tasks SET score_key = ?, rescore_at = ? WHERE id = ?", key, until, r.id);
  }
}

/** The ready tasks, in order, as the choice of work reads them: only as far as it needs. */
export function readyTasks(db: OrgDb, now: number): ReadyTasks {
  rescore(db, now);
  return {
    // Two probes for each group at most, however many tasks are in it. (One for "(queue, needs) >"
    // would read all of the queue: SQLite seeks by the first column only.) No queue's name is empty.
    groups: () => {
      const first = (where: string, ...args: string[]) => db.one<Group>(`SELECT queue, needs FROM tasks INDEXED BY tasks_order WHERE ${READY} AND ${where} ORDER BY queue, needs LIMIT 1`, ...args);
      const after = ({ queue, needs }: Group) => first("queue = ? AND needs > ?", queue, needs) ?? first("queue > ?", queue);
      const found: Group[] = [];
      for (let g = first("queue > ?", ""); g !== undefined; g = after(g)) found.push(g);
      return found;
    },
    bestFirst: ({ queue, needs }) =>
      db.each<Candidate>(
        FIRST_READ,
        `SELECT id, score_key, created_at, est_p50_h, not_before, parent, origin FROM tasks INDEXED BY tasks_order
         WHERE ${READY} AND queue = ? AND needs = ? ORDER BY score_key DESC, created_at, id`,
        queue,
        needs,
      ),
  };
}

/** The ready tasks that ask something of whoever does them, whatever they need, in order. */
export function askingNow<T extends Record<string, SqlStorageValue>>(db: OrgDb, now: number, first: number, columns: string): Iterable<T> {
  rescore(db, now);
  return db.each<T>(first, `SELECT ${columns} FROM tasks INDEXED BY tasks_asking WHERE ${READY} AND asks_json IS NOT NULL AND ${startsBy("?")} ORDER BY score_key DESC, created_at, id`, now);
}

/** The ids of the first tasks that can be given out now, whatever they need, in order. */
export function firstReady(db: OrgDb, now: number, limit: number): string[] {
  const ready = readyTasks(db, now);
  const best = ready.groups().flatMap((group) => {
    const mine: Candidate[] = [];
    for (const c of ready.bestFirst(group)) {
      if (c.not_before === null || c.not_before <= now) mine.push(c);
      if (mine.length === limit) break;
    }
    return mine;
  });
  return best.sort(byBest).slice(0, limit).map((c) => c.id);
}
