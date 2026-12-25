// What a forecast is made from (PLAN §4.2): the unfinished tasks, what each waits for, who is about, and
// how work went lately; and what waits for what, by the tasks' numbers.
import type { Estimate } from "../effort.ts";

/** In place of a task's or worker's number, for none. */
export const NOBODY = -1;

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

/** The tasks by number, what each waits for or, once whole, its parts, and those nobody can say anything of. */
export function graphOf({ tasks, waits, workers }: ForecastFacts) {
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
