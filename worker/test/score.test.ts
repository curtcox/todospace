// The order of ready tasks, against the vectors any implementation must meet (spec/vectors/score.json).
import { describe, expect, it } from "vitest";
import vectors from "@todospace/spec/vectors/score.json" with { type: "json" };
import { DAY_MS, SCORING_POLICY_DEFAULTS } from "@todospace/spec";
import { scoreOf, type Scored } from "../src/analysis/score.ts";

const { now, cases, defaults } = vectors;
type Task = Scored & { id: string };
const orderAt = (tasks: readonly Task[], at: number) => tasks.map((t) => ({ id: t.id, key: scoreOf(t, defaults, at).key })).sort((a, b) => b.key - a.key).map((t) => t.id);

describe("score vectors", () => {
  it("state the defaults spec declares", () => {
    expect(defaults).toEqual(SCORING_POLICY_DEFAULTS);
  });
  for (const v of cases)
    it(v.name, () => {
      const tasks = v.tasks as Task[];
      expect(orderAt(tasks, now)).toEqual(v.order);
      for (const [id, until] of Object.entries(v.until)) expect(scoreOf(tasks.find((t) => t.id === id)!, defaults, now).until, id).toBe(until);
    });
});

it("a key holds until the time it gives, and not after", () => {
  for (const t of cases.flatMap((v) => v.tasks as Task[])) {
    let at = now;
    for (let steps = 0; ; steps++) {
      expect(steps, t.id).toBeLessThan(6);
      const { key, until } = scoreOf(t, defaults, at);
      expect(scoreOf(t, defaults, (until ?? at + 1000 * DAY_MS) - 1).key, t.id).toBe(key);
      if (until === null) break;
      expect(until).toBeGreaterThan(at);
      expect(scoreOf(t, defaults, until).key, t.id).not.toBe(key);
      at = until;
    }
  }
});
