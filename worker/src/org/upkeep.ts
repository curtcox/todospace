// Putting right what was reported (PLAN §2.2): cancelling a task that is not to be done, and opening
// one again. For whoever reported it, or someone who may act on what others did (an owner).
import { isSatisfied, type InputOf, type ReplyOf, type TaskState } from "@todospace/spec";
import { ApiError } from "../errors.ts";
import { requireQueue, type OrgCall, type OrgDb } from "./db.ts";
import { finishTask, unfinishTask, unknownTask } from "./graph.ts";
import { isAmong, leaseOn, takeBack } from "./leases.ts";
import { markPrerequisites } from "./order.ts";

type Reported = { id: string; state: TaskState; queue: string; parent: string | null; reported_by: string };
const find = (db: OrgDb, id: string): Reported | undefined => db.one<Reported>("SELECT id, state, queue, parent, reported_by FROM tasks WHERE id = ?", id);

/** Whether the caller, or an agent of theirs, reported the task or one it is a part of. */
function isTheirs(db: OrgDb, call: OrgCall, task: Reported): boolean {
  for (let at: Reported | undefined = task; at !== undefined; at = at.parent === null ? undefined : find(db, at.parent)) {
    if (isAmong({ member: call.actor }, at.reported_by)) return true;
  }
  return false;
}

/** The task a call names, if the caller may change it. */
function requireTheirs(db: OrgDb, call: OrgCall, id: string): Reported {
  const task = find(db, id);
  if (task === undefined) throw unknownTask(`no task ${id}`, id);
  if (call.others !== true && !isTheirs(db, call, task)) throw new ApiError("forbidden", `${id} was reported by ${task.reported_by}: they or an owner may do this`, { reason: "not_your_task" });
  requireQueue(call, task.queue);
  return task;
}

/** Cancel a task and its unfinished parts. The task goes first, so that its last part does not finish it. */
function cancel(db: OrgDb, call: OrgCall, id: string, data: Record<string, unknown>): string[] {
  const lease = leaseOn(db, id);
  if (lease !== null) takeBack(db, call, lease);
  finishTask(db, call, id, "cancelled", data);
  const parts = db.all<{ id: string; state: TaskState }>("SELECT id, state FROM tasks WHERE parent = ? ORDER BY id", id);
  return [id, ...parts.filter((p) => !isSatisfied(p.state)).flatMap((p) => cancel(db, call, p.id, { ...data, with: id }))];
}

/** cancel_task */
export function cancelTask(db: OrgDb, call: OrgCall, { task: id, reason }: InputOf<"cancel_task">): ReplyOf<"cancel_task"> {
  const task = requireTheirs(db, call, id);
  if (isSatisfied(task.state)) throw new ApiError("conflict", `${id} is ${task.state} already`, { reason: "finished", state: task.state });
  const cancelled = cancel(db, call, id, reason === undefined ? {} : { reason });
  markPrerequisites(db, cancelled);
  return { cancelled };
}

/** reopen_task */
export function reopenTask(db: OrgDb, call: OrgCall, { task: id, reason }: InputOf<"reopen_task">): ReplyOf<"reopen_task"> {
  const task = requireTheirs(db, call, id);
  if (!isSatisfied(task.state)) throw new ApiError("conflict", `${id} is ${task.state}, not finished`, { reason: "not_finished", state: task.state });
  if (db.one("SELECT 1 AS yes FROM tasks WHERE parent = ? LIMIT 1", id) !== undefined) throw new ApiError("conflict", `${id} was split, so its work is in its parts: reopen those that are to be done`, { reason: "has_parts" });
  const reopened = unfinishTask(db, call, id, "open", reason === undefined ? {} : { reason });
  markPrerequisites(db, reopened);
  return { reopened };
}
