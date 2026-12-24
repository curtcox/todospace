// Work coming in and going out, against the vectors any implementation must meet (spec/vectors/flow.json).
import { describe, expect, it } from "vitest";
import { HOUR_MS } from "@todospace/spec";
import vectors from "@todospace/spec/vectors/flow.json" with { type: "json" };
import { flowByDay, took, type FlowFacts } from "../src/analysis/flow.ts";

describe("flow vectors", () => {
  for (const v of vectors.cases)
    it(v.name, () => {
      const days = flowByDay(v.facts as FlowFacts);
      expect(days.map((d) => [d.reported, d.reopened, d.done, d.cancelled, d.unfinished, d.in_progress])).toEqual(v.days);
    });
});

describe("how long tasks took", () => {
  it("is null for none, and otherwise what half, 85% and 95% took at most", () => {
    expect(took([])).toBeNull();
    expect(took([3 * HOUR_MS])).toEqual({ p50: 3, p85: 3, p95: 3 });
    expect(took(Array.from({ length: 101 }, (_, i) => (100 - i) * HOUR_MS))).toEqual({ p50: 50, p85: 85, p95: 95 });
  });
});
