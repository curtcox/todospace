// forecast (PLAN §4.2): what worker/src/analysis/forecast.ts makes of the unfinished tasks, in the
// order they would be given out, of who is about, and of how attempts went lately.
import { capabilitiesOf, HOUR_MS, type ForecastNote, type ForecastReply, type InputOf, type TaskState } from "@todospace/spec";
import { offeredBy } from "../analysis/capabilities.ts";
import { forecast } from "../analysis/forecast.ts";
import { waitingFor, type ForecastFacts, type ForecastTask, type PastAttempt } from "../analysis/forecast/facts.ts";
import { ENOUGH } from "../analysis/forecast/learn.ts";
import { scoreOf } from "../analysis/score.ts";
import { ApiError } from "../errors.ts";
import { iso, isoOrNull } from "../time.ts";
import type { OrgCall, OrgDb } from "./db.ts";
import { edgesWaited } from "./graph.ts";
import { ORDER_COLUMNS, REACH, scoredAs, type OrderRow } from "./order.ts";
import { pausedNow } from "./pause.ts";
import { detectorPolicy, scoringPolicy, wipPolicy } from "./policies.ts";
import { scopeSql, type InScope } from "./scope.ts";
import { ACCEPTED_STATES, BAD_ENDS, outcomeIn, stateIn } from "./sets.ts";
import { taskNamed } from "./views.ts";
import { askedSince } from "./workers.ts";

/** How many of the latest attempts are learnt from. */
const PAST = 500;
/** Past this many unfinished tasks it would hold up everyone else for too long. */
const MOST_TASKS = 10_000;
/** How many changes to come of a task's place in the order are looked at: a deadline has no more. */
const MOVES = 6;
/** How many kinds of needs that nobody offers are told apart. */
const NEEDS_TOLD = 10;

type Row = OrderRow & { state: TaskState; parent: string | null; queue: string; needs: string; not_before: number | null; est_p90_h: number | null; due: number | null; asked: number; worker: string | null; since: number | null };

const tenth = (h: number): number => Math.round(h * 10) / 10;
const tasksText = (n: number): string => `${String(n)} task${n === 1 ? "" : "s"}`;

/** What a forecast goes by, for the unfinished tasks that asked, in SQL, picks out; null if there are too many. */
function factsFor(db: OrgDb, now: number, asked: InScope): ForecastFacts | null {
  // Those alike in all else are taken in the order they were reported in.
  const found = db.all<Row>(
    `SELECT ${ORDER_COLUMNS}, state, parent, queue, needs, not_before, est_p90_h, due, ${asked.sql} AS asked, worker, since FROM tasks LEFT JOIN (SELECT task_id, worker, issued_at AS since FROM leases) l ON l.task_id = tasks.id WHERE ${stateIn(ACCEPTED_STATES)} LIMIT ${String(MOST_TASKS + 1)}`,
    ...asked.args,
  );
  if (found.length > MOST_TASKS) return null;
  const rows = found.sort((a, b) => (a.id < b.id ? -1 : 1));
  const waits = edgesWaited(db);
  const policy = scoringPolicy(db);
  const shapes = rows.map((r) => ({ id: r.id, parent: r.parent, as: r.state === "open" || r.state === "leased" ? r.state : ("whole" as const) }));
  const waiting = waitingFor(shapes, waits, REACH);

  /** A task's place in the order now, and at each time to come when it changes. */
  const keysOf = (r: Row, n: number): ForecastTask["keys"] => {
    const keys: { from: number; key: number }[] = [];
    for (let at: number | null = now; at !== null && keys.length < MOVES; ) {
      const { key, until }: { key: number; until: number | null } = scoreOf(scoredAs(r, n), policy, at);
      keys.push({ from: at, key });
      at = until;
    }
    return keys;
  };
  const tasks = rows.map((r, i): ForecastTask => ({
    ...(shapes[i] ?? { id: r.id, parent: r.parent, as: "whole" }),
    asked: r.asked === 1,
    queue: r.queue,
    needs: r.needs,
    not_before: r.not_before,
    due: r.due,
    p50: r.est_p50_h,
    p90: r.est_p90_h,
    keys: keysOf(r, waiting[i] ?? 0),
    ...(r.worker !== null && r.since !== null ? { held: { worker: r.worker, since: r.since } } : {}),
  }));

  const signatures = [...new Set(rows.map((r) => r.needs))];
  const { per_worker, per_worker_max } = wipPolicy(db);
  const { active_h } = detectorPolicy(db);
  const workers = askedSince(db, now - active_h * HOUR_MS).map(({ worker, offers, max_tasks }) => ({
    id: worker,
    can: signatures.filter((needs) => offeredBy([offers], needs)),
    limit: Math.min(per_worker_max, max_tasks ?? per_worker),
  }));
  const past = db
    .all<Omit<PastAttempt, "done"> & { done: number }>(
      `SELECT a.worker, t.queue, t.needs, t.est_p50_h AS p50, t.created_at AS reported, a.started_at AS began, a.ended_at AS ended, ${outcomeIn(["done"], "a")} AS done
       FROM attempts a INDEXED BY attempts_ended CROSS JOIN tasks t ON t.id = a.task_id
       WHERE a.ended_at IS NOT NULL AND NOT a.elsewhere AND ${outcomeIn(["done", "released", ...BAD_ENDS], "a")} ORDER BY a.ended_at DESC LIMIT ${String(PAST)}`,
    )
    .map((a) => ({ ...a, done: a.done === 1 }));

  return { now, tasks, waits, workers, past, default_p50_h: policy.default_p50_h };
}

/** The chance that each unfinished task with a deadline misses it. Those nobody can say anything of are not in it, and there is none of too many tasks. */
export function chancesMissed(db: OrgDb, now: number): ReadonlyMap<string, number> | null {
  const facts = factsFor(db, now, { sql: "due IS NOT NULL", args: [] });
  return facts && new Map(forecast(facts).missed.map((m) => [m.id, m.chance]));
}

const doneBy = ({ done_by: by }: ReturnType<typeof forecast>): ForecastReply["done_by"] => (by === null ? null : { p50: isoOrNull(by.p50), p85: isoOrNull(by.p85), p95: isoOrNull(by.p95) });

/** When all there is will be done; null too when there are too many tasks to say. */
export function forecastAll(db: OrgDb, now: number): ForecastReply["done_by"] {
  const facts = factsFor(db, now, { sql: "TRUE", args: [] });
  return facts && doneBy(forecast(facts));
}

export function getForecast(db: OrgDb, call: OrgCall, input: InputOf<"forecast">): ForecastReply {
  const { now } = call;
  const facts = factsFor(db, now, scopeSql(db, input));
  if (facts === null) throw new ApiError("conflict", `there are over ${String(MOST_TASKS)} unfinished tasks, too many to forecast`, { reason: "too_many_tasks" });
  const { workers, default_p50_h } = facts;
  const { active_h } = detectorPolicy(db);
  const f = forecast(facts);

  const { outside, unable } = f.left_out;
  const notes: ForecastNote[] = [];
  const note = (n: number, kind: ForecastNote["note"], text: string) => {
    if (n > 0) notes.push({ note: kind, tasks: n, text });
  };
  if (pausedNow(db) !== null) note(f.tasks, "paused", "The organization is paused: this is as if it went on now");
  const cannot = unable.reduce((sum, u) => sum + u.tasks, 0);
  if (workers.length === 0) note(cannot, "no_worker", `${tasksText(cannot)} left out: no worker has asked for work in the last ${String(active_h)} h`);
  else for (const { needs, tasks: n } of unable.slice(0, NEEDS_TOLD)) note(n, "no_worker", `${tasksText(n)} left out: no worker about offers ${capabilitiesOf(needs).join(" and ")}`);
  note(outside, "waits", `${tasksText(outside)} left out: ${outside === 1 ? "it waits" : "they wait"} for something outside the organization, or for a task that is left out`);
  note(f.by.estimate, "estimates", `${tasksText(f.by.estimate)} ${f.by.estimate === 1 ? "goes" : "go"} by estimate alone: fewer than ${String(ENOUGH)} with estimates were done lately to check them against`);
  note(f.by.guess, "guesses", `${tasksText(f.by.guess)} ${f.by.guess === 1 ? "has" : "have"} no estimate, and too few were done lately: taken to last about ${String(default_p50_h)} h`);

  const chain = f.chain.map(({ id, share, waits_h, takes_h }) => ({ ...taskNamed(db, id), share: Math.round(share * 100) / 100, waits_h: tenth(waits_h), takes_h: tenth(takes_h) }));
  return {
    from: iso(now),
    tasks: f.tasks,
    left_out: outside + cannot,
    done_by: doneBy(f),
    chain,
    notes,
    learned_from: f.learned,
    runs: f.runs,
  };
}
