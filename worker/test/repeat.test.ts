// The times of the next of a repeating task, against the vectors any implementation must meet
// (spec/vectors/repeat.json).
import { describe, expect, it } from "vitest";
import vectors from "@todospace/spec/vectors/repeat.json" with { type: "json" };
import { EVERY, VALUE_CURVE, validate, type ValueCurve } from "@todospace/spec";
import { nextOf } from "../src/analysis/repeat.ts";

const curve = (c: unknown): ValueCurve => {
  const { value, problems } = validate(VALUE_CURVE, c);
  expect(problems).toEqual([]);
  return value as ValueCurve;
};

describe("repeat vectors", () => {
  for (const v of vectors.cases)
    it(v.name, () => {
      expect(validate(EVERY, v.every).problems).toEqual([]);
      const next = nextOf({ every: v.every, value_curve: curve(v.value_curve), starts: v.starts === null ? null : Date.parse(v.starts) }, Date.parse(v.done));
      expect({ value_curve: curve(next.value_curve), not_before: new Date(next.not_before).toISOString() }).toEqual(v.next);
    });
});

it("an interval is 1 to 999 of a unit", () => {
  for (const every of ["0d", "02w", "1000d", "w2", "2 w", "2h", ""]) expect(validate(EVERY, every).problems, every).not.toEqual([]);
});
