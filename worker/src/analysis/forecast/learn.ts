// What past attempts say of those to come (PLAN §4.2): how long they take, whether they fail, and how
// workers go on from one to the next.
import { HOUR_MS } from "@todospace/spec";
import { LEAST_H } from "../effort.ts";
import type { ForecastTask, PastAttempt } from "./facts.ts";

/** Fewer than this many are too few to learn from. */
export const ENOUGH = 5;
/** The most that an attempt is taken to fail, however it went lately: work gets done in the end. */
const MOST_FAIL = 0.9;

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
export function learn(past: readonly PastAttempt[]) {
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
