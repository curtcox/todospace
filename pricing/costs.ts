// What it costs to run todospace, from which its prices are generated (PLAN §10, PRINCIPLES §4.2.3):
// `pnpm run prices` writes spec/src/price-list.ts and pricing/prices.md, and check:repo fails when they
// are out of date or a margin is under the floor. Whoever runs an instance on other terms changes
// this file and generates prices of their own (PRINCIPLES §4.1.5).
//
// Costs are the most a unit can be expected to cost. Rows are counted by worker/test/org/costs.test.ts, which
// fails when an operation uses more than is said here. Times are estimates, to be checked against the
// first invoices.

/** Where these costs hold. */
export const PLATFORM = "Cloudflare Workers Paid";

/**
 * List prices in micro-dollars, leaving out what the plan includes, as cronly and SubEtha have
 * them (cronly docs/business/pricing.md, checked there 2026-11-15).
 */
export const RATES = {
  worker_request: 0.3,
  worker_cpu_ms: 0.02,
  object_request: 0.15,
  /** A Durable Object's 128 MB for a second, while it works or holds a call. */
  object_second: 1.5625,
  row_written: 1,
  row_read: 0.001,
  /** A megabyte in an object's SQLite for a month. */
  stored_mb_month: 200,
  /** devicebasedauth.org's own price for a decision. */
  dba_decision: 18,
} as const;

type Use = Partial<Record<keyof typeof RATES, number>>;

export const POLICY = {
  /** The part of a price kept after refunds and disputes (PRINCIPLES §4.2). */
  kept: 0.92,
  /** tally's share of a price, for settling it. */
  ledger: 0.0021,
  /** No price may leave less than this (PRINCIPLES §4.2.1). */
  floor: 0.15,
  /** One that leaves more needs a reason (PRINCIPLES §4.2.2). */
  ceiling: 0.5,
  /** Prices are the least that leave this: what cronly, DBA and HashBin keep until their reserves are full (PRINCIPLES §4.2.1). */
  target: 1 / 3,
} as const;

/** Any call: the request, checking who makes it (a proof kept against replay, and later removed), and its charge (the funds, and a line of what was spent). */
const CALL: Use = { worker_request: 1, worker_cpu_ms: 10, object_request: 2, object_second: 0.05, row_written: 4, row_read: 30 };
/** What a change leaves besides itself: its reply for a retry with an index, both later removed; when to look for what is wrong; an alarm. */
const CHANGE: Use = { row_written: 6 };
/** Another line of what was spent, for what a call is charged beside itself. */
const LINE: Use = { row_written: 1 };

/** How much of each is one unit. */
export const UNITS = { waiting_s: 25, more_read: 5000, more_written: 10 } as const;

/** A look each second while something waits (worker/src/ops/waiting.ts). The object keeps no timer, so it is billed for the look and not for the time between. */
const LOOKS: Use = { object_request: UNITS.waiting_s, object_second: UNITS.waiting_s * 0.002, worker_cpu_ms: UNITS.waiting_s * 0.2 };
/** Asking again at the end and after changes, some three times: checking the caller, and charging the funds. */
const AGAIN: Use = { object_request: 3, object_second: 0.03, worker_cpu_ms: 10, row_read: 300, row_written: 1 };

/** The website's page, sent by the Worker so that plain HTTP goes to HTTPS (worker/src/https.ts). Its scripts and styles are sent without the Worker, free. */
const PAGES = (views: number): Use => ({ worker_request: views, worker_cpu_ms: views * 0.5 });

export interface Cost {
  each: string;
  uses: readonly Use[];
  /** The rows one unit pays for in the organization's tables; more are charged as more_read and more_written. */
  rows?: { read: number; written: number };
  /** Why its margin may be over the ceiling. */
  above?: string;
}

export const COSTS = {
  read_call: { each: "look at tasks, events, alerts, workers or settings; or ask for work that finds none", uses: [CALL], rows: { read: 1000, written: 2 } },
  write_call: { each: "call that changes something, a heartbeat and a report on a lease included", uses: [CALL, CHANGE], rows: { read: 100, written: 10 } },
  task_report: { each: "task reported, and part of one split up, beside the call", uses: [LINE], rows: { read: 100, written: 25 } },
  work_lease: { each: "task given out, beside the call", uses: [LINE, CHANGE], rows: { read: 300, written: 20 } },
  waiting: { each: `${UNITS.waiting_s} seconds, or part of them, that an ask or a stream waits for something to change`, uses: [LINE, LOOKS, AGAIN] },
  more_read: { each: `${UNITS.more_read} rows, or part of them, read beyond those a call covers: in organizations with thousands of open tasks`, uses: [LINE, { row_read: UNITS.more_read, object_second: 0.05 }] },
  more_written: { each: `${UNITS.more_written} rows, or part of them, written beyond those a call covers`, uses: [LINE, { row_written: UNITS.more_written }] },
  // At most: some two seconds were measured for 10,000 tasks, the most it takes, and under one for a thousand (worker/src/analysis/forecast.ts plays out fewer runs of more tasks).
  forecast: { each: "forecast worked out, beside the call", uses: [LINE, { object_second: 3 }] },
  // The object works while SubEtha answers, which is at most a second as a rule.
  message_call: { each: "message sent to SubEtha, about an alert or to wake idle workers, and each time it is asked whether someone acknowledged an alert, or told that they did", uses: [LINE, { object_request: 1, object_second: 1 }], rows: { read: 100, written: 8 } },
  dba_decision: { each: "time devicebasedauth.org is asked to decide a use of a credential, each look while an approval is waited for included", uses: [{ dba_decision: 1, object_request: 2, row_written: 2, row_read: 10 }] },
  // Here: the reservation written, opened, closed and removed, an alarm, what is owed cleared. At the
  // payer's meter: reserving, settling and sending on, each some rows and an alarm.
  funds: { each: "time money is set aside for the organization: at most every five minutes, while it is used", uses: [LINE, { object_request: 5, worker_request: 1, object_second: 0.1, row_written: 20, row_read: 50 }] },
  // Visitors reach the Worker and one row of the directory, never the object. The views it covers are a guess at the most a month has; the limit on each address holds the rest.
  public_org_month: { each: "month an organization is public, for the views of its page: making the page again after changes, at most every 15 minutes, is charged as a read and a forecast", uses: [{ worker_request: 30_000, worker_cpu_ms: 60_000, row_read: 100_000 }, PAGES(30_000)] },
  // With the weekly alarm that works it out, some five times a month.
  storage_month: { each: "megabyte the organization keeps for a month, its finished tasks and history included", uses: [{ stored_mb_month: 1 }, { object_request: 5, row_written: 20, object_second: 0.1 }] },
} as const satisfies Record<string, Cost>;
