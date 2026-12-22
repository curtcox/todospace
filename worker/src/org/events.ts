// Reading the organization's event log (PLAN §2.1 and §11), which OrgDb.event appends to.
import { LIST_LIMITS, ORGANIZATION_EVENT, parseJson, validate, type InputOf, type ReplyOf } from "@todospace/spec";
import { pageOf } from "../page.ts";
import { iso } from "../time.ts";
import type { OrgCall, OrgDb } from "./db.ts";

type Row = { seq: number; at: number; actor: string; credential: string | null; type: string; subject: string | null; data_json: string };

/** list_events: a page, newest first. */
export function listEvents(db: OrgDb, _call: OrgCall, { task, limit = LIST_LIMITS.default, before = Number.MAX_SAFE_INTEGER }: InputOf<"list_events">): ReplyOf<"list_events"> {
  const [where, args] = task === undefined ? ["", []] : ["subject = ? AND", [task]];
  const rows = db.all<Row>(`SELECT seq, at, actor, credential, type, subject, data_json FROM events WHERE ${where} seq < ? ORDER BY seq DESC LIMIT ?`, ...args, before, limit + 1);
  const { page, next } = pageOf(rows, limit, (e) => e.seq);
  const events = page.map(({ data_json, at, ...row }) => {
    const { value, problems } = validate(ORGANIZATION_EVENT, { ...row, at: iso(at), data: parseJson(data_json) });
    if (problems.length) throw new Error(`events ${String(row.seq)} is not an event: ${problems.map((p) => `${p.path} ${p.message}`).join("; ")}`);
    return value;
  });
  return { events, next };
}
