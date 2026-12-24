import { describe, expect, it } from "vitest";
import { axisTop, cumulative } from "../src/chart.ts";

const day = (day: string, unfinished: number, change: { reported?: number; reopened?: number; done?: number; cancelled?: number }) => ({ day, reported: 0, reopened: 0, done: 0, cancelled: 0, in_progress: 0, unfinished, ...change });

describe("the flow chart", () => {
  it("counts what came, with what was left from before, and what went; between them is what is unfinished", () => {
    const days = [day("2026-12-01", 12, { reported: 3, done: 1 }), day("2026-12-02", 9, { done: 2, cancelled: 1 }), day("2026-12-03", 10, { reopened: 1 })];
    expect(cumulative(days)).toEqual([
      { day: "2026-12-01", came: 13, went: 1 },
      { day: "2026-12-02", came: 13, went: 4 },
      { day: "2026-12-03", came: 14, went: 4 },
    ]);
  });

  it("ends its axis on a round number with a whole half", () => {
    expect([0, 1, 3, 9, 10, 11, 45, 100, 101, 950].map(axisTop)).toEqual([2, 2, 4, 10, 10, 20, 60, 100, 200, 1000]);
  });
});
