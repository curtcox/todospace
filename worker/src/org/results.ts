// What came of tasks, from those who did them to those who do what waits for them (PLAN §3.3): the
// answers to tasks that ask something, and what goes with a task to whoever is given it.
import { ASKS, ATTEMPT_FIELDS, LIST_LIMITS, MOST, capabilitiesOf, characters, cut, defined, parseJson, textHeld, type Asks, type InputOf, type InputView, type ReplyOf, type Result, type SATISFIED_STATES, type TaskState, type TaskView } from "@todospace/spec";
import { ApiError } from "../errors.ts";
import { pageOf } from "../page.ts";
import { stored } from "../stored.ts";
import type { OrgCall, OrgDb } from "./db.ts";
import { isContent } from "./evidence.ts";
import { askingNow } from "./order.ts";
import { GOOD_ENDS, outcomeIn, satisfied } from "./sets.ts";
import { TASK_COLUMNS, taskView, toView, type TaskRow } from "./views.ts";
import { mayWork } from "./vocabulary.ts";

/** What a task asks whoever does it. */
function asksOf(db: OrgDb, id: string): Asks | null {
  const json = db.one<{ asks_json: string | null }>("SELECT asks_json FROM tasks WHERE id = ?", id)?.asks_json ?? null;
  return json === null ? null : stored(ASKS, parseJson(json), `what ${id} asks`);
}

/** The result a task is reported done with, refused if it is no answer to what the task asks. */
export function answerTo(db: OrgDb, id: string, given: Result = {}): Result | undefined {
  const asks = asksOf(db, id);
  const choices = asks?.choices ?? [];
  const { choice, text } = given;
  const instead = choices.length > 0 ? `one of its choices in result.choice (${choices.join("; ")}), or another answer in result.text` : "an answer in result.text";
  if (choice !== undefined && !choices.includes(choice)) throw new ApiError("validation_failed", `result.choice: ${id} gives no such choice: ${asks === null ? "it asks nothing, so say what came of it in result.text" : `it takes ${instead}`}`, { reason: "not_a_choice", choices });
  if (choice !== undefined || text !== undefined) return defined({ choice, text });
  if (asks !== null) throw new ApiError("validation_failed", `${id} asks something, so it can't be done without ${instead}`, { reason: "answer_needed", choices });
  return undefined;
}

/** Refuse to split a task that asks something into parts none of which does: nobody would be asked. */
export function requireAsked(db: OrgDb, id: string, parts: readonly { asks?: Asks }[]): void {
  if (parts.some((p) => p.asks !== undefined) || asksOf(db, id) === null) return;
  throw new ApiError("validation_failed", `parts: ${id} asks something, so one of its parts must (asks)`, { reason: "answer_needed" });
}

type Waited = { id: string; title: string; state: (typeof SATISFIED_STATES)[number]; part_of: string | null };

/** The finished tasks a task waited for, itself or as a part of another, and the finished parts of those. */
const waited = (db: OrgDb, id: string, after: string, order: string, limit: number): Waited[] =>
  db.all<Waited>(
    `WITH RECURSIVE waited (id) AS (
       SELECT after_id FROM edges WHERE task_id = ?1
       UNION SELECT t.id FROM waited CROSS JOIN tasks t ON t.parent = waited.id
     )
     SELECT t.id, t.title, t.state, CASE WHEN EXISTS (SELECT 1 FROM edges WHERE task_id = ?1 AND after_id = t.id) THEN NULL ELSE t.parent END AS part_of
     FROM waited CROSS JOIN tasks t ON t.id = waited.id WHERE ${satisfied("t")} AND t.id > ?2 ORDER BY ${order} LIMIT ?3`,
    id,
    after,
    limit,
  );

/** Those that somebody said a result of first, then those it waited for itself. */
const TELLING_FIRST = "EXISTS (SELECT 1 FROM attempts a WHERE a.task_id = t.id AND a.result_json IS NOT NULL) DESC, part_of IS NOT NULL, t.id";

/** What was said of a finished task by whoever did it, or split it, last. */
function toInput(db: OrgDb, task: Waited): InputView {
  const did = task.state === ("done" satisfies TaskState)
    ? db.one<{ worker: string; result_json: string | null; notes: string | null; evidence_json: string | null }>(`SELECT worker, result_json, notes, evidence_json FROM attempts WHERE task_id = ? AND ${outcomeIn(GOOD_ENDS)} ORDER BY number DESC LIMIT 1`, task.id)
    : undefined;
  const what = `what came of ${task.id}`;
  return {
    ...task,
    by: did?.worker ?? null,
    result: stored(ATTEMPT_FIELDS.result, parseJson(did?.result_json ?? "null"), what),
    notes: did?.notes ?? null,
    evidence: stored(ATTEMPT_FIELDS.evidence, parseJson(did?.evidence_json ?? "[]"), what).map((e) => ({ ...e, text: isContent(e.kind) ? textHeld(e.ref) : null })),
  };
}

/** list_inputs */
export function listInputs(db: OrgDb, call: OrgCall, { task, limit = LIST_LIMITS.default, after = "" }: InputOf<"list_inputs">): ReplyOf<"list_inputs"> {
  taskView(db, task, call.now);
  const { page, next } = pageOf(waited(db, task, after, "t.id", limit + 1), limit, (t) => t.id);
  return { inputs: page.map((t) => toInput(db, t)), next };
}

/** As much of it as goes with the task: results before links, and links before notes, for as long as there is room. */
function inputsOf(db: OrgDb, id: string): { inputs: InputView[]; inputs_cut: boolean } {
  const { page, next } = pageOf(waited(db, id, "", TELLING_FIRST, MOST.inputs + 1), MOST.inputs, (t) => t.id);
  const inputs = page.map((t) => toInput(db, t));
  let room: number = MOST.inputs_characters;
  let short = next !== null;
  /** As much of a text as there is room for; none of it, where that is nothing. */
  const fit = (text: string): string | undefined => {
    const kept = cut(text, room);
    if (kept !== text) short = true;
    room -= characters(kept);
    return kept === "" ? undefined : kept;
  };
  for (const input of inputs) {
    const { choice, text } = input.result ?? {};
    if (text !== undefined) input.result = defined({ choice, text: fit(text) });
  }
  for (const input of inputs) {
    const whole = input.evidence.filter((e) => {
      const fits = characters(e.ref) <= room;
      if (fits) room -= characters(e.ref);
      return fits;
    });
    if (whole.length < input.evidence.length) short = true;
    input.evidence = whole;
  }
  for (const input of inputs) if (input.notes !== null) input.notes = fit(input.notes) ?? null;
  return { inputs, inputs_cut: short };
}

/** A task as whoever is to do it is given it. */
export const taskToDo = (db: OrgDb, id: string, now: number): TaskView & ReturnType<typeof inputsOf> => ({ ...taskView(db, id, now), ...inputsOf(db, id) });

/** How many questions are read at a time: most who ask may answer them all. */
const READ_AT_ONCE = 50;

/** list_questions: those that are ready, and that the caller may answer. */
export function listQuestions(db: OrgDb, call: OrgCall, { limit = LIST_LIMITS.default }: InputOf<"list_questions">): ReplyOf<"list_questions"> {
  const may = mayWork(db, call);
  const questions: TaskView[] = [];
  for (const row of askingNow<TaskRow>(db, call.now, READ_AT_ONCE, TASK_COLUMNS)) {
    if (!may(row.queue, capabilitiesOf(row.needs))) continue;
    if (questions.length === limit) return { questions, more: true };
    questions.push(toView(row, call.now));
  }
  return { questions, more: false };
}
