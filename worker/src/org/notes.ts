// What is said of a task beside what it says itself (PLAN §3.5): notes on it, and what its workers
// reported of each attempt, for whoever tries it next.
import { ATTEMPT, EVIDENCE, LIST_LIMITS, isRecord, parseJson, type AttemptOutcome, type AttemptView, type InputOf, type NoteView, type ReplyOf } from "@todospace/spec";
import { pageOf } from "../page.ts";
import { stored } from "../stored.ts";
import { iso, isoOrNull } from "../time.ts";
import { requireQueue, type OrgCall, type OrgDb } from "./db.ts";
import { updateTask } from "./state.ts";
import { indexNotes } from "./texts.ts";
import { requireLinks } from "./evidence.ts";
import { taskView } from "./views.ts";

export type NoteRow = { id: number; at: number; author: string; text: string; evidence_json: string | null };

export const NOTE_COLUMNS = "id, at, author, text, evidence_json";

export function toNote({ id, at, author, text, evidence_json }: NoteRow): NoteView {
  return { id, at: iso(at), by: author, text, evidence: stored(EVIDENCE, parseJson(evidence_json ?? "[]"), `the evidence of note ${String(id)}`) };
}

/** add_note */
export function addNote(db: OrgDb, call: OrgCall, { task, text, evidence }: InputOf<"add_note">): ReplyOf<"add_note"> {
  requireQueue(call, taskView(db, task, call.now).queue);
  requireLinks(evidence);
  const row = db.one<NoteRow>(
    `INSERT INTO notes (task_id, at, author, text, evidence_json) VALUES (?, ?, ?, ?, ?) RETURNING ${NOTE_COLUMNS}`,
    task,
    call.now,
    call.actor,
    text,
    evidence === undefined ? null : JSON.stringify(evidence),
  );
  if (row === undefined) throw new Error("a note was not kept");
  updateTask(db, call, task, {}, { notes: 1 });
  indexNotes(db, task, text);
  db.event(call, "task.noted", task, { note: row.id });
  return toNote(row);
}

/** list_notes */
export function listNotes(db: OrgDb, call: OrgCall, { task, limit = LIST_LIMITS.default, before = Number.MAX_SAFE_INTEGER }: InputOf<"list_notes">): ReplyOf<"list_notes"> {
  taskView(db, task, call.now);
  const rows = db.all<NoteRow>(`SELECT ${NOTE_COLUMNS} FROM notes WHERE task_id = ? AND id < ? ORDER BY id DESC LIMIT ?`, task, before, limit + 1);
  const { page, next } = pageOf(rows, limit, (n) => n.id);
  return { notes: page.map(toNote), next };
}

export type AttemptRow = { number: number; worker: string; started_at: number; ended_at: number | null; outcome: AttemptOutcome | null; effort_h: number | null; result_json: string | null; notes: string | null; evidence_json: string | null; failure_json: string | null; late_report_json: string | null; elsewhere: number };
export const ATTEMPT_COLUMNS = "number, worker, started_at, ended_at, outcome, effort_h, result_json, notes, evidence_json, failure_json, late_report_json, elsewhere";

export function toAttempt({ started_at, ended_at, result_json, evidence_json, failure_json, late_report_json, elsewhere, ...row }: AttemptRow, task: string): AttemptView {
  const late = parseJson(late_report_json ?? "null");
  const attempt = {
    ...row,
    started_at: iso(started_at),
    ended_at: isoOrNull(ended_at),
    result: parseJson(result_json ?? "null"),
    evidence: parseJson(evidence_json ?? "[]"),
    failure: parseJson(failure_json ?? "null"),
    late_report: isRecord(late) && typeof late.at === "number" ? { ...late, at: iso(late.at) } : null,
    elsewhere: elsewhere === 1,
  };
  return stored(ATTEMPT, attempt, `attempt ${String(row.number)} at ${task}`);
}

/** list_attempts */
export function listAttempts(db: OrgDb, call: OrgCall, { task, limit = LIST_LIMITS.default, before = Number.MAX_SAFE_INTEGER }: InputOf<"list_attempts">): ReplyOf<"list_attempts"> {
  taskView(db, task, call.now);
  const rows = db.all<AttemptRow>(`SELECT ${ATTEMPT_COLUMNS} FROM attempts WHERE task_id = ? AND number < ? ORDER BY number DESC LIMIT ?`, task, before, limit + 1);
  const { page, next } = pageOf(rows, limit, (a) => a.number);
  return { attempts: page.map((a) => toAttempt(a, task)), next };
}
