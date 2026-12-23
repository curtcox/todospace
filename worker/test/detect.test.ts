// What the system finds wrong, against the vectors any implementation must meet (spec/vectors/detectors.json).
import { describe, expect, it } from "vitest";
import vectors from "@todospace/spec/vectors/detectors.json" with { type: "json" };
import { DETECTOR_POLICY_DEFAULTS } from "@todospace/spec";
import { detect, type Facts } from "../src/analysis/detect.ts";

describe("detector vectors", () => {
  it("state the defaults spec declares", () => {
    expect(vectors.policy).toEqual(DETECTOR_POLICY_DEFAULTS);
  });
  for (const v of vectors.cases)
    it(v.name, () => {
      const facts = { ...vectors.nothing, ...v.facts } as Facts;
      expect(detect(facts, vectors.policy).map((f) => [f.detector, f.subject])).toEqual(v.finds);
      expect(detect(facts, { ...vectors.policy, unassignable_h: 0, failing_after: 0, untaken_h: 0, growth_ratio: 0 })).toEqual([]);
    });
});
