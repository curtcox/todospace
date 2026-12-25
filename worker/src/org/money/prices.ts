// What a call costs, in lines: so many units of each kind, and what a call used beyond what those cover (PLAN §10).
import { oneOf, PRICE_UNITS, PRICES, type Sku, SKUS } from "@todospace/spec";
import type { OrgDb } from "../db.ts";

/** So many units of a kind. */
export type Line = readonly [Sku, number];

export const priceOf = (lines: readonly Line[]): number => lines.reduce((sum, [sku, units]) => sum + PRICES[sku].microdollars * units, 0);

/** What was used beyond what these cover. */
export function moreThan(lines: readonly Line[], used: OrgDb["used"]): Line[] {
  // A look again by a held call is charged for nothing else; what a look covers is still no more.
  const covered = (rows: "read" | "written") => Math.max(PRICES.read_call[rows], lines.reduce((sum, [sku, units]) => sum + PRICES[sku][rows] * units, 0));
  return [
    ["more_read", Math.ceil(Math.max(0, used.read - covered("read")) / PRICE_UNITS.more_read)],
    ["more_written", Math.ceil(Math.max(0, used.written - covered("written")) / PRICE_UNITS.more_written)],
  ];
}

export const isSku = oneOf(SKUS);
