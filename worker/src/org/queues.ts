// The queues an organization declares (PLAN §9). It need declare none, and then a queue is there once
// a task names it. Once it declares any, a name not declared is refused, so that a mistyped one does
// not make a queue nobody asks for work from.
import { DEFAULT_QUEUE, type InputOf, type QueueView, type ReplyOf } from "@todospace/spec";
import { ApiError } from "../errors.ts";
import { iso } from "../time.ts";
import type { OrgCall, OrgDb } from "./db.ts";

type QueueRow = { name: string; description: string | null; declared_by: string; declared_at: number };
const toView = (r: QueueRow): QueueView => ({ queue: r.name, description: r.description, declared_by: r.declared_by, declared_at: iso(r.declared_at) });

function declared(db: OrgDb): QueueRow[] {
  return db.all<QueueRow>("SELECT name, description, declared_by, declared_at FROM queues ORDER BY name");
}

/** Refuse to put a task in a queue that is not declared, if any are. The default queue always is one, as is the one its work is in already. */
export function requireDeclared(db: OrgDb, queue: string, already?: string): void {
  if (queue === DEFAULT_QUEUE || queue === already) return;
  const names = declared(db).map((q) => q.name);
  if (names.length === 0 || names.includes(queue)) return;
  throw new ApiError("conflict", `there is no queue ${queue}: this organization has ${[DEFAULT_QUEUE, ...names.filter((n) => n !== DEFAULT_QUEUE)].join(", ")}`, { reason: "undeclared_queue", queue, queues: names });
}

/** list_queues */
export const listQueues = (db: OrgDb): ReplyOf<"list_queues"> => ({ queues: declared(db).map(toView) });

/** create_queue */
export function createQueue(db: OrgDb, call: OrgCall, { queue, description }: InputOf<"create_queue">): QueueView {
  const row = db.one<QueueRow>(
    `INSERT INTO queues (name, description, declared_by, declared_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (name) DO UPDATE SET description = excluded.description RETURNING name, description, declared_by, declared_at`,
    queue,
    description ?? null,
    call.actor,
    call.now,
  );
  if (row === undefined) throw new Error("a queue was not kept");
  db.event(call, "queue.declared", queue, description === undefined ? {} : { description });
  return toView(row);
}

/** remove_queue */
export function removeQueue(db: OrgDb, call: OrgCall, { queue }: InputOf<"remove_queue">): ReplyOf<"remove_queue"> {
  if (db.one("DELETE FROM queues WHERE name = ? RETURNING name", queue) === undefined) throw new ApiError("not_found", `the queue ${queue} is not declared`, { reason: "undeclared_queue" });
  db.event(call, "queue.removed", queue);
  return { removed: queue };
}
