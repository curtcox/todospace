import { describe, expect, it } from "vitest";
import { MEASURES, compare } from "../src/ratchet.ts";

const names = Object.keys(MEASURES);
const counts = (n: number) => Object.fromEntries(names.map((k) => [k, n]));
const found = (n: number) => Object.fromEntries(names.map((k) => [k, Array.from({ length: n }, (_, i) => `f.ts:${i + 1}`)]));

describe("ratchet compare", () => {
  it("passes when every count matches", () => {
    expect(compare(counts(2), found(2))).toEqual([]);
  });

  it("fails a rise and lists where each one is", () => {
    const [problem] = compare({ ...counts(2), typeAssertions: 1 }, found(2));
    expect(problem).toMatch(/^typeAssertions \(type assertions .*\) rose from 1 to 2: .*\n {4}f\.ts:1\n {4}f\.ts:2$/);
  });

  it("fails a fall until the file is lowered", () => {
    expect(compare({ ...counts(2), suppressions: 3 }, found(2))).toEqual(["suppressions fell from 3 to 2: lower it in scripts/ratchet.json to keep the gain"]);
  });

  it("fails missing and unknown measures", () => {
    const { typeAssertions: _, ...rest } = counts(0);
    expect(compare({ ...rest, castsOfCasts: 0 }, found(0))).toEqual([
      "castsOfCasts is not a measure: drop it from scripts/ratchet.json",
      'typeAssertions is missing from scripts/ratchet.json: add "typeAssertions": 0',
    ]);
  });
});
