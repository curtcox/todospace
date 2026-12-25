// What ask_for_work gives a worker (PLAN §3.1, §5.5, §5.7), as a pure function checked against
// spec/vectors/assign.json. The tasks come in the order of their
// scores (worker/src/analysis/score.ts), and only as many are read as it takes to choose.
import { ASK_LIMITS, capabilitiesOf, type SystemRule, type TryAgainReason } from "@todospace/spec";
import { allowsQueue } from "./queues.ts";

/** An open task with every prerequisite met; not_before may still be in the future. A type, not an interface, so OrgDb reads it as a row. */
export type Candidate = {
  id: string;
  /** Its place in the order: higher goes first. */
  score_key: number;
  created_at: number;
  est_p50_h: number | null;
  not_before: number | null;
  /** The task it is a part of. */
  parent: string | null;
  /** The rule by which the system added it. */
  origin: SystemRule | null;
};

/** Tasks alike in who may be given them. */
export type Group = {
  queue: string;
  /** Their capability signature. */
  needs: string;
};

/** The open tasks with every prerequisite met. */
export interface ReadyTasks {
  /** Each group some of them are in, once. */
  groups: () => readonly Group[];
  /** Those in one group, the best first. */
  bestFirst: (group: Group) => Iterable<Candidate>;
}

/** How a task suits the worker asking, beside its score (PLAN §5.3). */
interface Suits {
  /** Added to its score_key. */
  bonus: number;
  /** Not to be given to them. */
  avoid: boolean;
}

/** How the tasks of a group suit them: each one, and the most any could gain. */
export type Fit = (group: Group) => { most: number; of: (task: Candidate) => Suits };
const NO_FIT: Fit = () => ({ most: 0, of: () => ({ bonus: 0, avoid: false }) });

/** Once there is a task to give, how many in its group are looked at for one that suits the worker better. */
const LOOK_AHEAD = 50;

/** A lease the worker already holds. */
export interface Held {
  lease: string;
  issued_at: number;
  /** Whether this call may work on it: one in a queue its credential does not reach counts, and stays where it is. */
  reachable: boolean;
}

export interface Ask {
  now: number;
  /** Whether the organization is, and so gives out nothing new. */
  paused?: boolean;
  /** Capability names offered now; matched case-insensitively. */
  offered: readonly string[];
  /** Only these queues, or those with a prefix ending in "*"; every queue when absent. */
  queues?: readonly string[];
  max_effort_h?: number;
  available_until?: number;
  /** How many leases the worker may hold at once. */
  limit: number;
}

export type Choice =
  | { kind: "resume"; lease: string }
  | { kind: "lease"; task: string }
  | { kind: "wait"; reason: TryAgainReason; retry_after_s: number; /** When the next task this worker could do becomes ready, if that is known. */ next_at: number | null };

export const byBest = (a: Candidate, b: Candidate) => b.score_key - a.score_key || a.created_at - b.created_at || (a.id < b.id ? -1 : 1);

export function chooseWork(ask: Ask, held: readonly Held[], tasks: ReadyTasks, fit: Fit = NO_FIT): Choice {
  if (ask.available_until !== undefined && ask.available_until <= ask.now) return { kind: "wait", reason: "outside_availability", retry_after_s: ASK_LIMITS.retry_after_s, next_at: null };
  // At the limit, the worker gets back what it holds, longest held first, instead of anything new.
  if (held.length > 0 && held.length >= ask.limit) {
    const oldest = held.filter((h) => h.reachable).sort((a, b) => a.issued_at - b.issued_at || (a.lease < b.lease ? -1 : 1))[0];
    return oldest === undefined ? { kind: "wait", reason: "wip_limit_reached", retry_after_s: ASK_LIMITS.retry_after_s, next_at: null } : { kind: "resume", lease: oldest.lease };
  }
  if (ask.paused === true) return { kind: "wait", reason: "organization_paused", retry_after_s: ASK_LIMITS.retry_after_s, next_at: null };

  const offered = new Set(ask.offered.map((n) => n.trim().toLowerCase()));
  const able = ({ needs }: Group) => capabilitiesOf(needs).every((n) => offered.has(n));
  const fits = (c: Candidate) => ask.max_effort_h === undefined || c.est_p50_h === null || c.est_p50_h <= ask.max_effort_h;
  /** The best for the worker in a group that is ready, and when the first of the others read on the way will be. */
  const look = (group: Group) => {
    const { most, of } = fit(group);
    let soonest = Infinity;
    let best: Candidate | undefined;
    let seen = 0;
    for (const c of tasks.bestFirst(group)) {
      // None after this can gain enough to go before it.
      if (best !== undefined && (c.score_key + most <= best.score_key || ++seen > LOOK_AHEAD)) break;
      if (!fits(c)) continue;
      if (c.not_before !== null && c.not_before > ask.now) {
        soonest = Math.min(soonest, c.not_before);
        continue;
      }
      const { bonus, avoid } = of(c);
      const theirs = { ...c, score_key: c.score_key + bonus };
      if (!avoid && (best === undefined || byBest(theirs, best) < 0)) best = theirs;
    }
    return { ready: best === undefined ? [] : [best], soonest };
  };

  // A group in another queue is passed over whole, however many tasks it has.
  const groups = tasks.groups().filter((g) => allowsQueue(ask.queues ?? null, g.queue));
  const looks = groups.filter(able).map(look);
  const best = looks.flatMap((l) => l.ready).sort(byBest)[0];
  if (best !== undefined) return { kind: "lease", task: best.id };
  // Ask again when the next task this worker could do becomes ready, if that is sooner than the default.
  const soonest = Math.min(...looks.map((l) => l.soonest));
  const retry_after_s = Math.max(1, Math.min(ASK_LIMITS.retry_after_s, Math.ceil((soonest - ask.now) / 1000)));
  const reason: TryAgainReason = groups.some((g) => !able(g) && look(g).ready.length > 0) ? "no_matching_capability" : "no_ready_work";
  return { kind: "wait", reason, retry_after_s, next_at: soonest === Infinity ? null : soonest };
}
