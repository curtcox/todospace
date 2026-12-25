// The only writer of a task's state, version and updated_at (PLAN §2.2). Which state may follow
// which, and what that brings, is declared in worker/src/analysis/states.ts; here it is all done at
// once: the event, the counts of what waits for the task, the task it is a part of, and the marks
// that have scores worked out again. A caller has nothing else to remember.
import { isSatisfied, type TaskState } from "@todospace/spec";
import { stateChange } from "../analysis/states.ts";
import type { OrgCall, OrgDb } from "./db.ts";
import { markPrerequisites } from "./order.ts";

/** Columns of a task and their values: any but those only this module writes. */
type Columns = Readonly<Record<string, SqlStorageValue>> & { readonly state?: never; readonly version?: never; readonly updated_at?: never };

/** A new task's row. It is open at once, unless it is still to be accepted. */
export function insertTask(db: OrgDb, call: OrgCall, id: string, columns: Columns, state: "open" | "reported" = "open"): void {
  const row = { id, state, ...columns, created_at: call.now, updated_at: call.now };
  db.run(`INSERT INTO tasks (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row).map(() => "?").join(", ")})`, ...Object.values(row));
}

const CHANGED = "updated_at = ?, version = version + 1";

/** Change a task in anything but its state: set columns, or add to those that count. */
export function updateTask(db: OrgDb, call: OrgCall, id: string, set: Columns, add: Partial<Record<"notes" | "unmet", number>> = {}): void {
  const sets = [...Object.keys(set).map((c) => `${c} = ?`), ...Object.keys(add).map((c) => `${c} = ${c} + ?`), CHANGED];
  db.run(`UPDATE tasks SET ${sets.join(", ")} WHERE id = ?`, ...Object.values(set), ...Object.values(add), call.now, id);
}

/** Everything waiting for this, a task or something outside, has one more unmet prerequisite, or one fewer. */
export function changeUnmet(db: OrgDb, call: OrgCall, id: string, by: 1 | -1): void {
  db.run(`UPDATE tasks SET unmet = unmet + ?, ${CHANGED} WHERE id IN (SELECT task_id FROM edges WHERE after_id = ?)`, by, call.now, id);
}

export interface Move {
  id: string;
  to: TaskState;
  /** What its event says of it. */
  data?: Record<string, unknown>;
  /** What else changes with it. */
  set?: Columns;
}
type Moved = { id: string; rescores: boolean };

/** One task's change, and those it brings to the tasks it is a part of: done with their last part, and decomposed again with one that is not done after all. */
function move(db: OrgDb, call: OrgCall, { id, to, data = {}, set = {} }: Move): Moved[] {
  const task = db.one<{ state: TaskState; parent: string | null }>("SELECT state, parent FROM tasks WHERE id = ?", id);
  if (task === undefined) throw new Error(`no task ${id} to change`);
  const change = stateChange(task.state, to);
  if (change === null) throw new Error(`${id} is ${task.state}, which may not become ${to}`);
  db.run(`UPDATE tasks SET ${["state", ...Object.keys(set)].map((c) => `${c} = ?`).join(", ")}, ${CHANGED} WHERE id = ?`, to, ...Object.values(set), call.now, id);
  if (change.event !== null) db.event(call, change.event, id, data);
  const moved = { id, rescores: change.rescores };
  if (change.unfinished === 0) return [moved];
  changeUnmet(db, call, id, change.unfinished);
  return [moved, ...(task.parent === null ? [] : countPart(db, call, task.parent, id, change.unfinished))];
}

/** A task has one more unfinished part, or one fewer. */
function countPart(db: OrgDb, call: OrgCall, id: string, part: string, by: 1 | -1): Moved[] {
  const whole = db.one<{ state: TaskState; open_parts: number }>("UPDATE tasks SET open_parts = open_parts + ? WHERE id = ? RETURNING state, open_parts", by, id);
  if (whole?.state === "decomposed" && whole.open_parts === 0) return move(db, call, { id, to: "done", data: { rollup: true } });
  if (whole !== undefined && by === 1 && isSatisfied(whole.state)) return move(db, call, { id, to: "decomposed", data: { part } });
  return [];
}

/** Change the states of tasks, in order. Answers every task whose state changed, those they are parts of included. */
export function changeStates(db: OrgDb, call: OrgCall, moves: readonly Move[]): string[] {
  const moved = moves.flatMap((m) => move(db, call, m));
  const rescored = moved.filter((m) => m.rescores).map((m) => m.id);
  if (rescored.length > 0) markPrerequisites(db, rescored);
  return moved.map((m) => m.id);
}

/** Change a task's state. Answers every task whose state changed. */
export const changeState = (db: OrgDb, call: OrgCall, id: string, to: TaskState, more: Omit<Move, "id" | "to"> = {}): string[] => changeStates(db, call, [{ id, to, ...more }]);
