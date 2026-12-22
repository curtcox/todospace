// What ask_for_work gives a worker, against the vectors any implementation must meet
// (spec/vectors/assign.json).
import { describe, expect, it } from "vitest";
import vectors from "@todospace/spec/vectors/assign.json" with { type: "json" };
import { chooseWork, type Candidate, type ReadyTasks } from "../src/analysis/assign.ts";

/** Tasks in order, as the organization's index gives them. */
function inOrder(tasks: readonly (Candidate & { needs: string })[]): ReadyTasks {
  const sorted = [...tasks].sort((a, b) => b.score_key - a.score_key || a.created_at - b.created_at || (a.id < b.id ? -1 : 1));
  return { signatures: () => [...new Set(tasks.map((t) => t.needs))], bestFirst: (needs) => sorted.filter((t) => t.needs === needs) };
}

describe("assignment vectors", () => {
  for (const v of vectors.cases)
    it(v.name, () => {
      expect(chooseWork(v.ask, v.held, inOrder(v.candidates))).toMatchObject(v.choice);
    });
});
