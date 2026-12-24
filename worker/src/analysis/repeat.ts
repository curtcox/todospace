// When the next of a repeating task is due and may start (PLAN §5.8), from the one that was done: a
// pure function, checked against spec/vectors/repeat.json. It keeps to the task's own times, not to
// when it happened to be done, and leaves out those already missed. It always starts later than
// something, so that a series never runs on at once: at its start or window, once the last one's
// deadline is over, or, for a task with no time of its own, that long after it was done.
import { DAY_MS, type RepeatUnit, type ValueCurve } from "@todospace/spec";

const iso = (ms: number): string => new Date(ms).toISOString();

/** The last time RFC 3339 can write: nothing is moved past it. */
const LAST = Date.UTC(9999, 11, 31, 23, 59, 59, 999);

/** Each unit in days, or in months for those that differ in length, and the longest it can be. */
const UNITS: Record<RepeatUnit, { days: number; months: number; most: number }> = {
  d: { days: 1, months: 0, most: 1 },
  w: { days: 7, months: 0, most: 7 },
  m: { days: 0, months: 1, most: 31 },
  y: { days: 0, months: 12, most: 366 },
};
const isUnit = (text: string): text is RepeatUnit => Object.hasOwn(UNITS, text);

/** An interval, read: how many of which unit. */
function read(every: string): { n: number; unit: RepeatUnit } {
  const unit = every.slice(-1);
  if (!isUnit(unit)) throw new Error(`${every} is not an interval`);
  return { n: Number(every.slice(0, -1) || 1), unit };
}

/** A time some intervals later, in UTC. A month without that day ends sooner: a month after January 31 is the last of February. */
function later(at: number, every: string, times: number): number {
  const { n, unit } = read(every);
  const { days, months } = UNITS[unit];
  const to = new Date(at + days * n * times * DAY_MS);
  if (months > 0) {
    const day = to.getUTCDate();
    to.setUTCMonth(to.getUTCMonth() + months * n * times);
    if (to.getUTCDate() !== day) to.setUTCDate(0);
  }
  return Math.min(to.getTime(), LAST);
}

/** How many intervals on the first time after now is; at least one. */
function timesTo(at: number, every: string, now: number): number {
  const { n, unit } = read(every);
  // As few as it could be, so that a time long ago takes no more steps than a recent one.
  let times = Math.max(1, Math.floor((now - at) / (n * UNITS[unit].most * DAY_MS)));
  while (later(at, every, times) <= now) times++;
  return times;
}

export interface Repeating {
  every: string;
  value_curve: ValueCurve;
  /** The start it was given, in ms, or null. */
  starts: number | null;
}

/** The times of the next one, once this one was done at a time in ms. */
export function nextOf({ every, value_curve: curve, starts }: Repeating, done: number): { value_curve: ValueCurve; not_before: number } {
  const due = curve.kind === "deadline" ? curve.due : curve.kind === "window" ? curve.until : null;
  const by = due === null ? starts : Date.parse(due);
  const times = by === null ? 1 : timesTo(by, every, done);
  const moved = (time: string) => iso(later(Date.parse(time), every, times));
  const start = starts === null ? null : later(starts, every, times);

  switch (curve.kind) {
    case "deadline":
      return { value_curve: { ...curve, due: moved(curve.due) }, not_before: start ?? later(Date.parse(curve.due), every, times - 1) };
    case "window":
      return { value_curve: { ...curve, from: moved(curve.from), until: moved(curve.until) }, not_before: start ?? Date.parse(moved(curve.from)) };
    case "decay": {
      const not_before = start ?? later(done, every, 1);
      // Without a time of its own, its value falls from when it can start, not from when it was reported.
      return { value_curve: { ...curve, start_by: curve.start_by === undefined ? iso(not_before) : moved(curve.start_by) }, not_before };
    }
    case "standard":
    case "expedite":
      return { value_curve: curve, not_before: start ?? later(done, every, 1) };
  }
}
