// Lease rules (PLAN §5.6), as pure functions checked against spec/vectors/leases.json: how long a
// lease lasts, whether a call may act on it, which have expired, and how long a task waits to be
// retried.
import { DEFAULT_P90_RATIO, type LeasePolicy, type LeaseRefusal } from "@todospace/spec";

export interface Estimate {
  p50?: number | null;
  p90?: number | null;
}

export interface LeaseTerms {
  ttl_s: number;
  heartbeat_every_s: number;
}

/** The estimate's p90 (or p50 with the default spread) × factor, clamped; default_s with none. */
export function leaseTerms(est: Estimate, policy: LeasePolicy): LeaseTerms {
  const p90_h = est.p90 ?? (est.p50 != null ? est.p50 * DEFAULT_P90_RATIO : null);
  const wanted = p90_h != null ? p90_h * 3600 * policy.factor : policy.default_s;
  const ttl_s = Math.round(Math.min(policy.max_s, Math.max(policy.min_s, wanted)));
  return { ttl_s, heartbeat_every_s: Math.max(1, Math.floor(ttl_s / 3)) };
}

export interface LiveLease {
  worker: string;
  fence: number;
  expires_at: number;
}

/** Whether a call naming a lease and fence may act on it; null means it may. */
export function refuseLease(lease: LiveLease | null, call: { fence: number; actor: string }, now: number): LeaseRefusal | null {
  if (lease === null) return "no_lease";
  if (lease.worker !== call.actor) return "not_your_lease";
  if (call.fence !== lease.fence) return "stale_fence";
  if (now >= lease.expires_at) return "expired";
  return null;
}

/** Leases past their expiry, earliest first. */
export function expired<L extends { id: string; expires_at: number }>(leases: readonly L[], now: number): string[] {
  return leases.filter((l) => now >= l.expires_at).sort((a, b) => a.expires_at - b.expires_at).map((l) => l.id);
}

/** How long a task waits after its n-th expiry or failure (n ≥ 1): doubling from the base, capped. */
export function retryDelay_s(n: number, policy: LeasePolicy): number {
  return Math.min(policy.backoff_max_s, policy.backoff_base_s * 2 ** Math.max(0, n - 1));
}
