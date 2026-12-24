// Putting right what was reported (PLAN §2.2): cancelling a task that is not to be done, opening one
// again, and changing what one says and waits for. For whoever reported it, or someone who may act on what others did (an owner).
import { capabilitiesOf, capabilitySignature, isSatisfied, keysOf, type InputOf, type ReplyOf, type SystemRule, type TaskDetail, type TaskState } from "@todospace/spec";
import { ApiError } from "../errors.ts";
import { requireQueue, type OrgCall, type OrgDb } from "./db.ts";
import { columnsOf, requireSound, type TaskFields } from "./fields.ts";
import { addEdge, removeEdge, unknownTask } from "./graph.ts";
import { isAmong, leaseOn, takeBack } from "./leases.ts";
import { requireDeclared } from "./queues.ts";
import { externalId } from "./outside.ts";
import { changeState, changeStates, updateTask } from "./state.ts";
import { reindexTask } from "./texts.ts";
import { taskDetail } from "./views.ts";

type Reported = { id: string; state: TaskState; queue: string; parent: string | null; related_to: string | null; origin: string | null; reported_by: string };
const find = (db: OrgDb, id: string): Reported | undefined => db.one<Reported>("SELECT id, state, queue, parent, related_to, origin, reported_by FROM tasks WHERE id = ?", id);

/** The task whose reporter may change this one too: the one it was added about by the system, or is a part of. */
const under = ({ origin, related_to, parent }: Reported): string | null => (origin === null ? parent : related_to);

/** Whether the caller, or an agent of theirs, reported the task or one it is under. */
function isTheirs(db: OrgDb, call: OrgCall, task: Reported): boolean {
  for (let at: Reported | undefined = task; at !== undefined; at = findUnder(db, at)) {
    if (isAmong({ member: call.actor }, at.reported_by)) return true;
  }
  return false;
}

function findUnder(db: OrgDb, task: Reported): Reported | undefined {
  const above = under(task);
  return above === null ? undefined : find(db, above);
}

/** Refuse a change to a task that someone else reported, unless the caller may act on those (an owner). */
function requireReporter(db: OrgDb, call: OrgCall, task: Reported): void {
  if (call.others !== true && !isTheirs(db, call, task)) throw new ApiError("forbidden", `${task.id} was reported by ${task.reported_by}: they or an owner may do this`, { reason: "not_your_task", task: task.id });
}

/** The task a call names, if the caller may change it. */
function requireTheirs(db: OrgDb, call: OrgCall, id: string): Reported {
  const task = find(db, id);
  if (task === undefined) throw unknownTask(`no task ${id}`, id);
  requireReporter(db, call, task);
  requireQueue(call, task.queue);
  return task;
}

/** The task a call names, if the caller may change it and it is still to be done. */
function requireUnfinished(db: OrgDb, call: OrgCall, id: string): Reported {
  const task = requireTheirs(db, call, id);
  if (isSatisfied(task.state)) throw new ApiError("conflict", `${id} is ${task.state} already`, { reason: "finished", state: task.state });
  return task;
}

/** What the system adds to get a task done, of no use once it is, and what it adds once it is done. */
const TOWARDS = ["decompose", "research", "experiment"] as const satisfies readonly SystemRule[];
const ABOUT = [...TOWARDS, "review"] as const satisfies readonly SystemRule[];

type Unfinished = { id: string; state: TaskState };
const unfinished = (tasks: readonly Unfinished[]): string[] => tasks.filter((t) => !isSatisfied(t.state)).map((t) => t.id);
const addedFor = (db: OrgDb, id: string, rules: readonly SystemRule[]): string[] =>
  unfinished(db.all<Unfinished>("SELECT id, state FROM tasks WHERE origin IS NOT NULL AND related_to = ? AND origin IN (SELECT value FROM json_each(?)) ORDER BY id", id, JSON.stringify(rules)));

type Data = Record<string, unknown>;
/** A task, its unfinished parts and what the system added for it, each with what its event says. The task comes first, so that its last part does not finish it. */
const withIts = (db: OrgDb, id: string, data: Data): [string, Data][] => [
  [id, data],
  ...[...unfinished(db.all<Unfinished>("SELECT id, state FROM tasks WHERE parent = ? ORDER BY id", id)), ...addedFor(db, id, ABOUT)].flatMap((other) => withIts(db, other, { ...data, with: id })),
];

/** Cancel tasks, taking them back from the workers who hold them. One found twice, as a review of a part is, goes once. */
function cancel(db: OrgDb, call: OrgCall, tasks: readonly [string, Data][]): string[] {
  const going = new Map<string, Data>();
  for (const [id, data] of tasks) if (!going.has(id)) going.set(id, data);
  for (const id of going.keys()) {
    const lease = leaseOn(db, id);
    if (lease !== null) takeBack(db, call, lease);
  }
  changeStates(db, call, [...going].map(([id, data]) => ({ id, to: "cancelled", data })));
  return [...going.keys()];
}

/** A task's work is done, or is in its parts: cancel what the system added to get it done. */
export function withdraw(db: OrgDb, call: OrgCall, id: string): void {
  cancel(db, call, addedFor(db, id, TOWARDS).flatMap((other) => withIts(db, other, { with: id })));
}

/** cancel_task */
export function cancelTask(db: OrgDb, call: OrgCall, { task: id, reason }: InputOf<"cancel_task">): ReplyOf<"cancel_task"> {
  requireUnfinished(db, call, id);
  return { cancelled: cancel(db, call, withIts(db, id, reason === undefined ? {} : { reason })) };
}

/** The tasks this one is a part of that reopening it opens again: those finished, up to the first that is not. */
function reopenedWith(db: OrgDb, { parent }: Reported): Reported[] {
  const whole = parent === null ? undefined : find(db, parent);
  return whole === undefined || !isSatisfied(whole.state) ? [] : [whole, ...reopenedWith(db, whole)];
}

/** reopen_task. A whole that was cancelled comes back with its part, so that is for whoever could reopen the whole. */
export function reopenTask(db: OrgDb, call: OrgCall, { task: id, reason }: InputOf<"reopen_task">): ReplyOf<"reopen_task"> {
  const task = requireTheirs(db, call, id);
  if (!isSatisfied(task.state)) throw new ApiError("conflict", `${id} is ${task.state}, not finished`, { reason: "not_finished", state: task.state });
  if (db.one("SELECT 1 AS yes FROM tasks WHERE parent = ? LIMIT 1", id) !== undefined) throw new ApiError("conflict", `${id} was split, so its work is in its parts: reopen those that are to be done`, { reason: "has_parts" });
  for (const whole of reopenedWith(db, task)) if (whole.state === "cancelled") requireReporter(db, call, whole);
  return { reopened: changeState(db, call, id, "open", reason === undefined ? {} : { data: { reason } }) };
}

/** What decides who may be given a task, and when. */
const GIVING: readonly (keyof TaskFields)[] = ["queue", "needs", "not_before"];

/** edit_task */
export function editTask(db: OrgDb, call: OrgCall, { organization: _org, task: id, needs, not_before, ...given }: InputOf<"edit_task">): ReplyOf<"edit_task"> {
  const { state, queue: from } = requireUnfinished(db, call, id);
  if (given.queue !== undefined) {
    requireQueue(call, given.queue);
    requireDeclared(db, given.queue, from);
  }
  return changeTask(db, call, id, { ...given, ...(needs === undefined ? {} : { needs }), ...(not_before === undefined ? {} : { not_before }) }, state === "leased");
}

/** Change what a task says, but not who may be given it, nor when, while a worker holds it. */
export function changeTask(db: OrgDb, call: OrgCall, id: string, { needs, not_before, ...given }: Omit<InputOf<"edit_task">, "organization" | "task">, held_now: boolean): TaskDetail {
  requireSound(given);
  const t = taskDetail(db, id, call.now);
  const ms = (time: string | null) => (time === null ? null : Date.parse(time));
  const { title, body, queue, importance, value_curve, tags, est } = t;
  const was: TaskFields = { title, body, queue, needs: t.needs, importance, value_curve, not_before: ms(t.not_before), est: est && { p50: est.p50_h, ...(est.p90_h === null ? {} : { p90: est.p90_h }) }, tags };
  const now: TaskFields = { ...was, ...given, ...(needs === undefined ? {} : { needs: capabilitiesOf(capabilitySignature(needs)) }), ...(not_before === undefined ? {} : { not_before: ms(not_before) }) };
  const changed = keysOf(now).filter((f) => JSON.stringify(now[f]) !== JSON.stringify(was[f]));
  if (changed.length === 0) return t;
  const held = changed.filter((f) => GIVING.includes(f));
  if (held_now && held.length > 0) throw new ApiError("conflict", `a worker holds ${id}, so its ${held.join(" and ")} can't change until they are done or give it back`, { reason: "task_held", fields: held });
  const columns = columnsOf(now);
  updateTask(db, call, id, { ...columns, rescore_at: 0 });
  reindexTask(db, id, was, now);
  // What each was, as get_task showed it, but for a body, which can be long.
  db.event(call, "task.edited", id, { changed, was: Object.fromEntries(changed.filter((f) => f !== "body").map((f) => [f, t[f]])) });
  return taskDetail(db, id, call.now);
}

/** add_edge */
export function dependOn(db: OrgDb, call: OrgCall, { task: id, after }: InputOf<"add_edge">): ReplyOf<"add_edge"> {
  requireUnfinished(db, call, id);
  if (find(db, after) === undefined && db.one("SELECT 1 AS yes FROM externals WHERE id = ?", after) === undefined) throw unknownTask(`after: no task ${after}`, after);
  addEdge(db, call, id, after);
  return taskDetail(db, id, call.now);
}

/** add_external_edge */
export function dependOnOutside(db: OrgDb, call: OrgCall, { task: id, external }: InputOf<"add_external_edge">): ReplyOf<"add_external_edge"> {
  requireUnfinished(db, call, id);
  addEdge(db, call, id, externalId(db, call, external));
  return taskDetail(db, id, call.now);
}

/** remove_edge */
export function stopDepending(db: OrgDb, call: OrgCall, { task: id, after }: InputOf<"remove_edge">): ReplyOf<"remove_edge"> {
  requireUnfinished(db, call, id);
  removeEdge(db, call, id, after);
  return taskDetail(db, id, call.now);
}
