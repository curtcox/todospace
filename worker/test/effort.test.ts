// Adding up estimates (worker/src/analysis/effort.ts), against what is known of them: one task's
// own percentiles, sums of alike tasks, and a long simulation with draws of its own.
import { describe, expect, it } from "vitest";
import { MOST, OPERATIONS, validate } from "@todospace/spec";
import { Total, drawing, quantile, type Estimate } from "../src/analysis/effort.ts";

const together = (tasks: readonly Estimate[]) => {
  const [total, draw] = [new Total(), drawing()];
  for (const t of tasks) total.add(draw(t));
  return total.effort;
};

/** The same sum, simulated plainly. */
function simulated(tasks: readonly { p50: number; p90: number }[]): { p50: number; p90: number } {
  let seed = 7;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const normal = () => Math.sqrt(-2 * Math.log(random())) * Math.cos(2 * Math.PI * random());
  const sums = Float64Array.from({ length: 20_000 }, () => tasks.reduce((sum, t) => sum + t.p50 * Math.exp((Math.log(t.p90 / t.p50) / 1.28155) * normal()), 0)).sort();
  return { p50: quantile(sums, 0.5), p90: quantile(sums, 0.9) };
}

type Case = [string, { p50: number; p90: number }[]];

describe("effort", () => {
  it("is a task's own estimate for one, with the default spread if it has none", () => {
    expect(together([{ p50: 2, p90: 5 }])).toEqual({ p50_h: 2, p90_h: 5, unestimated: 0 });
    expect(together([{ p50: 3, p90: null }])).toEqual({ p50_h: 3, p90_h: 6, unestimated: 0 });
  });

  it("is nothing for no tasks, and counts those without an estimate", () => {
    expect(together([])).toEqual({ p50_h: 0, p90_h: 0, unestimated: 0 });
    expect(together([{ p50: 1 }, { p50: null, p90: null }]).unestimated).toBe(1);
    expect(together([{ p50: 0, p90: 0 }]).p90_h).toBe(0);
  });

  const cases: Case[] = [
    ["two alike", Array.from({ length: 2 }, () => ({ p50: 4, p90: 12 }))],
    ["many alike", Array.from({ length: 100 }, () => ({ p50: 1, p90: 2 }))],
    ["one uncertain among sure ones", [...Array.from({ length: 10 }, () => ({ p50: 2, p90: 3 })), { p50: 1, p90: 100 }]],
  ];
  for (const [name, tasks] of cases)
    it(`agrees with a long simulation: ${name}`, () => {
      const [got, want] = [together(tasks), simulated(tasks)];
      expect(Math.abs(got.p50_h / want.p50 - 1)).toBeLessThan(0.05);
      expect(Math.abs(got.p90_h / want.p90 - 1)).toBeLessThan(0.1);
      // Less than the 90th percentiles added up.
      expect(got.p90_h).toBeLessThan(tasks.reduce((sum, t) => sum + t.p90, 0));
    });

  it("is a number however long and unsure the tasks are, as far as an estimate may go", () => {
    const { p50_h, p90_h } = together(Array.from({ length: 1000 }, () => ({ p50: 0, p90: MOST.estimate_h })));
    expect([p50_h, p90_h].every(Number.isFinite)).toBe(true);
    const op = OPERATIONS.find((o) => o.name === "report_needed");
    const problems = (p50: number) => (op ? validate(op.input, { organization: `org_${"0".repeat(26)}`, tasks: [{ title: "T", est: { p50 } }] }).problems : null);
    expect(problems(MOST.estimate_h)).toEqual([]);
    expect(problems(MOST.estimate_h + 1)).not.toEqual([]);
  });

  it("is the same each time", () => {
    const tasks = Array.from({ length: 30 }, (_, i) => ({ p50: 1 + (i % 4), p90: 9 }));
    expect(together(tasks)).toEqual(together(tasks));
  });
});
