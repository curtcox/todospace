// The interfaces todospace uses to reach outside services (PRINCIPLES §3.3.2). Each has a local
// stand-in (local.ts) and, in later phases, a real implementation.

/** tally, through the meter (PLAN §10). Amounts are integer micro-dollars; a payer is the member id organizations know. */
export interface Ledger {
  /** Reserve before acting (PRINCIPLES §4.1.3): so much, or what the payer has if that is at least atLeast. Idempotent by id. Throws when the ledger cannot say. */
  reserve(r: { payer: string; id: string; microdollars: number; atLeast: number }): Promise<Reservation>;
  /** Settle a reservation to its actual cost, at most the reserved amount, giving back the rest. One settled before, or never made, is left as it is. */
  commit(r: { payer: string; id: string }, microdollars: number): Promise<void>;
  /** What the payer still allows; null when there is no limit, or it cannot be read now. */
  allowance(payer: string): Promise<number | null>;
}

export type Reservation =
  | { ok: true; microdollars: number }
  /** The payer allows too little; where they can allow more. */
  | { ok: false; topup_url: string | null };

/** SubEtha topics (PLAN §5.10, §8.6). */
export interface Messaging {
  publish(m: { topic: string; title: string; body?: string; priority: 1 | 2 | 3 | 4 | 5; tags?: string[]; click?: string; idempotencyKey: string }): Promise<{ id: string }>;
}

/** cronly jobs (PLAN §5.0). */
export interface Scheduler {
  putJob(j: { name: string; cron: string; timezone: string; url: string }): Promise<void>;
  deleteJob(name: string): Promise<void>;
}

/** HashBin, for 256t content (PLAN §8.8). Content there is public. */
export interface Content {
  publish(bytes: Uint8Array, opts: { retentionMonths: number }): Promise<{ cid: string }>;
}

export interface Providers {
  ledger: Ledger;
  messaging: Messaging;
  scheduler: Scheduler;
  content: Content;
}
