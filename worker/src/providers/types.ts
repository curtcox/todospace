// The interfaces todospace uses to reach outside services (PRINCIPLES §3.3.2). Each has a local
// stand-in (local.ts) and, in later phases, a real implementation.

/** tally, through the meter (PLAN §10). Amounts are integer micro-dollars. */
export interface Ledger {
  /** Reserve the worst-case cost before acting (PRINCIPLES §4.1.3). Idempotent by id. */
  reserve(r: { payer: string; id: string; sku: string; microdollars: number }): Promise<Reservation>;
  /** Settle a reservation to its actual cost, at most the reserved amount. */
  commit(id: string, microdollars: number): Promise<void>;
  /** Give a reservation back unspent. */
  release(id: string): Promise<void>;
}

export type Reservation =
  | { ok: true }
  | { ok: false; code: "allowance_exhausted"; required_microdollars: number; topup_url: string | null };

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
