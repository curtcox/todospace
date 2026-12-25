// The queues an organization declares (PLAN §9). It need declare none, and then a queue is there once
// a task names it. Once it declares any, a name not declared is refused, so that a mistyped one does
// not make a queue nobody asks for work from.
import { DEFAULT_QUEUE, defined, type InputOf, type QueueView, type ReplyOf } from "@todospace/spec";
import { ApiError } from "../errors.ts";
import { iso } from "../time.ts";
import type { OrgCall, OrgDb } from "./db.ts";

export type QueueRow = { name: string; description: string | null; needs_approval: number; outsiders: number; declared_by: string; declared_at: number };
export const QUEUE_COLUMNS = "name, description, needs_approval, outsiders, declared_by, declared_at";
export const toQueue = (r: QueueRow): QueueView => ({ queue: r.name, description: r.description, needs_approval: r.needs_approval === 1, outsiders: r.outsiders === 1, declared_by: r.declared_by, declared_at: iso(r.declared_at) });

function declared(db: OrgDb): QueueRow[] {
  return db.all<QueueRow>(`SELECT ${QUEUE_COLUMNS} FROM queues ORDER BY name`);
}

/** Refuse to put a task in a queue that is not declared, if any are. The default queue always is one, as is the one its work is in already. */
export function requireDeclared(db: OrgDb, queue: string, already?: string): void {
  if (queue === DEFAULT_QUEUE || queue === already) return;
  const names = declared(db).map((q) => q.name).filter((n) => n !== DEFAULT_QUEUE);
  if (names.length === 0 || names.includes(queue)) return;
  throw new ApiError("conflict", `there is no queue ${queue}: this organization has ${[DEFAULT_QUEUE, ...names].join(", ")}`, { reason: "undeclared_queue", queue, queues: names });
}

/**
 * Refuse a call that would finish a task here, split it, or take it out of the queue, where the queue
 * needs someone's approval for that and the call has none. The Worker then gets one, and calls again.
 */
export function requireApproval(db: OrgDb, call: OrgCall, queue: string): void {
  if (call.approved === true || db.one("SELECT 1 AS yes FROM queues WHERE name = ? AND needs_approval = 1", queue) === undefined) return;
  throw new ApiError("step_up_required", `the queue ${queue} needs someone's approval for this`, { reason: "queue_needs_approval", queue });
}

/** The queues people who are no members may report work to. */
export const openToOutsiders = (db: OrgDb): string[] => declared(db).filter((q) => q.outsiders === 1).map((q) => q.name);

/** list_queues */
export const listQueues = (db: OrgDb): ReplyOf<"list_queues"> => ({ queues: declared(db).map(toQueue) });

/** create_queue */
export function createQueue(db: OrgDb, call: OrgCall, { queue, description, needs_approval, outsiders }: InputOf<"create_queue">): QueueView {
  const row = db.one<QueueRow>(
    `INSERT INTO queues (name, description, needs_approval, declared_by, declared_at, outsiders) VALUES (?1, ?2, COALESCE(?3, 0), ?4, ?5, COALESCE(?6, 0))
     ON CONFLICT (name) DO UPDATE SET description = excluded.description, needs_approval = COALESCE(?3, needs_approval), outsiders = COALESCE(?6, outsiders) RETURNING ${QUEUE_COLUMNS}`,
    queue,
    description ?? null,
    needs_approval === undefined ? null : Number(needs_approval),
    call.actor,
    call.now,
    outsiders === undefined ? null : Number(outsiders),
  );
  if (row === undefined) throw new Error("a queue was not kept");
  db.event(call, "queue.declared", queue, defined({ description, needs_approval, outsiders }));
  return toQueue(row);
}

/** remove_queue */
export function removeQueue(db: OrgDb, call: OrgCall, { queue }: InputOf<"remove_queue">): ReplyOf<"remove_queue"> {
  if (db.one("DELETE FROM queues WHERE name = ? RETURNING name", queue) === undefined) throw new ApiError("not_found", `the queue ${queue} is not declared`, { reason: "undeclared_queue" });
  db.event(call, "queue.removed", queue);
  return { removed: queue };
}
