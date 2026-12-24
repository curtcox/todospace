// An organization's policies (PLAN §2.1): versioned JSON, the highest version in force, every
// setting, each a number, falling back to the default spec declares.
import { POLICY_DEFAULTS, isRecord, keysOf, parseJson, type DetectorPolicy, type LeasePolicy, type PolicyView, type RulePolicy, type ScoringPolicy, type SettingsKind, type WipPolicy } from "@todospace/spec";
import { isoOrNull } from "../time.ts";
import type { OrgCall, OrgDb } from "./db.ts";

type Settings<D> = { -readonly [K in keyof D]: number };
export const POLICY_COLUMNS = "version, body_json, set_by, set_at";
export type PolicyRow = { version: number; body_json: string; set_by: string; set_at: number };

const inForce = (db: OrgDb, kind: SettingsKind): PolicyRow | undefined => db.one<PolicyRow>(`SELECT ${POLICY_COLUMNS} FROM policies WHERE kind = ? ORDER BY version DESC LIMIT 1`, kind);

/** The defaults, with the numbers a policy gives in their place. */
function withDefaults<D extends Readonly<Record<string, number>>>(defaults: D, body: unknown): Settings<D> {
  const settings: Settings<D> = { ...defaults };
  if (isRecord(body)) for (const k of keysOf(defaults)) if (typeof body[k] === "number") settings[k] = body[k];
  return settings;
}

const settingsOf = <D extends Readonly<Record<string, number>>>(db: OrgDb, kind: SettingsKind, defaults: D): Settings<D> => withDefaults(defaults, parseJson(inForce(db, kind)?.body_json ?? "{}"));

export const leasePolicy = (db: OrgDb): LeasePolicy => settingsOf(db, "lease", POLICY_DEFAULTS.lease);
export const wipPolicy = (db: OrgDb): WipPolicy => settingsOf(db, "wip", POLICY_DEFAULTS.wip);
export const detectorPolicy = (db: OrgDb): DetectorPolicy => settingsOf(db, "detector", POLICY_DEFAULTS.detector);
export const rulePolicy = (db: OrgDb): RulePolicy => settingsOf(db, "rule", POLICY_DEFAULTS.rule);
export const scoringPolicy = (db: OrgDb): ScoringPolicy => settingsOf(db, "scoring", POLICY_DEFAULTS.scoring);

/** One version of a policy as it is shown; without a row, the defaults. */
export const toPolicy = (kind: SettingsKind, row: PolicyRow | undefined): PolicyView => ({ kind, version: row?.version ?? 0, settings: withDefaults(POLICY_DEFAULTS[kind], parseJson(row?.body_json ?? "{}")), set_by: row?.set_by ?? null, set_at: isoOrNull(row?.set_at ?? null) });

/** The policy of a kind in force, as it is shown. */
export const policyView = (db: OrgDb, kind: SettingsKind): PolicyView => toPolicy(kind, inForce(db, kind));

/** list_policies: every kind of settings. */
export const policies = (db: OrgDb): PolicyView[] => keysOf(POLICY_DEFAULTS).map((kind) => policyView(db, kind));

/** Put a new version in force. The ones before it stay, as the record of what held when. */
export function writePolicy(db: OrgDb, call: OrgCall, kind: SettingsKind, settings: Readonly<Record<string, number>>): void {
  const version = (inForce(db, kind)?.version ?? 0) + 1;
  db.run("INSERT INTO policies (kind, version, body_json, set_by, set_at) VALUES (?, ?, ?, ?, ?)", kind, version, JSON.stringify(settings), call.actor, call.now);
  db.event(call, "policy.set", kind, { version, settings });
}
