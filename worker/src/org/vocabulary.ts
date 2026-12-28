// The capability names an organization declares (PLAN §5.5): what else each is called, and what
// comes with it. It need declare none, and a name not declared means only itself.
import { ONLY_MEMBERS, capabilitiesOf, capabilitySignature, parseJson, type CapabilityView, type InputOf, type ReplyOf } from "@todospace/spec";
import { allowsTask, notGranted, withImplied, type WorkLimits } from "../analysis/capabilities.ts";
import { ApiError } from "../errors.ts";
import { iso } from "../time.ts";
import { stored } from "../stored.ts";
import { memberOf, type OrgCall, type OrgDb } from "./db.ts";

export type CapabilityRow = { name: string; also_called: string; implies: string; people_only: number; only_members_json: string | null; declared_by: string; declared_at: number };
export const CAPABILITY_COLUMNS = "name, also_called, implies, people_only, only_members_json, declared_by, declared_at";
export const toCapability = (r: CapabilityRow): CapabilityView => ({ capability: r.name, also_called: capabilitiesOf(r.also_called), implies: capabilitiesOf(r.implies), people_only: r.people_only === 1, only_members: stored(ONLY_MEMBERS, parseJson(r.only_members_json ?? "null"), `who has ${r.name}`), declared_by: r.declared_by, declared_at: iso(r.declared_at) });

const declared = (db: OrgDb): CapabilityView[] => db.all<CapabilityRow>(`SELECT ${CAPABILITY_COLUMNS} FROM capabilities ORDER BY name`).map(toCapability);

/** Whom an owner may keep a capability for: whether they are a person, and the member they are or work for. */
export interface Who {
  person: boolean;
  member: string;
}
export const whoCalls = (call: OrgCall): Who => ({ person: call.person === true, member: call.member ?? memberOf(call.actor) });

/** Those kept for others than them, by every name. */
const keptFrom = (known: readonly CapabilityView[], { person, member }: Who): string[] =>
  known.filter((c) => (c.people_only && !person) || c.only_members?.includes(member) === false).flatMap((c) => [c.capability, ...c.also_called]);

/** What works out everything someone who can do some things can do, for many of them. What is kept for others does not come to them, whatever implies it. */
export function implications(db: OrgDb): (names: readonly string[], who: Who) => string[] {
  const known = declared(db);
  return (names, who) => {
    const kept = keptFrom(known, who);
    return withImplied(known, names).filter((n) => !kept.includes(n));
  };
}

/** Everything they can do, who can do these. */
export const allOf = (db: OrgDb, names: readonly string[], who: Who): string[] => implications(db)(names, who);

/** The limits with all that what they grant implies. */
export const allGranted = (db: OrgDb, { queues, capabilities }: WorkLimits): WorkLimits => ({ queues, capabilities: capabilities && withImplied(declared(db), capabilities) });

/** list_capabilities */
export const listCapabilities = (db: OrgDb): ReplyOf<"list_capabilities"> => ({ capabilities: declared(db) });

/** The one name in a call, as signatures hold it. */
const nameOf = (capability: string): string => capabilitySignature([capability]);

/** set_capability */
export function setCapability(db: OrgDb, call: OrgCall, { capability, also_called = [], implies = [], people_only = false, only_members }: InputOf<"set_capability">): CapabilityView {
  const name = nameOf(capability);
  // Itself is no other name for it.
  const others = (names: readonly string[]) => capabilitySignature(names.filter((n) => nameOf(n) !== name));
  const row = db.one<CapabilityRow>(
    `INSERT INTO capabilities (${CAPABILITY_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (name) DO UPDATE SET also_called = excluded.also_called, implies = excluded.implies, people_only = excluded.people_only, only_members_json = excluded.only_members_json RETURNING ${CAPABILITY_COLUMNS}`,
    name,
    others(also_called),
    others(implies),
    Number(people_only),
    only_members === undefined ? null : JSON.stringify([...new Set(only_members)]),
    call.actor,
    call.now,
  );
  if (row === undefined) throw new Error("a capability was not kept");
  const view = toCapability(row);
  db.event(call, "capability.declared", name, { also_called: view.also_called, implies: view.implies, people_only, only_members: view.only_members });
  return view;
}

/** remove_capability */
export function removeCapability(db: OrgDb, call: OrgCall, { capability }: InputOf<"remove_capability">): ReplyOf<"remove_capability"> {
  const name = nameOf(capability);
  if (db.one("DELETE FROM capabilities WHERE name = ? RETURNING name", name) === undefined) throw new ApiError("not_found", `the capability ${name} is not declared`, { reason: "undeclared_capability" });
  db.event(call, "capability.removed", name);
  return { removed: name };
}

/** Refuse a caller what an owner has kept for people, or for other members. */
export function requireTheirs(db: OrgDb, call: OrgCall, names: readonly string[]): void {
  if (names.length === 0) return;
  const known = declared(db);
  const who = whoCalls(call);
  const asked = capabilitiesOf(capabilitySignature(names));
  const among = (kept: readonly string[]) => asked.filter((n) => kept.includes(n));
  const others = among(keptFrom(known, { ...who, person: true }));
  if (others.length > 0) throw new ApiError("forbidden", `only the members an owner has named may do work that needs ${others.join(", ")} here, and ${who.member} is not one`, { reason: "members_only", members_only: others });
  const people = among(keptFrom(known, who));
  if (people.length > 0) throw new ApiError("forbidden", `only a person may do work that needs ${people.join(", ")} here, signed in on a device of their own, and not an agent`, { reason: "people_only", people_only: people });
}

/** Whether the caller may do work in a queue that needs these. */
export function mayWork(db: OrgDb, call: OrgCall): (queue: string, needs: readonly string[]) => boolean {
  const limits = allGranted(db, call);
  const kept = keptFrom(declared(db), whoCalls(call));
  return (queue, needs) => allowsTask(limits, queue, needs) && !needs.some((n) => kept.includes(n));
}

/** Refuse work that needs, or an offer of, what the caller has not been granted (PLAN §5.5). An offer is refused rather than passed over: a worker that thinks it offers it would wait for nothing. */
export function requireGranted(db: OrgDb, call: OrgCall, needs: readonly string[]): void {
  requireTheirs(db, call, needs);
  const { queues, capabilities } = call;
  const beyond = notGranted(allGranted(db, { queues, capabilities }).capabilities, needs);
  if (beyond.length === 0) return;
  const may = capabilities?.length ? `, only ${capabilities.join(", ")}` : ", nor anything else";
  throw new ApiError("forbidden", `you may not do work that needs ${beyond.join(", ")} here${may}`, { reason: "capability_not_granted", not_granted: beyond, capabilities });
}
