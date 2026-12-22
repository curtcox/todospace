// What is said of a task beside what it says itself (PLAN §3.5): notes on it, and what its workers
// reported of each attempt, for whoever tries it next.
import { ATTEMPT, EVIDENCE, LIST_LIMITS, isRecord, parseJson, validate, type AttemptOutcome, type InputOf, type NoteView, type ReplyOf } from "@todospace/spec";
import { pageOf } from "../page.ts";
import { iso, isoOrNull } from "../time.ts";
import { requireQueue, type OrgCall, type OrgDb } from "./db.ts";
import { indexNotes } from "./texts.ts";
import { taskView } from "./views.ts";

type NoteRow = { id: number; at: number; author: string; text: string; evidence_json: string | null };

function toNote({ id, at, author, text, evidence_json }: NoteRow): NoteView {
  const { value: evidence, problems } = validate(EVIDENCE, parseJson(evidence_json ?? "[]"));
  if (problems.length > 0) throw new Error(`the evidence of note ${String(id)} is not evidence`);
  return { id, at: iso(at), by: author, text, evidence };
}

/** add_note */
export function addNote(db: OrgDb, call: OrgCall, { task, text, evidence }: InputOf<"add_note">): ReplyOf<"add_note"> {
  requireQueue(call, taskView(db, task, call.now).queue);
  const row = db.one<NoteRow>(
    "INSERT INTO notes (task_id, at, author, text, evidence_json) VALUES (?, ?, ?, ?, ?) RETURNING id, at, author, text, evidence_json",
    task,
    call.now,
    call.actor,
    text,
    evidence === undefined ? null : JSON.stringify(evidence),
  );
  if (row === undefined) throw new Error("a note was not kept");
  db.run("UPDATE tasks SET notes = notes + 1, updated_at = ?, version = version + 1 WHERE id = ?", call.now, task);
  indexNotes(db, task, text);
  db.event(call, "task.noted", task, { note: row.id });
  return toNote(row);
}

/** list_notes */
export function listNotes(db: OrgDb, call: OrgCall, { task, limit = LIST_LIMITS.default, before = Number.MAX_SAFE_INTEGER }: InputOf<"list_notes">): ReplyOf<"list_notes"> {
  taskView(db, task, call.now);
  const rows = db.all<NoteRow>("SELECT id, at, author, text, evidence_json FROM notes WHERE task_id = ? AND id < ? ORDER BY id DESC LIMIT ?", task, before, limit + 1);
  const { page, next } = pageOf(rows, limit, (n) => n.id);
  return { notes: page.map(toNote), next };
}

type AttemptRow = { number: number; worker: string; started_at: number; ended_at: number | null; outcome: AttemptOutcome | null; effort_h: number | null; notes: string | null; evidence_json: string | null; failure_json: string | null; late_report_json: string | null };

/** list_attempts */
export function listAttempts(db: OrgDb, call: OrgCall, { task, limit = LIST_LIMITS.default, before = Number.MAX_SAFE_INTEGER }: InputOf<"list_attempts">): ReplyOf<"list_attempts"> {
  taskView(db, task, call.now);
  const rows = db.all<AttemptRow>(
    "SELECT number, worker, started_at, ended_at, outcome, effort_h, notes, evidence_json, failure_json, late_report_json FROM attempts WHERE task_id = ? AND number < ? ORDER BY number DESC LIMIT ?",
    task,
    before,
    limit + 1,
  );
  const { page, next } = pageOf(rows, limit, (a) => a.number);
  const attempts = page.map(({ started_at, ended_at, evidence_json, failure_json, late_report_json, ...row }) => {
    const late = parseJson(late_report_json ?? "null");
    const { value, problems } = validate(ATTEMPT, {
      ...row,
      started_at: iso(started_at),
      ended_at: isoOrNull(ended_at),
      evidence: parseJson(evidence_json ?? "[]"),
      failure: parseJson(failure_json ?? "null"),
      late_report: isRecord(late) && typeof late.at === "number" ? { ...late, at: iso(late.at) } : null,
    });
    if (problems.length > 0) throw new Error(`attempt ${String(row.number)} at ${task} is not an attempt: ${problems.map((p) => `${p.path} ${p.message}`).join("; ")}`);
    return value;
  });
  return { attempts, next };
}
