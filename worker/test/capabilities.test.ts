// What a worker can do by what it offers, against the vectors any implementation must meet
// (spec/vectors/capabilities.json).
import { describe, expect, it } from "vitest";
import vectors from "@todospace/spec/vectors/capabilities.json" with { type: "json" };
import { withImplied } from "../src/analysis/capabilities.ts";

describe("capability vectors", () => {
  for (const v of vectors.cases) it(v.name, () => { expect(withImplied(vectors.declared, v.offered)).toEqual(v.all); });
});
