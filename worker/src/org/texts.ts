// What tasks are found by besides their own columns: their words, in the full-text index, and
// their tags. Written with the change each belongs to; read in search.ts and views.ts.
import { VALUE_CURVE, parseJson, validate, type NewTaskInput, type ValueCurve } from "@todospace/spec";
import { oneForm } from "../analysis/words.ts";
import type { OrgDb } from "./db.ts";

/** One text of a task: its title and body, a note on it, or the notes one attempt ended with. Indexed in the form queries are put in. */
function addText(db: OrgDb, task: string, text: { title?: string; body?: string; notes?: string }): void {
  db.run("INSERT INTO task_texts (task_id) VALUES (?)", task);
  db.run("INSERT INTO task_search (rowid, title, body, notes) VALUES (last_insert_rowid(), ?, ?, ?)", ...[text.title, text.body, text.notes].map((t = "") => oneForm(t)));
}

export function indexTask(db: OrgDb, id: string, { title, body = "", tags = [] }: { title: string; body?: string; tags?: readonly string[] }): void {
  addText(db, id, { title, body });
  for (const tag of tags) db.run("INSERT OR IGNORE INTO task_tags (tag, task_id) VALUES (?, ?)", tag, id);
}

/** A task's title, body and tags are others now. Its first text is its title and body; the index holds no copy, so it is told what to forget. */
export function reindexTask(db: OrgDb, id: string, was: { title: string; body: string }, now: { title: string; body: string; tags: readonly string[] }): void {
  const text = db.one<{ id: number }>("SELECT id FROM task_texts WHERE task_id = ? ORDER BY id LIMIT 1", id);
  if (text === undefined) throw new Error(`no text of ${id} to replace`);
  db.run("INSERT INTO task_search (task_search, rowid, title, body, notes) VALUES ('delete', ?, ?, ?, '')", text.id, oneForm(was.title), oneForm(was.body));
  db.run("INSERT INTO task_search (rowid, title, body, notes) VALUES (?, ?, ?, '')", text.id, oneForm(now.title), oneForm(now.body));
  db.run("DELETE FROM task_tags WHERE task_id = ?", id);
  for (const tag of now.tags) db.run("INSERT OR IGNORE INTO task_tags (tag, task_id) VALUES (?, ?)", tag, id);
}

export const indexNotes = (db: OrgDb, task: string, notes: string): void => addText(db, task, { notes });

/** A stored value curve, which was checked when it was reported. */
export function curveFrom(json: string): ValueCurve {
  const { value, problems } = validate(VALUE_CURVE, parseJson(json));
  if (problems.length > 0) throw new Error(`a stored value curve is not one: ${json}`);
  return value;
}

/** When a task is due, in ms: its deadline, or the end of its window. */
export function dueOf(curve: NewTaskInput["value_curve"]): number | null {
  if (curve?.kind === "deadline") return Date.parse(curve.due);
  return curve?.kind === "window" ? Date.parse(curve.until) : null;
}
