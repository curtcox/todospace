import { describe, expect, it } from "vitest";
import { POLICY } from "../../pricing/costs.ts";
import { files, outsideBand, priceOf } from "../src/prices.ts";

describe("prices from costs", () => {
  it("are the least that leave the margin aimed at", () => {
    for (const cost of [0.5, 7.9, 21, 1000]) {
      const { microdollars, margin } = priceOf(cost);
      const left = (price: number) => 1 - (cost + price * POLICY.ledger) / (price * POLICY.kept);
      expect(Number.isInteger(microdollars)).toBe(true);
      expect(left(microdollars)).toBeGreaterThanOrEqual(POLICY.target);
      if (microdollars > 1) expect(left(microdollars - 1)).toBeLessThan(POLICY.target);
      expect(margin).toBeCloseTo(left(microdollars), 3);
    }
  });

  it("are not made from a cost that is missing", () => {
    for (const cost of [0, -1, NaN, Infinity]) expect(() => priceOf(cost)).toThrow("above 0");
  });

  it("fail under the floor, and over the ceiling unless it says why", () => {
    const of = (margin: number, above?: string) => outsideBand({ x: { microdollars: 10, cost: 5, margin, above } });
    expect(of(0.149)[0]).toContain("under the floor of 15.0%");
    expect(of(0.15)).toEqual([]);
    expect(of(0.5)).toEqual([]);
    expect(of(0.51)[0]).toContain("say why");
    expect(of(0.51, "a tiny price rounds up")).toEqual([]);
    expect(of(0.1, "a reason is no excuse")).toHaveLength(1);
  });

  it("are written for the code and for people", () => {
    expect(Object.keys(files())).toEqual(["spec/src/price-list.ts", "pricing/prices.md"]);
  });
});
