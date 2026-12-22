// How ready tasks are ordered (PLAN §5.3), as pure functions checked against spec/vectors/score.json.
// A task's score is what waiting costs over how long the work takes, and it doubles for every
// aging_days the task has waited. So the time that passes multiplies every score alike and never
// changes the order: the logarithm, less the time of creation, is a key that can be stored and
// indexed. It changes only at the moments `until` gives (a deadline nearing), or when more work
// comes to wait for the task.
import { DAY_MS, HOUR_MS, type ScoringPolicy, type ValueCurveKind } from "@todospace/spec";

export interface Scored {
  importance: number;
  curve: { kind: ValueCurveKind; due?: number; start_by?: number; from?: number; until?: number };
  est_p50_h: number | null;
  created_at: number;
  /** How many open tasks wait for it, directly or not. */
  waiting: number;
}

/** What waiting costs just now, against a task of constant value; until when; and why, for people. */
interface Urgency {
  times: number;
  until: number | null;
  why: string | null;
}

export interface Score {
  /** Higher goes first. */
  key: number;
  /** When the key has to be worked out again; null for never. */
  until: number | null;
  why: string;
}

/** Less than this is not told apart. */
const SHORTEST_H = 0.25;
/** How much more a deadline counts as the last moment to start on it comes near, nearest first. */
const NEARING = [
  { days: 1, times: 8 },
  { days: 3, times: 4 },
  { days: 7, times: 2 },
] as const;
const EXPEDITE_TIMES = 16;
const DECAY_TIMES = 4;
/** For work that is worth nothing now: after everything else of its kind. */
const WORTHLESS_TIMES = 1 / 16;

const PLAIN: Urgency = { times: 1, until: null, why: null };

function byDeadline(due: number, work_ms: number, now: number, past: Urgency): Urgency {
  if (now >= due) return past;
  const start = due - work_ms;
  const near = NEARING.findIndex((s) => now >= start - s.days * DAY_MS);
  const step = NEARING[near];
  // The next change is the step after this one, or the deadline itself.
  const next = NEARING[(near < 0 ? NEARING.length : near) - 1];
  const until = next === undefined ? due : start - next.days * DAY_MS;
  return step === undefined ? { times: 1, until, why: null } : { times: step.times, until, why: `it has to be started within ${String(step.days)} day${step.days === 1 ? "" : "s"}` };
}

function urgency({ curve, created_at }: Scored, work_ms: number, now: number): Urgency {
  switch (curve.kind) {
    case "standard":
      return PLAIN;
    case "expedite":
      return { times: EXPEDITE_TIMES, until: null, why: "it is to be expedited" };
    case "decay": {
      const start = curve.start_by ?? created_at;
      return now < start ? { ...PLAIN, until: start } : { times: DECAY_TIMES, until: null, why: "it is losing value" };
    }
    case "deadline":
      return curve.due === undefined ? PLAIN : byDeadline(curve.due, work_ms, now, { ...PLAIN, why: "its deadline has passed" });
    case "window":
      if (curve.from !== undefined && now < curve.from) return { times: WORTHLESS_TIMES, until: curve.from, why: "it is worth nothing yet" };
      return curve.until === undefined ? PLAIN : byDeadline(curve.until, work_ms, now, { times: WORTHLESS_TIMES, until: null, why: "its time has passed" });
  }
}

export function scoreOf(task: Scored, policy: ScoringPolicy, now: number): Score {
  const hours = Math.max(SHORTEST_H, task.est_p50_h ?? policy.default_p50_h);
  const urgent = urgency(task, hours * HOUR_MS, now);
  const cost = 2 ** (task.importance - 1) * urgent.times * (1 + policy.per_waiting * task.waiting);
  const days = Math.floor((now - task.created_at) / DAY_MS);
  const why = [
    `importance ${String(task.importance)}`,
    ...(urgent.why !== null ? [urgent.why] : []),
    ...(task.waiting > 0 ? [`${String(task.waiting)} waiting for it`] : []),
    task.est_p50_h === null ? "no estimate" : `about ${String(task.est_p50_h)} h of work`,
    ...(days > 0 ? [`reported ${String(days)} day${days === 1 ? "" : "s"} ago`] : []),
  ].join(", ");
  return { key: Math.log2(cost / hours) - task.created_at / (policy.aging_days * DAY_MS), until: urgent.until, why };
}
