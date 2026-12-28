// The capability names an organization declares (PLAN §5.5): what else each is called, and what
// comes with it. It need declare none, and a name not declared means only itself.
import { capabilitiesOf, capabilitySignature, type CapabilityView, type InputOf, type ReplyOf } from "@todospace/spec";
import { allowsTask, notGranted, withImplied, type WorkLimits } from "../analysis/capabilities.ts";
import { ApiError } from "../errors.ts";
import { iso } from "../time.ts";
import type { OrgCall, OrgDb } from "./db.ts";

export type CapabilityRow = { name: string; also_called: string; implies: string; people_only: number; declared_by: string; declared_at: number };
export const CAPABILITY_COLUMNS = "name, also_called, implies, people_only, declared_by, declared_at";
export const toCapability = (r: CapabilityRow): CapabilityView => ({ capability: r.name, also_called: capabilitiesOf(r.also_called), implies: capabilitiesOf(r.implies), people_only: r.people_only === 1, declared_by: r.declared_by, declared_at: iso(r.declared_at) });

const declared = (db: OrgDb): CapabilityView[] => db.all<CapabilityRow>(`SELECT ${CAPABILITY_COLUMNS} FROM capabilities ORDER BY name`).map(toCapability);

/** Those only a person has, by every name. */
const forPeople = (known: readonly CapabilityView[]): string[] => known.filter((c) => c.people_only).flatMap((c) => [c.capability, ...c.also_called]);

/** What works out everything someone who can do some things can do, for many of them. What only people have comes to no agent, whatever implies it. */
export function implications(db: OrgDb): (names: readonly string[], person: boolean) => string[] {
  const known = declared(db);
  const people = forPeople(known);
  return (names, person) => withImplied(known, names).filter((n) => person || !people.includes(n));
}

/** Everything someone who can do these can do. */
export const allOf = (db: OrgDb, names: readonly string[], person: boolean): string[] => implications(db)(names, person);

/** The limits with all that what they grant implies. */
export const allGranted = (db: OrgDb, { queues, capabilities }: WorkLimits): WorkLimits => ({ queues, capabilities: capabilities && allOf(db, capabilities, true) });

/** list_capabilities */
export const listCapabilities = (db: OrgDb): ReplyOf<"list_capabilities"> => ({ capabilities: declared(db) });

/** The one name in a call, as signatures hold it. */
const nameOf = (capability: string): string => capabilitySignature([capability]);

/** set_capability */
export function setCapability(db: OrgDb, call: OrgCall, { capability, also_called = [], implies = [], people_only = false }: InputOf<"set_capability">): CapabilityView {
  const name = nameOf(capability);
  // Itself is no other name for it.
  const others = (names: readonly string[]) => capabilitySignature(names.filter((n) => nameOf(n) !== name));
  const row = db.one<CapabilityRow>(
    `INSERT INTO capabilities (${CAPABILITY_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (name) DO UPDATE SET also_called = excluded.also_called, implies = excluded.implies, people_only = excluded.people_only RETURNING ${CAPABILITY_COLUMNS}`,
    name,
    others(also_called),
    others(implies),
    Number(people_only),
    call.actor,
    call.now,
  );
  if (row === undefined) throw new Error("a capability was not kept");
  const view = toCapability(row);
  db.event(call, "capability.declared", name, { also_called: view.also_called, implies: view.implies, people_only });
  return view;
}

/** remove_capability */
export function removeCapability(db: OrgDb, call: OrgCall, { capability }: InputOf<"remove_capability">): ReplyOf<"remove_capability"> {
  const name = nameOf(capability);
  if (db.one("DELETE FROM capabilities WHERE name = ? RETURNING name", name) === undefined) throw new ApiError("not_found", `the capability ${name} is not declared`, { reason: "undeclared_capability" });
  db.event(call, "capability.removed", name);
  return { removed: name };
}

/** Which of the names are for people only, when the caller is none. */
function beyondAgents(db: OrgDb, { person }: OrgCall, names: readonly string[]): string[] {
  if (person === true || names.length === 0) return [];
  const people = forPeople(declared(db));
  return capabilitiesOf(capabilitySignature(names)).filter((n) => people.includes(n));
}

/** Refuse a caller who is no person what an owner has kept for people. */
export function requirePerson(db: OrgDb, call: OrgCall, names: readonly string[]): void {
  const beyond = beyondAgents(db, call, names);
  if (beyond.length > 0) throw new ApiError("forbidden", `only a person may do work that needs ${beyond.join(", ")} here, signed in on a device of their own, and not an agent`, { reason: "people_only", people_only: beyond });
}

/** Whether the caller may do work in a queue that needs these. */
export function mayWork(db: OrgDb, call: OrgCall): (queue: string, needs: readonly string[]) => boolean {
  const limits = allGranted(db, call);
  const people = forPeople(declared(db));
  return (queue, needs) => allowsTask(limits, queue, needs) && (call.person === true || !needs.some((n) => people.includes(n)));
}

/** Refuse work that needs, or an offer of, what the caller has not been granted (PLAN §5.5). An offer is refused rather than passed over: a worker that thinks it offers it would wait for nothing. */
export function requireGranted(db: OrgDb, call: OrgCall, needs: readonly string[]): void {
  requirePerson(db, call, needs);
  const { queues, capabilities } = call;
  const beyond = notGranted(allGranted(db, { queues, capabilities }).capabilities, needs);
  if (beyond.length === 0) return;
  const may = capabilities?.length ? `, only ${capabilities.join(", ")}` : ", nor anything else";
  throw new ApiError("forbidden", `you may not do work that needs ${beyond.join(", ")} here${may}`, { reason: "capability_not_granted", not_granted: beyond, capabilities });
}
