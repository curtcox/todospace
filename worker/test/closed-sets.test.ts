// One source for closed sets (AGENTS.md): every CHECK (… IN …) in the migrations equals the
// @todospace/spec set it stores, so a value added to one cannot be missing from the other.
import { describe, expect, it } from "vitest";
import { PROVIDER_KINDS, RESERVATION_STATES } from "@todospace/spec";
import { checkedSets } from "./migrations.ts";

/** Each constrained column and the spec set it holds. A new CHECK needs an entry here. */
const SPEC_SETS: Record<string, readonly string[]> = {
  "dev_recordings.provider": PROVIDER_KINDS,
  "dev_reservations.state": RESERVATION_STATES,
};

describe("closed sets in SQL", () => {
  it("each CHECK constraint is a spec set, and each listed set is still checked", () => {
    const found = checkedSets();
    expect([...found.keys()].sort()).toEqual(Object.keys(SPEC_SETS).sort());
    for (const [column, values] of found) expect([...values].sort(), column).toEqual([...SPEC_SETS[column]!].sort());
  });
});
