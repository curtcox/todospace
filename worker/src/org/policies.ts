// An organization's policies (PLAN §2.1): versioned JSON, the highest version in force, every
// field falling back to the default spec declares.
import { LEASE_POLICY_DEFAULTS, isRecord, keysOf, type LeasePolicy } from "@todospace/spec";
import type { OrgDb } from "./db.ts";

export function leasePolicy(db: OrgDb): LeasePolicy {
  const row = db.one<{ body_json: string }>("SELECT body_json FROM policies WHERE kind = 'lease' ORDER BY version DESC LIMIT 1");
  const body: unknown = row ? JSON.parse(row.body_json) : {};
  const policy: LeasePolicy = { ...LEASE_POLICY_DEFAULTS };
  if (isRecord(body)) for (const k of keysOf(LEASE_POLICY_DEFAULTS)) if (typeof body[k] === "number") policy[k] = body[k];
  return policy;
}
