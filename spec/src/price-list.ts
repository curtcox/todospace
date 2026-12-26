// Generated from pricing/costs.ts by `pnpm run prices`: change that, not this.
// In micro-dollars. read and written are the rows one unit covers.
export const PRICED_FOR = "Cloudflare Workers Paid";
/** How much of each is one unit. */
export const PRICE_UNITS = { waiting_s: 25, more_read: 5000, more_written: 10 } as const;
export const PRICES = {
  read_call: { microdollars: 13, cost: 7.91, margin: 0.337, read: 1000, written: 2, each: "look at tasks, events, alerts, workers or settings; or ask for work that finds none" },
  write_call: { microdollars: 35, cost: 21.01, margin: 0.345, read: 100, written: 10, each: "call that changes something, a heartbeat and a report on a lease included" },
  task_report: { microdollars: 43, cost: 26.1, margin: 0.338, read: 100, written: 25, each: "task reported, and part of one split up, beside the call" },
  work_lease: { microdollars: 45, cost: 27.3, margin: 0.338, read: 300, written: 20, each: "task given out, beside the call" },
  waiting: { microdollars: 12, cost: 6.92, margin: 0.37, read: 0, written: 0, each: "25 seconds, or part of them, that an ask or a stream waits for something to change" },
  more_read: { microdollars: 10, cost: 6.08, margin: 0.337, read: 0, written: 0, each: "5000 rows, or part of them, read beyond those a call covers: in organizations with thousands of open tasks" },
  more_written: { microdollars: 18, cost: 11, margin: 0.333, read: 0, written: 0, each: "10 rows, or part of them, written beyond those a call covers" },
  forecast: { microdollars: 10, cost: 5.69, margin: 0.38, read: 0, written: 0, each: "forecast worked out, beside the call" },
  message_call: { microdollars: 18, cost: 10.81, margin: 0.345, read: 100, written: 8, each: "message sent to SubEtha, about an alert or to wake idle workers, and each time it is asked whether someone acknowledged an alert, or told that they did" },
  dba_decision: { microdollars: 34, cost: 20.31, margin: 0.348, read: 0, written: 0, each: "time devicebasedauth.org is asked to decide a use of a credential, each look while an approval is waited for included" },
  funds: { microdollars: 37, cost: 22.26, margin: 0.344, read: 0, written: 0, each: "time money is set aside for the organization: at most every five minutes, while it is used" },
  public_org_month: { microdollars: 16852, cost: 10300, margin: 0.333, read: 0, written: 0, each: "month an organization is public, for the views of its page: making the page again after changes, at most every 15 minutes, is charged as a read and a forecast" },
  storage_month: { microdollars: 362, cost: 220.91, margin: 0.334, read: 0, written: 0, each: "megabyte the organization keeps for a month, its finished tasks and history included" },
} as const;
