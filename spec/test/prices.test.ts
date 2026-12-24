// Money as people read it.
import { expect, it } from "vitest";
import { dollars, fromDollars } from "../src/index.ts";

it("writes micro-dollars as dollars and back, losing nothing", () => {
  expect([0, 5, 50, 10_000, 1_230_000, 25_000_000].map(dollars)).toEqual(["$0.00", "$0.000005", "$0.00005", "$0.01", "$1.23", "$25.00"]);
  for (const n of [1, 50, 999_999, 1_100_000]) expect(fromDollars(Number(dollars(n).slice(1)))).toBe(n);
});
