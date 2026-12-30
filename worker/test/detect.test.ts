// What the system finds wrong, against the vectors any implementation must meet (spec/vectors/detectors.json).
import { describe, expect, it } from "vitest";
import vectors from "@todospace/spec/vectors/detectors.json" with { type: "json" };
import answers from "@todospace/spec/vectors/answers.json" with { type: "json" };
import waits from "@todospace/spec/vectors/waits.json" with { type: "json" };
import markers from "@todospace/spec/vectors/markers.json" with { type: "json" };
import { DETECTORS, DETECTOR_POLICY_DEFAULTS, type DetectorPolicy } from "@todospace/spec";
import { answerIn } from "../src/analysis/answers.ts";
import { NOTHING, detect, lookedAt, type Facts } from "../src/analysis/detect.ts";
import { waitIn } from "../src/analysis/waits.ts";
import { markerIn } from "../src/analysis/markers.ts";


describe("detector vectors", () => {
  it("state the defaults spec declares", () => {
    expect(vectors.policy).toEqual(DETECTOR_POLICY_DEFAULTS);
  });
  for (const v of vectors.cases)
    it(v.name, () => {
      const facts = { ...vectors.nothing, ...v.facts } as Facts;
      expect(detect(facts, vectors.policy).map((f) => [f.detector, f.subject])).toEqual(v.finds);
    });
  it("start from nothing wrong", () => {
    expect(vectors.nothing).toEqual(NOTHING);
  });
  it("need only what the detectors that are on look at", () => {
    const { active_h, recent_h, growth_min, growth_h, slow_min, bad_min } = vectors.policy;
    const off = { ...Object.fromEntries(Object.keys(vectors.policy).map((k) => [k, 0])), active_h, recent_h, growth_min, growth_h, slow_min, bad_min } as DetectorPolicy;
    expect([...lookedAt(off)]).toEqual([]);
    for (const v of vectors.cases) expect(detect({ ...vectors.nothing, ...v.facts } as Facts, off)).toEqual([]);
    expect([...lookedAt({ ...off, too_fast_s: 5 })]).toEqual(["ended"]);
    expect([...lookedAt(vectors.policy)].sort()).toEqual(Object.keys(NOTHING).sort());
  });
  it("have every detector find something", () => {
    expect([...new Set(vectors.cases.flatMap((v) => v.finds.map(([d]) => d)))].sort()).toEqual([...DETECTORS].sort());
  });
});

it("text that steers its reader is marked, and says how", () => {
  for (const [text, how] of markers.cases) expect(markerIn(text ?? ""), text ?? "").toBe(how);
});

describe("what is said of a decision", () => {
  for (const [said, answer] of answers.cases as [string[], string | null][])
    it(`${said.slice(1).join(" / ") || (said[0] ?? "nothing")}: ${answer === null ? "no answer" : "answered"}`, () => {
      expect(answerIn(said)).toBe(answer);
    });
});

describe("what is said of a task that could be done", () => {
  for (const [said, wait] of waits.cases as [string[], string | null][])
    it(`${said.join(" / ") || "nothing"}: ${wait === null ? "goes on" : "waits"}`, () => {
      expect(waitIn(said, waits.today)).toBe(wait);
    });
});
