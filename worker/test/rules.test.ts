// Which tasks the system adds about one that failed, against the vectors any implementation must meet
// (spec/vectors/rules.json).
import { describe, expect, it } from "vitest";
import vectors from "@todospace/spec/vectors/rules.json" with { type: "json" };
import { RULE_POLICY_DEFAULTS, SYSTEM_RULES } from "@todospace/spec";
import { RULES, rulesDue, type BadEnd } from "../src/analysis/rules.ts";

describe("rule vectors", () => {
  it("state the defaults spec declares", () => {
    expect(vectors.policy).toEqual(RULE_POLICY_DEFAULTS);
  });
  for (const v of vectors.cases)
    it(v.name, () => {
      expect(rulesDue(v.ends as BadEnd[], v.last, vectors.policy)).toEqual(v.due);
      const never = { ...vectors.policy, decompose_after: 0, research_after: 0, experiment_after: 0, root_cause_after: 0 };
      expect(rulesDue(v.ends as BadEnd[], v.last, never)).toEqual([]);
    });
});

it("each rule has something that makes it act", () => {
  expect(SYSTEM_RULES.filter((r) => RULES[r].failures === null && RULES[r].longer_than === null && RULES[r].outsiders === null && RULES[r].tagged === null)).toEqual([]);
});
