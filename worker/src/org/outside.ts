// What tasks wait for outside the organization (PLAN §5.2): another organization's work, a pull
// request, a delivery. Each has an id here, and an edge to it is like one to a task (graph.ts), so
// parts inherit it and the counts of what each task waits for are kept alike.
//
// An owner says when one has happened. One that is a task of another organization here is also looked at
// (worker/src/durable/elsewhere.ts), if whoever said to wait for it may read it there. It has happened
// once that task is done, and by nothing less.
import { HOUR_MS, type ExternalRef, type InputOf, type ReplyOf, type TaskState } from "@todospace/spec";
import { newId } from "../ids.ts";
import { iso } from "../time.ts";
import { memberOf, type OrgCall, type OrgDb } from "./db.ts";
import { unsatisfied } from "./sets.ts";
import { changeUnmet } from "./state.ts";

type External = { id: string; happened_at: number | null };

/** What the organization knows of something outside, which from now on is at least its id. */
function known(db: OrgDb, call: OrgCall, { source, id }: ExternalRef): External {
  const row = db.one<External>("SELECT id, happened_at FROM externals WHERE source = ? AND external_id = ?", source, id);
  if (row !== undefined) return row;
  const made = { id: newId("external", call.now), happened_at: null };
  db.run("INSERT INTO externals (id, source, external_id, since) VALUES (?, ?, ?, ?)", made.id, source, id, call.now);
  return made;
}

/** The id that edges to something outside go by. It is looked at soon, if the caller may read it. */
export function externalId(db: OrgDb, call: OrgCall, ref: ExternalRef): string {
  const { id, happened_at } = known(db, call, ref);
  if (happened_at === null && call.reads?.includes(ref.source) === true) db.run("UPDATE externals SET reader = ?, look_at = ? WHERE id = ?", call.member ?? memberOf(call.actor), call.now, id);
  return id;
}

/** How many unfinished tasks wait for it. */
const waiting = (db: OrgDb, id: string): number =>
  db.one<{ n: number }>(`SELECT COUNT(*) AS n FROM edges e CROSS JOIN tasks t ON t.id = e.task_id WHERE e.after_id = ? AND ${unsatisfied("t")}`, id)?.n ?? 0;

/** It has happened: nothing waits for it from now on. Answers how many tasks did. */
function happen(db: OrgDb, call: OrgCall, id: string, external: ExternalRef): number {
  const waited = waiting(db, id);
  db.run("UPDATE externals SET happened_at = ?, look_at = NULL WHERE id = ?", call.now, id);
  changeUnmet(db, call, id, -1);
  db.event(call, "external.satisfied", id, { external });
  return waited;
}

/** satisfy_external. It may be said before anything waits, which then never does. */
export function satisfyExternal(db: OrgDb, call: OrgCall, { external }: InputOf<"satisfy_external">): ReplyOf<"satisfy_external"> {
  const { id, happened_at } = known(db, call, external);
  if (happened_at !== null) return { id, happened_at: iso(happened_at), waited: 0 };
  return { id, happened_at: iso(call.now), waited: happen(db, call, id, external) };
}

/** How often to look at a task of another organization, and at how many at once. */
const LOOK = { every: HOUR_MS, most: 100 } as const;

/** A task of another organization to look at, and the member by whose leave. */
export type Look = { id: string; organization: string; task: string; reader: string };

/** When to look next; null with nothing to look at. */
export const nextLook = (db: OrgDb): number | null => db.one<{ at: number }>("SELECT look_at AS at FROM externals WHERE look_at IS NOT NULL ORDER BY look_at LIMIT 1")?.at ?? null;

/** What it is time to look at. */
export const looksDue = (db: OrgDb, now: number): Look[] =>
  db.all<Look>(`SELECT id, source AS organization, external_id AS task, reader FROM externals WHERE look_at <= ? ORDER BY look_at LIMIT ${String(LOOK.most)}`, now);

/** Nothing could be learned: look again as after any look. */
export const lookAgain = (db: OrgDb, now: number): void => db.run("UPDATE externals SET look_at = ? WHERE look_at <= ?", now + LOOK.every, now);

/**
 * What was found: the state of the task there, or undefined where its reader may no longer read it or
 * there is no such task. Then, or with no task waiting any more, the system stops looking, until
 * someone who may read it says to wait for it again; and an owner is asked in time (the detector outside).
 */
export function looked(db: OrgDb, call: OrgCall, { id, organization, task }: Look, state: TaskState | undefined): void {
  // An owner may have said so meanwhile.
  if (db.one("SELECT 1 AS yes FROM externals WHERE id = ? AND happened_at IS NULL", id) === undefined) return;
  if (state === "done") {
    happen(db, call, id, { source: organization, id: task });
    return;
  }
  const again = state !== undefined && waiting(db, id) > 0;
  db.run("UPDATE externals SET look_at = ?, cancelled = ? WHERE id = ?", again ? call.now + LOOK.every : null, Number(state === "cancelled"), id);
}

/** The states of those of these tasks there are here, for another organization that waits for them. */
export const statesOf = (db: OrgDb, ids: readonly string[]): Record<string, TaskState> =>
  Object.fromEntries(ids.flatMap((id) => db.all<{ state: TaskState }>("SELECT state FROM tasks WHERE id = ?", id).map(({ state }) => [id, state])));
