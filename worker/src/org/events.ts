// Reading the organization's event log (PLAN §2.1 and §11), which OrgDb.event appends to.
import { LIST_LIMITS, ORGANIZATION_EVENT, parseJson, type InputOf, type ReplyOf } from "@todospace/spec";
import { pageOf } from "../page.ts";
import { EVENT_COLUMNS, stored } from "../stored.ts";
import { iso } from "../time.ts";
import type { OrgCall, OrgDb } from "./db.ts";

export type EventRow = { seq: number; at: number; actor: string; credential: string | null; type: string; subject: string | null; data_json: string };

export const toEvent = ({ data_json, at, ...row }: EventRow): ReplyOf<"list_events">["events"][number] => stored(ORGANIZATION_EVENT, { ...row, at: iso(at), data: parseJson(data_json) }, `event ${String(row.seq)}`);

/** list_events: a page, newest first. */
export function listEvents(db: OrgDb, _call: OrgCall, { task, limit = LIST_LIMITS.default, before = Number.MAX_SAFE_INTEGER }: InputOf<"list_events">): ReplyOf<"list_events"> {
  const [where, args] = task === undefined ? ["", []] : ["subject = ? AND", [task]];
  const rows = db.all<EventRow>(`SELECT ${EVENT_COLUMNS} FROM events WHERE ${where} seq < ? ORDER BY seq DESC LIMIT ?`, ...args, before, limit + 1);
  const { page, next } = pageOf(rows, limit, (e) => e.seq);
  return { events: page.map(toEvent), next };
}
