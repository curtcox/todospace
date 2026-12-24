import { describe, expect, it } from "vitest";
import { quotedValues, repeatedRules } from "../src/sql-sets.ts";

const texts = (...all: string[]) => all.map((text, i) => ({ file: "worker/src/org/a.ts", line: i + 1, text }));

describe("quotedValues", () => {
  const sets = new Map([["open", ["TaskState"]], ["failed", ["TaskState", "AttemptOutcome"]]]);
  it("finds closed-set values quoted in SQL, once for each text", () => {
    const found = quotedValues(texts("state = 'open' OR state = 'open'", "outcome IN ('failed', 'x')", "state = ?", "it is open"), sets);
    expect(found.map((f) => f.split(" value")[0])).toEqual(["worker/src/org/a.ts:1: 'open' is a TaskState", "worker/src/org/a.ts:2: 'failed' is a TaskState / AttemptOutcome"]);
  });
});

describe("repeatedRules", () => {
  it("finds conditions that go together in two queries, whatever their order, table or spacing", () => {
    const [problem, ...more] = repeatedRules(texts("SELECT 1 FROM tasks WHERE state = 'open' AND unmet = 0", "SELECT 2 FROM tasks t WHERE t.id = ? AND t.unmet = 0\n AND t.state = 'open' ORDER BY id"));
    expect(more).toEqual([]);
    expect(problem).toMatch(/^"state = 'open' AND unmet = 0" is a rule written in worker\/src\/org\/a\.ts:1, worker\/src\/org\/a\.ts:2/);
  });
  it("reads those made from a set too", () => {
    expect(repeatedRules(texts('${stateIs("open")} AND unmet = 0', 'x WHERE ${stateIs("open")} AND unmet = 0'))).toHaveLength(1);
  });
  it("leaves out lookups, which are told what to find, and prose", () => {
    expect(repeatedRules(texts("a WHERE task_id = ? AND via IS NULL", "b WHERE task_id = ? AND via IS NULL", "this AND that", "this AND that"))).toEqual([]);
  });
});
