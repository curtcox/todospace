// One run of a forecast (PLAN §4.2): the work played out once, from now until all that was asked about is done.
import { LEAST_H } from "../effort.ts";
import { NOBODY } from "./facts.ts";
import { Heap } from "./heap.ts";
import type { Plan } from "./plan.ts";

/** Later than this is too far off to say. */
const HORIZON_H = 10 * 365 * 24;

type Happening =
  /** A task's start time has come, or its place in the order changes. */
  | { at: number; what: "starts" | "moves"; task: number }
  /** An attempt ends, and its worker pauses. */
  | { at: number; what: "ends"; task: number; worker: number; done: boolean }
  | { at: number; what: "free"; worker: number };

/** What is counted over the runs, by task. */
export class Tally {
  readonly done: Int32Array;
  readonly inTime: Int32Array;
  /** Hours it was ready with nobody free to do it, and was worked on. */
  readonly waited: Float64Array;
  readonly worked: Float64Array;
  constructor(tasks: number) {
    this.done = new Int32Array(tasks);
    this.inTime = new Int32Array(tasks);
    this.waited = new Float64Array(tasks);
    this.worked = new Float64Array(tasks);
  }
}

/** A task in its place among those ready, higher first, as it was when it was put there. */
interface Ready {
  key: number;
  task: number;
}
const isBefore = (a: Ready, b: Ready): boolean => a.key > b.key || (a.key === b.key && a.task < b.task);

/** How a run went: when it ended, with which task, and what each task waited for last. */
export interface Played {
  end: number;
  last: number;
  cause: Int32Array;
}

class Run {
  readonly #plan: Plan;
  readonly #random: () => number;
  readonly #tally: Tally;
  /** What each task still waits for, by how many, and what it waited for last. */
  readonly #left: Int32Array;
  readonly #cause: Int32Array;
  readonly #readyAt: Float64Array;
  readonly #key: Float64Array;
  readonly #waiting: Uint8Array;
  readonly #finished: Uint8Array;
  /** The ready tasks of each group, and the workers of each kind who are free. */
  readonly #ready: Heap<Ready>[];
  readonly #idle: number[][];
  readonly #happenings = new Heap<Happening>((a, b) => a.at < b.at);
  #remaining: number;
  #last = NOBODY;

  constructor(plan: Plan, asked: number, random: () => number, tally: Tally) {
    const n = plan.tasks.length;
    this.#plan = plan;
    this.#random = random;
    this.#tally = tally;
    this.#left = plan.unmet.slice();
    this.#cause = new Int32Array(n).fill(NOBODY);
    this.#readyAt = new Float64Array(n);
    this.#key = new Float64Array(n);
    this.#waiting = new Uint8Array(n);
    this.#finished = new Uint8Array(n);
    this.#ready = Array.from({ length: plan.groups }, () => new Heap(isBefore));
    this.#idle = plan.kinds.map(() => []);
    this.#remaining = asked;
  }

  play(): Played {
    this.#begin();
    while (this.#remaining > 0) {
      const next = this.#happenings.first;
      if (next === undefined || next.at > HORIZON_H) return this.#ended(Infinity, NOBODY);
      const t = next.at;
      // All that happens at once, before anyone chooses.
      while (this.#happenings.first?.at === t) {
        const h = this.#happenings.pop();
        if (h === undefined) break;
        this.#happen(h, t);
        if (this.#remaining === 0) return this.#ended(t, this.#last);
      }
      this.#giveOut(t);
    }
    return this.#ended(0, this.#last);
  }
  #ended(end: number, last: number): Played {
    return { end, last, cause: this.#cause };
  }

  #one(values: ArrayLike<number>): number {
    return values[Math.floor(this.#random() * values.length)] ?? 0;
  }
  /** How long an attempt at it takes. */
  #draw(i: number): number {
    const plan = this.#plan.plans[i];
    return plan === undefined ? 0 : Math.max(LEAST_H / 100, this.#one(plan.hours) * plan.times);
  }

  #begin(): void {
    const { tasks, places, pauses, held, never, inHours } = this.#plan;
    places.forEach((count, w) => {
      // Somewhere in a pause, if they make them.
      for (let n = 0; n < count; n++) this.#happenings.push({ at: this.#one(pauses[w] ?? []) * this.#random(), what: "free", worker: w });
    });
    tasks.forEach((task, i) => {
      if (task.as === "leased") {
        const gone = task.held === undefined ? 0 : Math.max(0, -inHours(task.held.since));
        // What is left of an attempt that has lasted so long: of those drawn, one that lasts longer.
        let lasts = this.#draw(i);
        for (let tries = 0; tries < 8 && lasts <= gone; tries++) lasts = this.#draw(i);
        this.#attempt(i, held[i] ?? NOBODY, 0, lasts > gone ? lasts - gone : gone * this.#random());
      } else if (this.#left[i] === 0 && !this.#finished[i] && !never.has(i)) {
        if (task.as === "whole") this.#finish(i, 0);
        else this.#makeReady(i, 0);
      }
    });
  }

  #happen(h: Happening, t: number): void {
    switch (h.what) {
      case "starts":
        this.#makeReady(h.task, t);
        return;
      case "moves":
        if (this.#waiting[h.task]) this.#place(h.task, t);
        return;
      case "ends":
        if (h.done) this.#finish(h.task, t);
        else this.#makeReady(h.task, t);
        if (h.worker !== NOBODY) this.#happenings.push({ at: t + this.#one(this.#plan.pauses[h.worker] ?? []), what: "free", worker: h.worker });
        return;
      case "free": {
        const kind = this.#plan.kindOf.get(h.worker);
        if (kind !== undefined) this.#idle[kind]?.push(h.worker);
      }
    }
  }

  /** Put a task in its place in the order, now and when that next changes. */
  #place(i: number, t: number): void {
    const { keys = [] } = this.#plan.plans[i] ?? {};
    const later = keys.findIndex((k) => k.from > t);
    const current = keys[(later < 0 ? keys.length : later) - 1] ?? keys[0];
    const key = current?.key ?? 0;
    this.#key[i] = key;
    this.#ready[this.#plan.groupOf[i] ?? 0]?.push({ key, task: i });
    const next = later < 0 ? undefined : keys[later];
    if (next !== undefined && next !== current) this.#happenings.push({ at: next.from, what: "moves", task: i });
  }

  #makeReady(i: number, t: number): void {
    const from = this.#plan.plans[i]?.from ?? 0;
    if (from > t) {
      // Its date holds it up, and nothing before it.
      this.#cause[i] = NOBODY;
      this.#happenings.push({ at: from, what: "starts", task: i });
      return;
    }
    this.#waiting[i] = 1;
    this.#readyAt[i] = t;
    this.#place(i, t);
  }

  /** Finish a task, and each whole it was the last part of; what waited for them is ready. */
  #finish(first: number, t: number): void {
    const { tasks, plans, after, never } = this.#plan;
    const { done, inTime } = this.#tally;
    const finished = [first];
    for (const i of finished) {
      this.#finished[i] = 1;
      done[i] = (done[i] ?? 0) + 1;
      if (t <= (plans[i]?.due ?? -Infinity)) inTime[i] = (inTime[i] ?? 0) + 1;
      if (tasks[i]?.asked === true && --this.#remaining === 0) this.#last = i;
      for (const next of after[i] ?? []) {
        const left = (this.#left[next] ?? 0) - 1;
        this.#left[next] = left;
        if (left !== 0 || this.#finished[next] || never.has(next)) continue;
        this.#cause[next] = i;
        if (tasks[next]?.as === "whole") finished.push(next);
        else if (tasks[next]?.as === "open") this.#makeReady(next, t);
      }
    }
  }

  #attempt(i: number, worker: number, t: number, lasts: number): void {
    const { worked } = this.#tally;
    worked[i] = (worked[i] ?? 0) + lasts;
    this.#happenings.push({ at: t + lasts, what: "ends", task: i, worker, done: this.#random() >= (this.#plan.plans[i]?.fails ?? 0) });
  }

  /** The first of the ready tasks of a group. */
  #firstOf(group: number): Ready | undefined {
    const heap = this.#ready[group];
    // Taken already, or moved since.
    while (heap?.first !== undefined && (this.#waiting[heap.first.task] === 0 || this.#key[heap.first.task] !== heap.first.key)) heap.pop();
    return heap?.first;
  }

  /** Have those who are free take what is ready. */
  #giveOut(t: number): void {
    const { waited } = this.#tally;
    this.#plan.kinds.forEach((can, n) => {
      const free = this.#idle[n] ?? [];
      while (free.length > 0) {
        let best: Ready | undefined;
        for (const g of can) {
          const first = this.#firstOf(g);
          if (first !== undefined && (best === undefined || isBefore(first, best))) best = first;
        }
        const w = best === undefined ? undefined : free.shift();
        if (best === undefined || w === undefined) return;
        const i = best.task;
        this.#waiting[i] = 0;
        waited[i] = (waited[i] ?? 0) + t - (this.#readyAt[i] ?? 0);
        this.#attempt(i, w, t, this.#draw(i));
      }
    });
  }
}

/** Play the work out once. asked: how many tasks there are to finish. */
export const play = (plan: Plan, asked: number, random: () => number, tally: Tally): Played => new Run(plan, asked, random, tally).play();
