// get_flow (PLAN §4.1): what worker/src/analysis/flow.ts makes of the events that start and end a
// task's time unfinished, and of how attempts began and ended.
import { DAY_MS, FLOW_DAYS, capabilitiesOf, type Flow, type InputOf } from "@todospace/spec";
import { flowByDay, took, type FlowFacts } from "../analysis/flow.ts";
import { iso } from "../time.ts";
import type { OrgCall, OrgDb } from "./db.ts";
import { scopeSql } from "./scope.ts";
import { inFlow, outcomeIs, stateIn, UNFINISHED_STATES } from "./sets.ts";

/** How many of the latest tasks done say how long tasks take, and how many kinds of needs are told apart. */
const SHOWN = { done: 5000, needs: 50 } as const;

/** In SQL, the day a time is in. */
const dayOf = (at: string): string => `CAST(${at} / ${String(DAY_MS)} AS INTEGER)`;

export function getFlow(db: OrgDb, call: OrgCall, { days = FLOW_DAYS.default, ...asked }: InputOf<"get_flow">): Flow {
  const { sql, args } = scopeSql(db, asked);
  const last = Math.floor(call.now / DAY_MS);
  const first = last - days + 1;
  const from = first * DAY_MS;
  const done = `FROM attempts a INDEXED BY attempts_ended CROSS JOIN tasks ON tasks.id = a.task_id WHERE a.ended_at >= ? AND ${outcomeIs("done", "a")} AND ${sql}`;
  const facts: FlowFacts = {
    first,
    last,
    unfinished: db.one<{ n: number }>(`SELECT COUNT(*) AS n FROM tasks WHERE ${stateIn(UNFINISHED_STATES)} AND ${sql}`, ...args)?.n ?? 0,
    events: db.all<FlowFacts["events"][number]>(
      `SELECT ${dayOf("e.at")} AS day, e.type, COUNT(*) AS n FROM events e INDEXED BY events_flow CROSS JOIN tasks ON tasks.id = e.subject WHERE ${inFlow("e")} AND e.at >= ? AND ${sql} GROUP BY 1, 2`,
      from,
      ...args,
    ),
    attempts: db.all<FlowFacts["attempts"][number]>(
      `SELECT ${dayOf("a.started_at")} AS began, ${dayOf("a.ended_at")} AS ended, COUNT(*) AS n FROM attempts a CROSS JOIN tasks ON tasks.id = a.task_id WHERE (a.ended_at IS NULL OR a.ended_at >= ?) AND ${sql} GROUP BY 1, 2`,
      from,
      ...args,
    ),
  };
  const times = db.all<{ lead: number; cycle: number | null }>(
    `SELECT a.ended_at - tasks.created_at AS lead, a.ended_at - (SELECT MIN(started_at) FROM attempts f WHERE f.task_id = a.task_id AND NOT f.elsewhere) AS cycle ${done} ORDER BY a.ended_at DESC LIMIT ${String(SHOWN.done)}`,
    from,
    ...args,
  );
  return {
    from: iso(from),
    until: iso(call.now),
    days: flowByDay(facts).map(({ day, ...counts }) => ({ day: iso(day * DAY_MS).slice(0, 10), ...counts })),
    lead_h: took(times.map((t) => t.lead)),
    cycle_h: took(times.map((t) => t.cycle).filter((ms) => ms !== null)),
    by_needs: db
      .all<{ needs: string; done: number }>(`SELECT tasks.needs, COUNT(*) AS done ${done} GROUP BY 1`, from, ...args)
      .sort((a, b) => b.done - a.done || (a.needs < b.needs ? -1 : 1))
      .slice(0, SHOWN.needs)
      .map((r) => ({ needs: capabilitiesOf(r.needs), done: r.done })),
  };
}
