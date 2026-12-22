// An organization's policies (PLAN §2.1): versioned JSON, the highest version in force, every
// numeric field falling back to the default spec declares.
import { LEASE_POLICY_DEFAULTS, SCORING_POLICY_DEFAULTS, WIP_POLICY_DEFAULTS, isRecord, keysOf, type LeasePolicy, type PolicyKind, type ScoringPolicy, type WipPolicy } from "@todospace/spec";
import type { OrgDb } from "./db.ts";

function numericPolicy<D extends Record<string, number>>(db: OrgDb, kind: PolicyKind, defaults: D): { -readonly [K in keyof D]: number } {
  const row = db.one<{ body_json: string }>("SELECT body_json FROM policies WHERE kind = ? ORDER BY version DESC LIMIT 1", kind);
  const body: unknown = row ? JSON.parse(row.body_json) : {};
  const policy: { -readonly [K in keyof D]: number } = { ...defaults };
  if (isRecord(body)) for (const k of keysOf(defaults)) if (typeof body[k] === "number") policy[k] = body[k];
  return policy;
}

export const leasePolicy = (db: OrgDb): LeasePolicy => numericPolicy(db, "lease", LEASE_POLICY_DEFAULTS);
export const wipPolicy = (db: OrgDb): WipPolicy => numericPolicy(db, "wip", WIP_POLICY_DEFAULTS);
export const scoringPolicy = (db: OrgDb): ScoringPolicy => numericPolicy(db, "scoring", SCORING_POLICY_DEFAULTS);
