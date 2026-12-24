// What tasks wait for outside the organization (PLAN §5.2): another organization's work, a pull
// request, a delivery. Each has an id here, and an edge to it is like one to a task (graph.ts), so
// parts inherit it and the counts of what each task waits for are kept alike.
import type { ExternalRef, InputOf, ReplyOf } from "@todospace/spec";
import { newId } from "../ids.ts";
import { iso } from "../time.ts";
import type { OrgCall, OrgDb } from "./db.ts";
import { satisfiedList } from "./graph.ts";
import { changeUnmet } from "./state.ts";

type External = { id: string; happened_at: number | null };

/** What the organization knows of something outside, which from now on is at least its id. */
function known(db: OrgDb, call: OrgCall, { source, id }: ExternalRef): External {
  const row = db.one<External>("SELECT id, happened_at FROM externals WHERE source = ? AND external_id = ?", source, id);
  if (row !== undefined) return row;
  const made = { id: newId("external", call.now), happened_at: null };
  db.run("INSERT INTO externals (id, source, external_id) VALUES (?, ?, ?)", made.id, source, id);
  return made;
}

/** The id that edges to something outside go by. */
export const externalId = (db: OrgDb, call: OrgCall, ref: ExternalRef): string => known(db, call, ref).id;

/** satisfy_external. It may be said before anything waits, which then never does. */
export function satisfyExternal(db: OrgDb, call: OrgCall, { external }: InputOf<"satisfy_external">): ReplyOf<"satisfy_external"> {
  const { id, happened_at } = known(db, call, external);
  if (happened_at !== null) return { id, happened_at: iso(happened_at), waited: 0 };
  const waited = db.one<{ n: number }>(`SELECT COUNT(*) AS n FROM edges e CROSS JOIN tasks t ON t.id = e.task_id WHERE e.after_id = ? AND t.state NOT IN (${satisfiedList})`, id)?.n ?? 0;
  db.run("UPDATE externals SET happened_at = ? WHERE id = ?", call.now, id);
  changeUnmet(db, call, id, -1);
  db.event(call, "external.satisfied", id, { external });
  return { id, happened_at: iso(call.now), waited };
}
