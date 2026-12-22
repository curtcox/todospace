// What ask_for_work gives a worker, against the vectors any implementation must meet
// (spec/vectors/assign.json).
import { describe, expect, it } from "vitest";
import vectors from "@todospace/spec/vectors/assign.json" with { type: "json" };
import { chooseWork, type Candidate, type Group, type ReadyTasks } from "../src/analysis/assign.ts";

/** Tasks in order, as the organization's index gives them. */
function inOrder(tasks: readonly (Candidate & Group)[]): ReadyTasks {
  const sorted = [...tasks].sort((a, b) => b.score_key - a.score_key || a.created_at - b.created_at || (a.id < b.id ? -1 : 1));
  const groups = new Map(tasks.map(({ queue, needs }) => [`${queue} ${needs}`, { queue, needs }]));
  return { groups: () => [...groups.values()], bestFirst: (g) => sorted.filter((t) => t.queue === g.queue && t.needs === g.needs) };
}

describe("assignment vectors", () => {
  for (const v of vectors.cases)
    it(v.name, () => {
      expect(chooseWork(v.ask, v.held, inOrder(v.candidates))).toMatchObject(v.choice);
    });
});
