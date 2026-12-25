// One source for closed sets (AGENTS.md): every CHECK (… IN …) in the migrations equals the
// @todospace/spec set it stores, so a value added to one cannot be missing from the other.
import { describe, expect, it } from "vitest";
import { ALERT_SEVERITIES, ALERT_STATES, ATTEMPT_OUTCOMES, EDGE_KINDS, POLICY_KINDS, PRINCIPAL_KINDS, PROVIDER_KINDS, RESERVATION_STATES, TASK_STATES, VISIBILITIES } from "@todospace/spec";
import { checkedSets } from "./migrations.ts";

/** Each constrained column and the spec set it holds. A new CHECK needs an entry here. */
const SPEC_SETS: Record<string, readonly string[]> = {
  "dev_recordings.provider": PROVIDER_KINDS,
  "dev_reservations.state": RESERVATION_STATES,
  "tasks.state": TASK_STATES,
  "attempts.outcome": ATTEMPT_OUTCOMES,
  "edges.kind": EDGE_KINDS,
  "alerts.severity": ALERT_SEVERITIES,
  "alerts.state": ALERT_STATES,
  "policies.kind": POLICY_KINDS,
  "memberships.kind": PRINCIPAL_KINDS,
  "organizations.visibility": VISIBILITIES,
};

describe("closed sets in SQL", () => {
  it("each CHECK constraint is a spec set, and each listed set is still checked", () => {
    const found = checkedSets();
    expect([...found.keys()].sort()).toEqual(Object.keys(SPEC_SETS).sort());
    for (const [column, values] of found) expect([...values].sort(), column).toEqual([...SPEC_SETS[column]!].sort());
  });
});
