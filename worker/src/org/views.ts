// How a task is shown to callers: one shape for every operation that returns one.
import { capabilitiesOf } from "@todospace/spec";
import { ApiError } from "../errors.ts";
import type { OrgDb } from "./db.ts";

export type TaskView = {
  id: string;
  queue: string;
  title: string;
  body: string;
  state: string;
  needs: string[];
  importance: number;
  tags: string[];
  est: { p50_h: number; p90_h: number | null } | null;
  parent: string | null;
  related_to: string | null;
  attempts: number;
  reported_by: string;
  created_at: string;
};

interface TaskRow {
  id: string;
  queue: string;
  title: string;
  body: string;
  state: string;
  needs: string;
  importance: number;
  tags_json: string;
  est_p50_h: number | null;
  est_p90_h: number | null;
  parent: string | null;
  related_to: string | null;
  attempts: number;
  reported_by: string;
  created_at: number;
}

const stringList = (json: string): string[] => {
  const v: unknown = JSON.parse(json);
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
};

export function taskView(db: OrgDb, id: string): TaskView {
  const r = db.one<TaskRow & Record<string, number | string | null>>(
    "SELECT id, queue, title, body, state, needs, importance, tags_json, est_p50_h, est_p90_h, parent, related_to, attempts, reported_by, created_at FROM tasks WHERE id = ?",
    id,
  );
  if (r === undefined) throw new ApiError("not_found", `no task ${id}`);
  return {
    id: r.id,
    queue: r.queue,
    title: r.title,
    body: r.body,
    state: r.state,
    needs: capabilitiesOf(r.needs),
    importance: r.importance,
    tags: stringList(r.tags_json),
    est: r.est_p50_h === null ? null : { p50_h: r.est_p50_h, p90_h: r.est_p90_h },
    parent: r.parent,
    related_to: r.related_to,
    attempts: r.attempts,
    reported_by: r.reported_by,
    created_at: new Date(r.created_at).toISOString(),
  };
}
