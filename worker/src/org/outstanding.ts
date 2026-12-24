// get_outstanding (PLAN §4.1): what worker/src/analysis/outstanding.ts makes of the unfinished tasks,
// how many there are in each state, and who holds what.
import { HOUR_MS, TASK_STATES, type ExternalRef, type InputOf, type Outstanding, type TaskState } from "@todospace/spec";
import { openView } from "../analysis/readiness.ts";
import { summarize, type Unfinished } from "../analysis/outstanding.ts";
import type { OrgCall, OrgDb } from "./db.ts";
import { UNMET_EDGE } from "./graph.ts";
import { pausedNow } from "./pause.ts";
import { detectorPolicy } from "./policies.ts";
import { scopeSql, type InScope } from "./scope.ts";
import { UNFINISHED_STATES, stateIn, stateIs } from "./sets.ts";
import { leaseViews } from "./views.ts";
import { askedSince } from "./workers.ts";

type Row = Omit<Unfinished, "as" | "asked"> & { state: TaskState; unmet: number; not_before: number | null; asked: number };

/** Every unfinished task, for one outside what is asked about may hold up one within. */
const unfinishedTasks = (db: OrgDb, call: OrgCall, scope: InScope): Unfinished[] =>
  db
    .all<Row>(
      `SELECT id, state, parent, queue, needs, importance, created_at, unmet, not_before, est_p50_h AS p50, est_p90_h AS p90, ${scope.sql} AS asked FROM tasks WHERE ${stateIn(UNFINISHED_STATES)} ORDER BY id`,
      ...scope.args,
    )
    .map(({ state, unmet, not_before, asked, ...t }) => ({ ...t, asked: asked === 1, as: state === "open" ? openView(unmet, not_before, call.now) : state === "leased" ? state : "whole" }));

export function outstanding(db: OrgDb, call: OrgCall, input: InputOf<"get_outstanding">): Outstanding {
  const scope = scopeSql(db, input);
  const states = new Map(db.all<{ state: TaskState; n: number }>(`SELECT state, COUNT(*) AS n FROM tasks WHERE ${scope.sql} GROUP BY state`, ...scope.args).map((r) => [r.state, r.n]));
  const waits = db.all<{ id: string; after: string }>(
    `SELECT e.task_id AS id, e.after_id AS after FROM tasks t CROSS JOIN edges e ON e.task_id = t.id WHERE ${stateIs("open", "t")} AND t.unmet > 0 AND ${UNMET_EDGE}`,
  );
  const offers = askedSince(db, call.now - detectorPolicy(db).active_h * HOUR_MS).map((w) => w.offers);
  const { blockers, outside, ...summary } = summarize(unfinishedTasks(db, call, scope), waits.map((w) => [w.id, w.after] as const), offers, call.now);
  const held = scopeSql(db, input, "t");
  return {
    by_state: TASK_STATES.map((state) => ({ state, count: states.get(state) ?? 0 })),
    ...summary,
    blockers: blockers.map(({ id, ...b }) => {
      const task = db.one<{ title: string; state: TaskState }>("SELECT title, state FROM tasks WHERE id = ?", id);
      if (task === undefined) throw new Error(`no task ${id} to name`);
      return { task: id, ...task, ...b };
    }),
    blockers_external: outside.map(({ id, ...b }) => {
      const external = db.one<ExternalRef>("SELECT source, external_id AS id FROM externals WHERE id = ?", id);
      if (external === undefined) throw new Error(`nothing outside goes by ${id}`);
      return { id, external, ...b };
    }),
    leases: leaseViews(db, `WHERE ${held.sql}`, ...held.args),
    paused: pausedNow(db),
  };
}
