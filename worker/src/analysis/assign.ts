// What ask_for_work gives a worker (PLAN §3.1, §5.5, §5.7), as a pure function checked against
// spec/vectors/assign.json. Until the scoring policy (PLAN §5.3) exists, the best task is the most
// important, then the one waiting longest.
import { ASK_LIMITS, capabilitiesOf, type TryAgainReason } from "@todospace/spec";
import { allowsQueue } from "./queues.ts";

/** An open task with every prerequisite met; not_before may still be in the future. A type, not an interface, so OrgDb reads it as a row. */
export type Candidate = {
  id: string;
  queue: string;
  /** Its capability signature. */
  needs: string;
  importance: number;
  created_at: number;
  est_p50_h: number | null;
  not_before: number | null;
};

/** A lease the worker already holds. */
export interface Held {
  lease: string;
  issued_at: number;
  /** Whether this call may work on it: one in a queue its credential does not reach counts, and stays where it is. */
  reachable: boolean;
}

export interface Ask {
  now: number;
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
  | { kind: "lease"; task: string; why: string }
  | { kind: "wait"; reason: TryAgainReason; retry_after_s: number };

const byBest = (a: Candidate, b: Candidate) => b.importance - a.importance || a.created_at - b.created_at || (a.id < b.id ? -1 : 1);

export function chooseWork(ask: Ask, held: readonly Held[], candidates: readonly Candidate[]): Choice {
  if (ask.available_until !== undefined && ask.available_until <= ask.now) return { kind: "wait", reason: "outside_availability", retry_after_s: ASK_LIMITS.retry_after_s };
  // At the limit, the worker gets back what it holds, longest held first, instead of anything new.
  if (held.length > 0 && held.length >= ask.limit) {
    const oldest = held.filter((h) => h.reachable).sort((a, b) => a.issued_at - b.issued_at || (a.lease < b.lease ? -1 : 1))[0];
    return oldest === undefined ? { kind: "wait", reason: "wip_limit_reached", retry_after_s: ASK_LIMITS.retry_after_s } : { kind: "resume", lease: oldest.lease };
  }

  const offered = new Set(ask.offered.map((n) => n.trim().toLowerCase()));
  const inQueues = candidates.filter((c) => allowsQueue(ask.queues ?? null, c.queue));
  const fits = inQueues.filter((c) => ask.max_effort_h === undefined || c.est_p50_h === null || c.est_p50_h <= ask.max_effort_h);
  const able = fits.filter((c) => capabilitiesOf(c.needs).every((n) => offered.has(n)));
  const isReady = (c: Candidate) => c.not_before === null || c.not_before <= ask.now;

  const best = able.filter(isReady).sort(byBest)[0];
  if (best !== undefined) {
    return { kind: "lease", task: best.id, why: `the most important ready task you can do (importance ${String(best.importance)}), waiting longest among equals` };
  }
  // Ask again when the next task this worker could do becomes ready, if that is sooner than the default.
  const soonest = Math.min(...able.map((c) => c.not_before ?? Infinity));
  const retry_after_s = Math.max(1, Math.min(ASK_LIMITS.retry_after_s, Math.ceil((soonest - ask.now) / 1000)));
  const reason: TryAgainReason = fits.some(isReady) ? "no_matching_capability" : "no_ready_work";
  return { kind: "wait", reason, retry_after_s };
}
