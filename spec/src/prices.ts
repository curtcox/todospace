// What calls cost whoever pays for an organization (PLAN §10), in whole micro-dollars: a million to
// the US dollar. The prices are generated from what it costs to run (pricing/costs.ts). Each operation
// says which it is charged as, or why it is free (operation.ts).
import { PRICES } from "./price-list.ts";

export type Sku = keyof typeof PRICES;
export const SKUS = Object.keys(PRICES).filter((k): k is Sku => Object.hasOwn(PRICES, k));

/** Why a call was refused with payment_required (its reason). */
export const PAYMENT_REASONS = ["no_payer", "allowance_exhausted", "budget_reached", "member_budget_reached"] as const;
export type PaymentReason = (typeof PAYMENT_REASONS)[number];

const MICRO = 1_000_000;
/** Micro-dollars as people read them: at least cents, and no digit lost. */
export const dollars = (microdollars: number): string => `$${(microdollars / MICRO).toFixed(6).replace(/0{1,4}$/, "")}`;
export const fromDollars = (amount: number): number => Math.round(amount * MICRO);
