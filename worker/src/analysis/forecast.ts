// When work will be done (PLAN §4.2), as a pure function checked against spec/vectors/forecast.json.
// The rest of the work is played out many times: whoever is free takes the best ready task they can
// do, as ask_for_work would give it to them, and how long each attempt takes, whether it fails and how
// long its worker then pauses are drawn from how it went lately. The draws are the same each time, so
// the same facts always give the same answer.
//
// It leaves out what nobody knows: tasks not yet reported, and parts a task may be split into. It takes
// each worker to go on offering what they last offered, and leaves out what suits one worker more than another.
import { HOUR_MS } from "@todospace/spec";
import { LEAST_H, quantile, randomFrom, spreadOf, type Estimate } from "./effort.ts";

/** An unfinished task. */
export interface ForecastTask extends Estimate {
  id: string;
  /** Whether it is among those asked about. The others are done by the same workers. */
  asked: boolean;
  /** Whole once it is in parts, which are done instead. */
  as: "open" | "leased" | "whole";
  parent?: string | null;
  queue: string;
  /** Its capability signature, and the names in it. */
  needs: string;
  not_before?: number | null;
  /** Its deadline, to be told the chance of missing it. */
  due?: number | null;
  /** Its place in the order, higher first, from each of these times on. The first holds now. */
  keys: readonly { from: number; key: number }[];
  /** Who has been at it, and since when, if it is leased. */
  held?: { worker: string; since: number };
}

/** One that ended lately. */
export interface PastAttempt {
  worker: string;
  queue: string;
  needs: string;
  /** The task's estimate, if it had one. */
  p50: number | null;
  reported: number;
  began: number;
  ended: number;
  /** Whether the task was done, and not failed or given back. */
  done: boolean;
}

export interface ForecastFacts {
  now: number;
  tasks: readonly ForecastTask[];
  /** Each task and what it still waits for. What is none of the tasks is outside the organization. */
  waits: readonly (readonly [string, string])[];
  /** Who is about: which signatures of needs they can do, and how many tasks they may hold. */
  workers: readonly { id: string; can: readonly string[]; limit: number }[];
  past: readonly PastAttempt[];
  /** Taken for a task with no estimate when nothing like it was done lately. */
  default_p50_h: number;
}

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
/** Fewer than this many are too few to learn from. */
export const ENOUGH = 5;
/** Later than this is too far off to say. */
const HORIZON_H = 10 * 365 * 24;
/** The most that an attempt is taken to fail, however it went lately: work gets done in the end. */
const MOST_FAIL = 0.9;
/** How many links of the chain are told, the last ones. */
const LINKS = 20;
const NOBODY = -1;

/** A queue that gives the first by an order. */
class Heap<T> {
  private readonly items: T[] = [];
  private readonly before: (a: T, b: T) => boolean;
  constructor(before: (a: T, b: T) => boolean) {
    this.before = before;
  }
  get first(): T | undefined {
    return this.items[0];
  }
  push(item: T): void {
    const { items, before } = this;
    let at = items.length;
    for (;;) {
      const up = (at - 1) >> 1;
      const parent = items[up];
      if (at === 0 || parent === undefined || !before(item, parent)) break;
      items[at] = parent;
      at = up;
    }
    items[at] = item;
  }
  pop(): T | undefined {
    const { items, before } = this;
    const top = items[0];
    const last = items.pop();
    if (last === undefined || items.length === 0) return top;
    let at = 0;
    for (;;) {
      let next = 2 * at + 1;
      let child = items[next];
      const right = items[next + 1];
      if (child !== undefined && right !== undefined && before(right, child)) {
        child = right;
        next++;
      }
      if (child === undefined || !before(child, last)) break;
      items[at] = child;
      at = next;
    }
    items[at] = last;
    return top;
  }
}

/** Values put together under each of several names, from what is most like a task to all there is. */
class Pools {
  private readonly pools = new Map<string, number[]>();
  add({ queue, needs }: { queue: string; needs: string }, value: number): void {
    for (const key of [`${needs}\n${queue}`, needs, "\n"]) {
      const pool = this.pools.get(key);
      if (pool === undefined) this.pools.set(key, [value]);
      else pool.push(value);
    }
  }
  /** Those of the tasks most like this one that there are enough of. */
  like({ queue, needs }: { queue: string; needs: string }): readonly number[] | null {
    for (const key of [`${needs}\n${queue}`, needs, "\n"]) {
      const pool = this.pools.get(key);
      if (pool !== undefined && pool.length >= ENOUGH) return pool;
    }
    return null;
  }
}

/** What past attempts say: how long they took, whether they failed, and how their workers go on. */
function learn(past: readonly PastAttempt[]) {
  const [ratios, hours, fails] = [new Pools(), new Pools(), new Pools()];
  const byWorker = new Map<string, PastAttempt[]>();
  for (const a of past) {
    fails.add(a, a.done ? 0 : 1);
    if (a.done) {
      const took = (a.ended - a.began) / HOUR_MS;
      hours.add(a, took);
      if (a.p50 !== null) ratios.add(a, took / Math.max(LEAST_H, a.p50));
    }
    const mine = byWorker.get(a.worker);
    if (mine === undefined) byWorker.set(a.worker, [a]);
    else mine.push(a);
  }
  /** Hours between two tasks, where the second was there to be done all along; and how many were held at once. */
  const pauses = new Map<string, number[]>();
  const most = new Map<string, number>();
  for (const [worker, mine] of byWorker) {
    mine.sort((a, b) => a.began - b.began);
    const between: number[] = [];
    let held: number[] = [];
    let free = -Infinity;
    for (const a of mine) {
      held = held.filter((ended) => ended > a.began);
      held.push(a.ended);
      most.set(worker, Math.max(most.get(worker) ?? 0, held.length));
      if (a.reported <= free) between.push(Math.max(0, a.began - free) / HOUR_MS);
      free = Math.max(free, a.ended);
    }
    pauses.set(worker, between);
  }
  const all = [...pauses.values()].flat();
  return {
    ratios,
    hours,
    failing: (t: ForecastTask) => {
      const pool = fails.like(t);
      return pool === null ? 0 : Math.min(MOST_FAIL, pool.reduce((sum, f) => sum + f, 0) / pool.length);
    },
    pausesOf: (worker: string): readonly number[] => {
      const own = pauses.get(worker) ?? [];
      return own.length >= ENOUGH ? own : all.length >= ENOUGH ? all : [];
    },
    heldAtOnce: (worker: string) => most.get(worker) ?? 1,
  };
}

/** The tasks by number, what each waits for or, once whole, its parts, and those nobody can say anything of. */
function graphOf({ tasks, waits, workers }: ForecastFacts) {
  const at = new Map(tasks.map((t, i) => [t.id, i]));
  const unmet = new Int32Array(tasks.length);
  const after: number[][] = tasks.map(() => []);
  const outside = new Set<number>();
  const join = (i: number, prerequisite: number) => {
    after[prerequisite]?.push(i);
    unmet[i] = (unmet[i] ?? 0) + 1;
  };
  for (const [id, prerequisite] of waits) {
    const i = at.get(id);
    // A whole is done when its parts are, which wait for all that it does.
    if (i === undefined || tasks[i]?.as !== "open") continue;
    const p = at.get(prerequisite);
    if (p === undefined) outside.add(i);
    else join(i, p);
  }
  tasks.forEach((t, i) => {
    const whole = t.parent == null ? undefined : at.get(t.parent);
    if (whole !== undefined && tasks[whole]?.as === "whole") join(whole, i);
  });
  const able = new Set(workers.flatMap((w) => w.can));
  const unable = new Set(tasks.flatMap((t, i) => (t.as === "open" && !able.has(t.needs) ? [i] : [])));
  /** With all that waits for them. */
  const never = new Set([...outside, ...unable]);
  for (const i of never) for (const next of after[i] ?? []) never.add(next);
  return { unmet, after, able, unable, never };
}

/** How many open tasks wait for each, directly, through others, or for the whole it is a part of: at most so many. */
export function waitingFor(tasks: readonly Pick<ForecastTask, "id" | "as" | "parent">[], waits: ForecastFacts["waits"], most: number): Int32Array {
  const at = new Map(tasks.map((t, i) => [t.id, i]));
  const next: number[][] = tasks.map((t) => {
    const whole = t.parent == null ? undefined : at.get(t.parent);
    return whole === undefined ? [] : [whole];
  });
  for (const [id, prerequisite] of waits) {
    const [i, p] = [at.get(id), at.get(prerequisite)];
    if (i !== undefined && p !== undefined) next[p]?.push(i);
  }
  const seen = new Int32Array(tasks.length).fill(NOBODY);
  return Int32Array.from(tasks, (_, from) => {
    const found = [from];
    seen[from] = from;
    let open = 0;
    for (const i of found) {
      for (const other of next[i] ?? []) {
        if (seen[other] === from || found.length >= most) continue;
        seen[other] = from;
        found.push(other);
        if (tasks[other]?.as === "open") open++;
      }
    }
    return open;
  });
}

type Happening =
  /** A task's start time has come, or its place in the order changes. */
  | { at: number; what: "starts" | "moves"; task: number }
  /** An attempt ends, and its worker pauses. */
  | { at: number; what: "ends"; task: number; worker: number; done: boolean }
  | { at: number; what: "free"; worker: number };

export function forecast(facts: ForecastFacts): Forecast {
  const { now, tasks, workers, past } = facts;
  const { unmet, after, able, unable, never } = graphOf(facts);
  const { ratios, hours, failing, pausesOf, heldAtOnce } = learn(past);
  const inHours = (ms: number) => (ms - now) / HOUR_MS;

  // ---- What each task's hours are drawn from.
  const by = { history: 0, estimate: 0, guess: 0 };
  const spreads = new Map<string, Float64Array>();
  const spread = (p50: number, p90: number | null) => {
    const key = `${String(p50)} ${String(p90)}`;
    const known = spreads.get(key) ?? spreadOf({ p50, p90 });
    spreads.set(key, known);
    return known;
  };
  const counted = tasks.map((t, i) => t.asked && t.as !== "whole" && !never.has(i));
  const plans = tasks.map((t, i) => {
    const p50 = t.p50 ?? null;
    const like = (p50 === null ? hours : ratios).like(t);
    const basis = like !== null ? "history" : p50 !== null ? "estimate" : "guess";
    if (counted[i]) by[basis]++;
    return {
      hours: like ?? spread(p50 ?? facts.default_p50_h, p50 === null ? null : (t.p90 ?? null)),
      times: like !== null && p50 !== null ? Math.max(LEAST_H, p50) : 1,
      // One that nobody else could take up again is taken to be done by who has it.
      fails: able.has(t.needs) ? failing(t) : 0,
      keys: t.keys.map(({ from, key }) => ({ from: inHours(from), key })),
      from: t.not_before == null ? 0 : inHours(t.not_before),
    };
  });

  // ---- Who can do what: workers alike in that are taken together, and those who can do the least choose first.
  const groups = [...new Set(tasks.map((t) => t.needs))];
  const groupOf = tasks.map((t) => groups.indexOf(t.needs));
  const kinds = new Map<string, { can: number[]; workers: number[] }>();
  workers.forEach((w, i) => {
    const can = groups.flatMap((needs, g) => (w.can.includes(needs) ? [g] : []));
    const kind = kinds.get(can.join()) ?? { can, workers: [] };
    kind.workers.push(i);
    kinds.set(can.join(), kind);
  });
  const kindsInTurn = [...kinds.values()].filter((k) => k.can.length > 0).sort((a, b) => a.can.length - b.can.length);
  const kindOf = new Map(kindsInTurn.flatMap((k, n) => k.workers.map((w) => [w, n] as const)));
  const numbered = new Map(workers.map((w, i) => [w.id, i]));
  const pauses = workers.map((w) => pausesOf(w.id));
  const holding = new Int32Array(workers.length);
  const held = tasks.map((t) => (t.held === undefined ? NOBODY : (numbered.get(t.held.worker) ?? NOBODY)));
  for (const w of held) if (w !== NOBODY) holding[w] = (holding[w] ?? 0) + 1;
  const places = workers.map((w, i) => Math.max(0, Math.max(1, Math.min(w.limit, heldAtOnce(w.id))) - (holding[i] ?? 0)));

  const asked = tasks.flatMap((t, i) => (t.asked && !never.has(i) ? [i] : []));
  const count = counted.filter(Boolean).length;
  const runs = Math.max(RUNS.least, Math.min(RUNS.most, Math.floor(STEPS / Math.max(1, tasks.length))));
  const random = randomFrom(1);
  const one = (values: ArrayLike<number>): number => values[Math.floor(random() * values.length)] ?? 0;

  // ---- What is counted over the runs, by task.
  const dues = tasks.map((t) => (t.due == null ? null : inHours(t.due)));
  const inTime = new Int32Array(tasks.length);
  const ends = new Float64Array(runs);
  const sums = { done: new Int32Array(tasks.length), waited: new Float64Array(tasks.length), worked: new Float64Array(tasks.length), last: new Int32Array(tasks.length), drove: new Int32Array(tasks.length) };
  /** For each task, how often each other was what it waited for last; NOBODY for none. */
  const causes = tasks.map(() => new Map<number, number>());

  function play(): { end: number; last: number; cause: Int32Array } {
    const left = unmet.slice();
    const cause = new Int32Array(tasks.length).fill(NOBODY);
    const readyAt = new Float64Array(tasks.length);
    const key = new Float64Array(tasks.length);
    const waiting = new Uint8Array(tasks.length);
    const finished = new Uint8Array(tasks.length);
    const ready = groups.map(() => new Heap<{ key: number; task: number }>((a, b) => a.key > b.key || (a.key === b.key && a.task < b.task)));
    const idle: number[][] = kindsInTurn.map(() => []);
    const happenings = new Heap<Happening>((a, b) => a.at < b.at);
    let remaining = asked.length;
    let last = NOBODY;

    /** Put a task in its place in the order, now and when that next changes. */
    const place = (i: number, t: number) => {
      const { keys = [] } = plans[i] ?? {};
      const later = keys.findIndex((k) => k.from > t);
      const current = keys[(later < 0 ? keys.length : later) - 1] ?? keys[0];
      key[i] = current?.key ?? 0;
      ready[groupOf[i] ?? 0]?.push({ key: key[i] ?? 0, task: i });
      const next = later < 0 ? undefined : keys[later];
      if (next !== undefined && next !== current) happenings.push({ at: next.from, what: "moves", task: i });
    };
    const makeReady = (i: number, t: number) => {
      const from = plans[i]?.from ?? 0;
      if (from > t) {
        // Its date holds it up, and nothing before it.
        cause[i] = NOBODY;
        happenings.push({ at: from, what: "starts", task: i });
        return;
      }
      waiting[i] = 1;
      readyAt[i] = t;
      place(i, t);
    };
    const finish = (first: number, t: number) => {
      const done = [first];
      for (const i of done) {
        finished[i] = 1;
        sums.done[i] = (sums.done[i] ?? 0) + 1;
        if (t <= (dues[i] ?? -Infinity)) inTime[i] = (inTime[i] ?? 0) + 1;
        if (tasks[i]?.asked === true && --remaining === 0) last = i;
        for (const next of after[i] ?? []) {
          left[next] = (left[next] ?? 0) - 1;
          if (left[next] !== 0 || finished[next] || never.has(next)) continue;
          cause[next] = i;
          if (tasks[next]?.as === "whole") done.push(next);
          else if (tasks[next]?.as === "open") makeReady(next, t);
        }
      }
    };
    const attempt = (i: number, w: number, t: number, lasts: number) => {
      sums.worked[i] = (sums.worked[i] ?? 0) + lasts;
      happenings.push({ at: t + lasts, what: "ends", task: i, worker: w, done: random() >= (plans[i]?.fails ?? 0) });
    };
    const draw = (i: number): number => {
      const plan = plans[i];
      return plan === undefined ? 0 : Math.max(LEAST_H / 100, one(plan.hours) * plan.times);
    };
    /** Have those who are free take what is ready. */
    const giveOut = (t: number) => {
      kindsInTurn.forEach(({ can }, n) => {
        const free = idle[n] ?? [];
        while (free.length > 0) {
          let best: { key: number; task: number } | undefined;
          for (const g of can) {
            const heap = ready[g];
            // Taken already, or moved since.
            while (heap?.first !== undefined && (waiting[heap.first.task] === 0 || key[heap.first.task] !== heap.first.key)) heap.pop();
            const first = heap?.first;
            if (first !== undefined && (best === undefined || first.key > best.key || (first.key === best.key && first.task < best.task))) best = first;
          }
          const w = best === undefined ? undefined : free.shift();
          if (best === undefined || w === undefined) return;
          const i = best.task;
          waiting[i] = 0;
          sums.waited[i] = (sums.waited[i] ?? 0) + t - (readyAt[i] ?? 0);
          attempt(i, w, t, draw(i));
        }
      });
    };

    workers.forEach((_, w) => {
      // Somewhere in a pause, if they make them.
      for (let n = 0; n < (places[w] ?? 0); n++) happenings.push({ at: one(pauses[w] ?? []) * random(), what: "free", worker: w });
    });
    tasks.forEach((task, i) => {
      if (task.as === "leased") {
        const gone = Math.max(0, -inHours(task.held?.since ?? now));
        // What is left of an attempt that has lasted so long: of those drawn, one that lasts longer.
        let lasts = draw(i);
        for (let tries = 0; tries < 8 && lasts <= gone; tries++) lasts = draw(i);
        attempt(i, held[i] ?? NOBODY, 0, lasts > gone ? lasts - gone : gone * random());
      } else if (left[i] === 0 && !finished[i] && !never.has(i)) {
        if (task.as === "whole") finish(i, 0);
        else makeReady(i, 0);
      }
    });
    while (remaining > 0) {
      const next = happenings.first;
      if (next === undefined || next.at > HORIZON_H) return { end: Infinity, last: NOBODY, cause };
      const t = next.at;
      // All that happens at once, before anyone chooses.
      while (happenings.first?.at === t) {
        const h = happenings.pop();
        if (h === undefined) break;
        switch (h.what) {
          case "starts":
            makeReady(h.task, t);
            break;
          case "moves":
            if (waiting[h.task]) place(h.task, t);
            break;
          case "ends":
            if (h.done) finish(h.task, t);
            else makeReady(h.task, t);
            if (h.worker !== NOBODY) happenings.push({ at: t + one(pauses[h.worker] ?? []), what: "free", worker: h.worker });
            break;
          case "free": {
            const kind = kindOf.get(h.worker);
            if (kind !== undefined) idle[kind]?.push(h.worker);
            break;
          }
        }
        if (remaining === 0) return { end: t, last, cause };
      }
      giveOut(t);
    }
    return { end: 0, last, cause };
  }

  if (asked.length > 0) {
    for (let run = 0; run < runs; run++) {
      const { end, last, cause } = play();
      ends[run] = end;
      if (last === NOBODY) continue;
      sums.last[last] = (sums.last[last] ?? 0) + 1;
      for (let i = last; i !== NOBODY; i = cause[i] ?? NOBODY) {
        sums.drove[i] = (sums.drove[i] ?? 0) + 1;
        const before = cause[i] ?? NOBODY;
        causes[i]?.set(before, (causes[i]?.get(before) ?? 0) + 1);
      }
    }
  }
  ends.sort();
  const doneBy = (q: number): number | null => {
    const h = quantile(ends, q);
    return Number.isFinite(h) ? Math.round(now + h * HOUR_MS) : null;
  };

  /** The most often counted, the first of those alike. */
  const mostOf = (counts: Iterable<readonly [number, number]>): number => {
    let best: readonly [number, number] = [NOBODY, 0];
    for (const c of counts) if (c[1] > best[1]) best = c;
    return best[0];
  };
  const chain: Link[] = [];
  for (let i = mostOf([...sums.last].entries()); i !== NOBODY && chain.length < LINKS; i = mostOf(causes[i] ?? [])) {
    const task = tasks[i];
    const times = Math.max(1, sums.done[i] ?? 0);
    if (task !== undefined && task.as !== "whole") chain.unshift({ id: task.id, share: (sums.drove[i] ?? 0) / runs, waits_h: (sums.waited[i] ?? 0) / times, takes_h: (sums.worked[i] ?? 0) / times });
  }

  const lost = (which: Set<number>) => tasks.filter((t, i) => t.asked && t.as !== "whole" && which.has(i));
  const cannot = new Map<string, number>();
  for (const t of lost(unable)) cannot.set(t.needs, (cannot.get(t.needs) ?? 0) + 1);
  return {
    runs,
    tasks: count,
    done_by: asked.length === 0 ? null : { p50: doneBy(0.5), p85: doneBy(0.85), p95: doneBy(0.95) },
    chain,
    missed: asked.flatMap((i) => (dues[i] == null ? [] : [{ id: tasks[i]?.id ?? "", chance: 1 - (inTime[i] ?? 0) / runs }])),
    left_out: { outside: lost(never).length - lost(unable).length, unable: [...cannot].map(([needs, n]) => ({ needs, tasks: n })).sort((a, b) => b.tasks - a.tasks || (a.needs < b.needs ? -1 : 1)) },
    by,
    learned: past.length,
  };
}
