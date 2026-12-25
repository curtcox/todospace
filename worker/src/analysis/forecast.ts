// When work will be done (PLAN §4.2), as a pure function checked against spec/vectors/forecast.json.
// The rest of the work is played out many times: whoever is free takes the best ready task they can
// do, as ask_for_work would give it to them, and how long each attempt takes, whether it fails and how
// long its worker then pauses are drawn from how it went lately. The draws are the same each time, so
// the same facts always give the same answer.
//
// It leaves out what nobody knows: tasks not yet reported, and parts a task may be split into. It takes
// each worker to go on offering what they last offered, and leaves out what suits one worker more than another.
//
// What it starts from is in forecast/plan.ts, one run in forecast/play.ts, and what the runs come to here.
import { HOUR_MS } from "@todospace/spec";
import { quantile, randomFrom } from "./effort.ts";
import { NOBODY, type ForecastFacts } from "./forecast/facts.ts";
import { planOf, type Plan } from "./forecast/plan.ts";
import { Tally, play } from "./forecast/play.ts";

interface Link {
  id: string;
  /** In how much of the runs the last task waited for it, from 0 to 1. */
  share: number;
  /** On average, how long it was ready with nobody free to do it, and how long it was worked on. */
  waits_h: number;
  takes_h: number;
}

export interface Forecast {
  runs: number;
  /** How many of the tasks asked about it is for, whole ones not counted. */
  tasks: number;
  /** When the last of them is done, in ms: null when that is too far off to say; no times without tasks. */
  done_by: { p50: number | null; p85: number | null; p95: number | null } | null;
  /** From the first to the last, the tasks that each waited for the one before it, and most often drove the end. */
  chain: Link[];
  /** For those asked about that have a deadline and can be foretold: in how much of the runs it was missed, from 0 to 1. */
  missed: { id: string; chance: number }[];
  /** Those asked about that nobody can say anything of. */
  left_out: { outside: number; unable: { needs: string; tasks: number }[] };
  /** How many of the tasks go by what like them took, by their estimates, or by the default. */
  by: { history: number; estimate: number; guess: number };
  /** How many attempts there were to learn from. */
  learned: number;
}

const RUNS = { most: 500, least: 25 } as const;
/** About how many attempts are played out in all, but for the least runs: everyone else in the organization waits meanwhile. */
const STEPS = 100_000;
/** How many links of the chain are told, the last ones. */
const LINKS = 20;

export function forecast(facts: ForecastFacts): Forecast {
  const { now, tasks, past } = facts;
  const plan = planOf(facts);
  const asked = tasks.flatMap((t, i) => (t.asked && !plan.never.has(i) ? [i] : []));
  const by: Forecast["by"] = { history: 0, estimate: 0, guess: 0 };
  let count = 0;
  for (const i of asked) {
    const basis = plan.plans[i]?.basis;
    if (basis === undefined || tasks[i]?.as === "whole") continue;
    by[basis]++;
    count++;
  }

  const runs = Math.max(RUNS.least, Math.min(RUNS.most, Math.floor(STEPS / Math.max(1, tasks.length))));
  const random = randomFrom(1);
  const tally = new Tally(tasks.length);
  const drives = new Drives(tasks.length);
  const ends = new Float64Array(runs);
  if (asked.length > 0) {
    for (let run = 0; run < runs; run++) {
      const { end, last, cause } = play(plan, asked.length, random, tally);
      ends[run] = end;
      drives.count(last, cause);
    }
  }
  ends.sort();
  const doneBy = (q: number): number | null => {
    const h = quantile(ends, q);
    return Number.isFinite(h) ? Math.round(now + h * HOUR_MS) : null;
  };
  return {
    runs,
    tasks: count,
    done_by: asked.length === 0 ? null : { p50: doneBy(0.5), p85: doneBy(0.85), p95: doneBy(0.95) },
    chain: chainOf(plan, tally, drives, runs),
    missed: asked.flatMap((i) => (plan.plans[i]?.due == null ? [] : [{ id: tasks[i]?.id ?? "", chance: 1 - (tally.inTime[i] ?? 0) / runs }])),
    left_out: leftOut(plan),
    by,
    learned: past.length,
  };
}

/** What drove the end of each run: its last task, what that waited for last, and so on back. */
class Drives {
  /** By task, how often it was the last, and how often among those that drove the end. */
  readonly last: Int32Array;
  readonly drove: Int32Array;
  /** For each task, how often each other was what it waited for last; NOBODY for none. */
  readonly causes: Map<number, number>[];
  constructor(tasks: number) {
    this.last = new Int32Array(tasks);
    this.drove = new Int32Array(tasks);
    this.causes = Array.from({ length: tasks }, () => new Map<number, number>());
  }
  count(last: number, cause: Int32Array): void {
    if (last === NOBODY) return;
    this.last[last] = (this.last[last] ?? 0) + 1;
    for (let i = last; i !== NOBODY; i = cause[i] ?? NOBODY) {
      this.drove[i] = (this.drove[i] ?? 0) + 1;
      const before = cause[i] ?? NOBODY;
      this.causes[i]?.set(before, (this.causes[i]?.get(before) ?? 0) + 1);
    }
  }
}

/** The most often counted, the first of those alike. */
function mostOf(counts: Iterable<readonly [number, number]>): number {
  let best: readonly [number, number] = [NOBODY, 0];
  for (const c of counts) if (c[1] > best[1]) best = c;
  return best[0];
}

function chainOf({ tasks }: Plan, { done, waited, worked }: Tally, { last, drove, causes }: Drives, runs: number): Link[] {
  const chain: Link[] = [];
  for (let i = mostOf(last.entries()); i !== NOBODY && chain.length < LINKS; i = mostOf(causes[i] ?? [])) {
    const task = tasks[i];
    const times = Math.max(1, done[i] ?? 0);
    if (task !== undefined && task.as !== "whole") chain.unshift({ id: task.id, share: (drove[i] ?? 0) / runs, waits_h: (waited[i] ?? 0) / times, takes_h: (worked[i] ?? 0) / times });
  }
  return chain;
}

function leftOut({ tasks, never, unable }: Plan): Forecast["left_out"] {
  const lost = (which: ReadonlySet<number>) => tasks.filter((t, i) => t.asked && t.as !== "whole" && which.has(i));
  const cannot = new Map<string, number>();
  for (const t of lost(unable)) cannot.set(t.needs, (cannot.get(t.needs) ?? 0) + 1);
  return { outside: lost(never).length - lost(unable).length, unable: [...cannot].map(([needs, n]) => ({ needs, tasks: n })).sort((a, b) => b.tasks - a.tasks || (a.needs < b.needs ? -1 : 1)) };
}
