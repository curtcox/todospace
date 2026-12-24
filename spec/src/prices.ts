// What calls cost whoever pays for an organization (PLAN §10), in whole micro-dollars: a million to
// the US dollar. Each operation says which of these it is charged as, or why it is free
// (operation.ts). The amounts stand in until they are worked out from a cost model (^prices).

export const PRICES = {
  task_report: { microdollars: 50, each: "task reported, and part of one split up" },
  work_lease: { microdollars: 100, each: "task given out, which covers its heartbeats and its report" },
  read_call: { microdollars: 5, each: "look at tasks, events, alerts, workers or settings" },
  write_call: { microdollars: 10, each: "other change to a task, an alert or a setting" },
  dba_decision: { microdollars: 22, each: "time devicebasedauth.org is asked to decide a use of a credential, each look while an approval is waited for included" },
} as const satisfies Record<string, { microdollars: number; each: string }>;

export type Sku = keyof typeof PRICES;
export const SKUS = Object.keys(PRICES).filter((k): k is Sku => Object.hasOwn(PRICES, k));

/** Why a call was refused with payment_required (its reason). */
export const PAYMENT_REASONS = ["no_payer", "allowance_exhausted", "budget_reached", "member_budget_reached"] as const;
export type PaymentReason = (typeof PAYMENT_REASONS)[number];

const MICRO = 1_000_000;
/** Micro-dollars as people read them: at least cents, and no digit lost. */
export const dollars = (microdollars: number): string => `$${(microdollars / MICRO).toFixed(6).replace(/0{1,4}$/, "")}`;
export const fromDollars = (amount: number): number => Math.round(amount * MICRO);
