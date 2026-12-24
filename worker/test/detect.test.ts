// What the system finds wrong, against the vectors any implementation must meet (spec/vectors/detectors.json).
import { describe, expect, it } from "vitest";
import vectors from "@todospace/spec/vectors/detectors.json" with { type: "json" };
import markers from "@todospace/spec/vectors/markers.json" with { type: "json" };
import { DETECTORS, DETECTOR_POLICY_DEFAULTS } from "@todospace/spec";
import { detect, type Facts } from "../src/analysis/detect.ts";
import { markerIn } from "../src/analysis/markers.ts";

/** Every setting that turns one off. */
const OFF = { ...vectors.policy, unassignable_h: 0, failing_after: 0, untaken_h: 0, growth_ratio: 0, starved_h: 0, held_ratio: 0, slow_ratio: 0, late_chance: 0, after_cancelled: 0, split_levels: 0, bad_ratio: 0, reopened_after: 0, steering: 0, burst_an_hour: 0, too_fast_s: 0, before_revoked_h: 0 };

describe("detector vectors", () => {
  it("state the defaults spec declares", () => {
    expect(vectors.policy).toEqual(DETECTOR_POLICY_DEFAULTS);
  });
  for (const v of vectors.cases)
    it(v.name, () => {
      const facts = { ...vectors.nothing, ...v.facts } as Facts;
      expect(detect(facts, vectors.policy).map((f) => [f.detector, f.subject])).toEqual(v.finds);
      expect(detect(facts, OFF)).toEqual([]);
    });
  it("have every detector find something", () => {
    expect([...new Set(vectors.cases.flatMap((v) => v.finds.map(([d]) => d)))].sort()).toEqual([...DETECTORS].sort());
  });
});

it("text that steers its reader is marked, and says how", () => {
  for (const [text, how] of markers.cases) expect(markerIn(text ?? ""), text ?? "").toBe(how);
});
