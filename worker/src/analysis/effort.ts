// How long several tasks take together (PLAN §4.1). Each estimate is a distribution, and the 90th
// percentile of a sum is less than the sum of the 90th percentiles, so they are added by simulation:
// each task's hours are drawn many times, and the totals sorted. The draws are the same each time,
// so the same tasks always give the same answer.
import { DEFAULT_P90_RATIO, type Effort } from "@todospace/spec";

export interface Estimate {
  p50?: number | null;
  p90?: number | null;
}

/** The estimate's p90, or its p50 with the default spread; null with neither. */
export const p90Of = (est: Estimate): number | null => est.p90 ?? (est.p50 != null ? est.p50 * DEFAULT_P90_RATIO : null);

/** The most of its values that are at most q of the whole, from sorted ones; between two, in proportion. */
export function quantile(sorted: ArrayLike<number>, q: number): number {
  const at = (sorted.length - 1) * q;
  const low = sorted[Math.floor(at)] ?? 0;
  return low + ((sorted[Math.ceil(at)] ?? low) - low) * (at - Math.floor(at));
}

/** Draws for each task. */
const DRAWS = 401;
/** Orders to take the draws in. A task takes one, from a place of its own, so tasks vary apart from each other. */
const ORDERS = 64;
/** How many standard deviations the 90th percentile is from the middle, in a normal distribution. */
const Z90 = 1.2815515655446004;
/** The least a task is taken to last, in hours: nothing has no spread. */
export const LEAST_H = 0.01;

/** Numbers from 0 to 1 that look random, the same each time (mulberry32). */
export function randomFrom(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** How many standard deviations from the middle a part p of a normal distribution is below: by bisection of its integral, for a table made once. */
function normalAt(p: number): number {
  // Zelen and Severo's approximation, good to 1e-7.
  const below = (z: number): number => {
    const t = 1 / (1 + 0.2316419 * Math.abs(z));
    const tail = (Math.exp((-z * z) / 2) / Math.sqrt(2 * Math.PI)) * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
    return z > 0 ? 1 - tail : tail;
  };
  let [low, high] = [-6, 6];
  for (let i = 0; i < 40; i++) {
    const mid = (low + high) / 2;
    if (below(mid) < p) low = mid;
    else high = mid;
  }
  return (low + high) / 2;
}

interface Tables {
  /** Values of a normal distribution, spread evenly over it, so that one task's own percentiles come out as estimated. */
  normal: Float64Array;
  orders: Uint16Array[];
}
let tables: Tables | undefined;
function made(): Tables {
  if (tables !== undefined) return tables;
  const random = randomFrom(1);
  const normal = Float64Array.from({ length: DRAWS }, (_, i) => normalAt((i + 0.5) / DRAWS));
  const orders = Array.from({ length: ORDERS }, () => {
    const order = Uint16Array.from({ length: DRAWS }, (_, i) => i);
    for (let i = DRAWS - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      const kept = order[i] ?? 0;
      order[i] = order[j] ?? 0;
      order[j] = kept;
    }
    return order;
  });
  return (tables = { normal, orders });
}

const rounded = (h: number): number => Math.round(h * 10) / 10;

/** Effort being added up. */
export class Total {
  private readonly sums = new Float64Array(DRAWS);
  private unestimated = 0;

  add(hours: Float64Array | null): void {
    if (hours === null) this.unestimated++;
    else for (let i = 0; i < DRAWS; i++) this.sums[i] = (this.sums[i] ?? 0) + (hours[i] ?? 0);
  }

  get effort(): Effort {
    const sorted = this.sums.slice().sort();
    return { p50_h: rounded(quantile(sorted, 0.5)), p90_h: rounded(quantile(sorted, 0.9)), unestimated: this.unestimated };
  }
}

/** Hours an estimate allows, spread evenly over how likely they are. */
export function spreadOf(est: { p50: number; p90?: number | null }): Float64Array {
  const p50 = Math.max(LEAST_H, est.p50);
  const deviation = Math.log(Math.max(1, (p90Of(est) ?? p50) / p50)) / Z90;
  return made().normal.map((z) => p50 * Math.exp(deviation * z));
}

/** What draws each task's hours, to add to the totals it counts in; null with no estimate. */
export function drawing(): (est: Estimate) => Float64Array | null {
  const { orders } = made();
  const random = randomFrom(2);
  const spreads = new Map<string, Float64Array>();
  const drawn = new Float64Array(DRAWS);
  return (est) => {
    const p90 = p90Of(est);
    if (est.p50 == null || p90 === null) return null;
    const key = `${String(est.p50)} ${String(p90)}`;
    let spread = spreads.get(key);
    if (spread === undefined) {
      spread = spreadOf({ p50: est.p50, p90 });
      spreads.set(key, spread);
    }
    const order = orders[Math.floor(random() * ORDERS)];
    const from = Math.floor(random() * DRAWS);
    for (let i = 0; i < DRAWS; i++) drawn[i] = spread[order?.[(i + from) % DRAWS] ?? 0] ?? 0;
    return drawn;
  };
}
