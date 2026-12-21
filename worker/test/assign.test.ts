// What ask_for_work gives a worker, against the vectors any implementation must meet
// (spec/vectors/assign.json).
import { describe, expect, it } from "vitest";
import vectors from "@todospace/spec/vectors/assign.json" with { type: "json" };
import { chooseWork } from "../src/analysis/assign.ts";

describe("assignment vectors", () => {
  for (const v of vectors.cases)
    it(v.name, () => {
      expect(chooseWork(v.ask, v.held, v.candidates)).toMatchObject(v.choice);
    });
});
