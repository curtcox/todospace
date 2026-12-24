// Work coming in and going out of an organization (PLAN §4.1), as a pure function over what is
// counted in it, checked against spec/vectors/flow.json. Days are numbered from the epoch, in UTC.
import { HOUR_MS, type EventType, type Flow } from "@todospace/spec";
import { quantile } from "./effort.ts";

/** What starts and ends the time a task is unfinished. */
export type FlowEvent = Extract<EventType, "task.reported" | "task.reopened" | "task.done" | "task.cancelled">;

export interface FlowFacts {
  first: number;
  last: number;
  /** Tasks neither done nor cancelled now. */
  unfinished: number;
  /** How many events of each type there were each day. */
  events: readonly { day: number; type: FlowEvent; n: number }[];
  /** Attempts by the days they began and ended on; null for those going on. */
  attempts: readonly { began: number; ended: number | null; n: number }[];
}

type Day = Omit<Flow["days"][number], "day"> & { day: number };

/** Each day, the first first. How many were unfinished is worked out back from now, since every one of these events is one more or one fewer. */
export function flowByDay({ first, last, unfinished, events, attempts }: FlowFacts): Day[] {
  const days: Day[] = [];
  for (let day = first; day <= last; day++) days.push({ day, reported: 0, reopened: 0, done: 0, cancelled: 0, unfinished: 0, in_progress: 0 });
  for (const { day, type, n } of events) {
    const on = days[day - first];
    if (on === undefined) continue;
    switch (type) {
      case "task.reported":
        on.reported += n;
        break;
      case "task.reopened":
        on.reopened += n;
        break;
      case "task.done":
        on.done += n;
        break;
      case "task.cancelled":
        on.cancelled += n;
        break;
    }
  }
  let left = unfinished;
  for (const on of [...days].reverse()) {
    on.unfinished = left;
    left -= on.reported + on.reopened - on.done - on.cancelled;
  }
  for (const { began, ended, n } of attempts) {
    for (const on of days) if (on.day >= began && (ended === null || on.day < ended)) on.in_progress += n;
  }
  return days;
}

/** How long tasks took, from times in ms; null for none. */
export function took(times: readonly number[]): Flow["lead_h"] {
  if (times.length === 0) return null;
  const sorted = Float64Array.from(times).sort();
  const at = (q: number) => Math.round((quantile(sorted, q) / HOUR_MS) * 100) / 100;
  return { p50: at(0.5), p85: at(0.85), p95: at(0.95) };
}
