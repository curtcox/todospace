// search_tasks: tasks by their words (PLAN §5.1), over the full-text index texts.ts writes.
import { LIST_LIMITS, type InputOf, type ReplyOf, type TaskDetail } from "@todospace/spec";
import { searchQuery } from "../analysis/words.ts";
import type { OrgCall, OrgDb } from "./db.ts";
import { TASK_COLUMNS, afterColumn, toDetail, type DetailRow } from "./views.ts";

/** The best matches first. A task matches when one of its texts has every word: its title and body, a note, or an attempt's notes. */
export function searchTasks(db: OrgDb, call: OrgCall, { text, state, queue, limit = LIST_LIMITS.default }: InputOf<"search_tasks">): ReplyOf<"search_tasks"> {
  const query = searchQuery(text);
  if (query === null) return { tasks: [] };
  const filters = [...(state === undefined ? [] : [["state", state] as const]), ...(queue === undefined ? [] : [["queue", queue] as const])];
  const columns = TASK_COLUMNS.split(", ").map((c) => `t.${c}`).join(", ");
  const matches = db.each<DetailRow>(
    limit,
    `SELECT ${columns}, ${afterColumn("t")} FROM task_search s CROSS JOIN task_texts x ON x.id = s.rowid CROSS JOIN tasks t ON t.id = x.task_id
     WHERE s.task_search MATCH ? ${filters.map(([column]) => `AND t.${column} = ?`).join(" ")} ORDER BY s.rank`,
    query,
    ...filters.map(([, value]) => value),
  );
  // Several of a task's texts may match: it is listed once, by the best.
  const found = new Map<string, TaskDetail>();
  for (const row of matches) {
    if (!found.has(row.id)) found.set(row.id, toDetail(row, call.now));
    if (found.size === limit) break;
  }
  return { tasks: [...found.values()] };
}
