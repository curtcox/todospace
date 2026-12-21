// Readiness against the vectors any implementation must meet (spec/vectors/readiness.json).
import { describe, expect, it } from "vitest";
import vectors from "@todospace/spec/vectors/readiness.json" with { type: "json" };
import type { TaskState } from "@todospace/spec";
import { findCycle, readiness, walk, type Graph } from "../src/analysis/readiness.ts";

interface VTask { id: string; state: string; parent?: string; not_before?: number }
const graph = (tasks: VTask[], edges: string[][]): Graph => ({
  tasks: tasks.map((t) => ({ ...t, state: t.state as TaskState })),
  edges: edges.map(([a, b]) => [a ?? "", b ?? ""] as const),
});

describe("readiness vectors", () => {
  for (const v of vectors.readiness) {
    it(v.name, () => {
      const r = readiness(graph(v.tasks, v.edges), v.now);
      expect(r).toEqual({ unmet: v.unmet, views: v.views, rollup: v.rollup });
    });
  }
});

describe("cycle vectors", () => {
  for (const v of vectors.cycles) {
    it(v.name, () => {
      const before = graph(v.tasks, v.edges);
      const added = v.add.map(([a, b]) => [a ?? "", b ?? ""] as const);
      const cycle = findCycle(added, walk(before));
      expect(cycle !== null).toBe(v.cyclic);
      if (cycle === null) return;
      // Each step of the reported path is a wait in the graph with the new edges, and it closes.
      const after = walk({ tasks: before.tasks, edges: [...before.edges, ...added] });
      expect(cycle[0]).toBe(cycle.at(-1));
      for (let i = 1; i < cycle.length; i++) expect([...after.waitsFor(cycle[i - 1] ?? "")]).toContain(cycle[i]);
    });
  }
});
