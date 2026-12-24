// Which tasks a manager asks about (PLAN §4.1): those in a queue, with a tag, a task with all its
// parts, one reporter's, or those a worker holds; all of them unless it says.
import type { OrgDb } from "./db.ts";
import { isTask, unknownTask } from "./graph.ts";

export interface Scope {
  queue?: string;
  tag?: string;
  within?: string;
  reported_by?: string;
  worker?: string;
}

/** What is asked about, in SQL over tasks as a table of that name, and its arguments. */
export interface InScope {
  sql: string;
  args: string[];
}

const EVERYTHING = "TRUE";

export function scopeSql(db: OrgDb, scope: Scope, table = "tasks"): InScope {
  const all: string[] = [];
  const args: string[] = [];
  const only = (value: string | undefined, sql: string) => {
    if (value === undefined) return;
    all.push(sql);
    args.push(value);
  };
  if (scope.within !== undefined && !isTask(db, scope.within)) throw unknownTask(`within: no task ${scope.within}`, scope.within);
  only(scope.queue, `${table}.queue = ?`);
  only(scope.tag, `EXISTS (SELECT 1 FROM task_tags g WHERE g.tag = ? AND g.task_id = ${table}.id)`);
  only(scope.within, `${table}.id IN (WITH RECURSIVE within (id) AS (SELECT ? UNION SELECT p.id FROM within CROSS JOIN tasks p ON p.parent = within.id) SELECT id FROM within)`);
  only(scope.reported_by, `${table}.reported_by = ?`);
  only(scope.worker, `${table}.id IN (SELECT task_id FROM leases h WHERE h.worker = ?)`);
  return { sql: all.join(" AND ") || EVERYTHING, args };
}
