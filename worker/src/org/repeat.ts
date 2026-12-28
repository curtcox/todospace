// Repeating tasks (PLAN §5.8): once one is done, the next is reported, as whoever reported the first
// said it, and theirs to change. This looks for those that are done and have no next, after each
// call that changed something, so it does not matter how a task came to be done, and one there is no
// room for now is reported later. One that is opened and done again has its next already.
import { nextOf } from "../analysis/repeat.ts";
import { insertTasks } from "./adding.ts";
import type { OrgCall, OrgDb } from "./db.ts";
import { fieldsOf } from "./fields.ts";
import { afterReport, asSystem } from "./rules.ts";
import { stateIs } from "./sets.ts";
import { updateTask } from "./state.ts";
import { taskDetail } from "./views.ts";

/** How many are reported in one call. The rest are, in the next. */
const AT_ONCE = 100;

/** Report the next of each repeating task that is done. It is no part of anything, and waits for nothing but its time. */
export function addRepeats(db: OrgDb, call: OrgCall): void {
  // Named, since SQLite would sooner read every task that is done.
  const done = db.all<{ id: string; starts: number | null }>(`SELECT id, starts FROM tasks INDEXED BY tasks_repeat WHERE every IS NOT NULL AND next IS NULL AND ${stateIs("done")} ORDER BY id LIMIT ?`, AT_ONCE);
  const system = asSystem(call);
  for (const { id, starts } of done) {
    if (!db.hasRoom(1, call.now)) return;
    const task = taskDetail(db, id, call.now);
    const { every, est, asks, ...fields } = fieldsOf(task);
    if (every === null) continue;
    const next = {
      ...fields,
      every,
      ...(est === null ? {} : { est }),
      ...(asks === null ? {} : { asks }),
      ...nextOf({ every, value_curve: fields.value_curve, starts }, call.now),
      ...(task.related_to === null ? {} : { related_to: task.related_to }),
      follows: { task: id, reported_by: task.reported_by },
    };
    const added = insertTasks(db, system, [next]);
    updateTask(db, system, id, { next: added[0] ?? null });
    afterReport(db, system, added);
  }
}
