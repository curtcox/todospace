// The record of changes to organizations, members and invitations (PLAN §11), in D1.
import { MEMBER_CHANGE, isRecord, parseJson, type DirectoryEventType, type MemberChange, type ReplyOf } from "@todospace/spec";
import type { Principal } from "../auth/principal.ts";
import { pageOf } from "../page.ts";
import { EVENT_COLUMNS, stored } from "../stored.ts";
import { iso } from "../time.ts";

/** Who makes a change, from which credential, and when: for the record of it. */
export interface Change {
  /** The principal's id. */
  by: string;
  credential: string;
  now: number;
}

/** The change a call is making. */
export const changeOf = ({ principal, now }: { principal: Principal; now: number }): Change => ({ by: principal.id, credential: principal.credentialId, now });

/**
 * The record of a change (PLAN §11). It goes last in the change's transaction, and is written only
 * if the statement before it changed something, so there is one for each change made and no other.
 */
export const recorded = (db: D1Database, { by, credential, now }: Change, organization: string, type: DirectoryEventType, subject: string, data: Record<string, unknown> = {}): D1PreparedStatement =>
  db
    .prepare("INSERT INTO directory_events (organization, at, actor, credential, type, subject, data_json) SELECT ?, ?, ?, ?, ?, ?, ? WHERE changes() > 0")
    .bind(organization, now, by, credential, type, subject, JSON.stringify(data));

type EventRow = { seq: number; at: number; actor: string; credential: string; type: string; subject: string; data_json: string };

const toChange = ({ data_json, at, ...row }: EventRow): MemberChange => {
  const data = parseJson(data_json);
  return stored(MEMBER_CHANGE, { ...(isRecord(data) ? data : {}), ...row, at: iso(at) }, `directory event ${String(row.seq)}`);
};

/** The record of changes, newest first, a page at a time. */
export async function memberChanges(db: D1Database, organization: string, limit: number, before: number | null): Promise<ReplyOf<"list_member_changes">> {
  const { results } = await db
    .prepare(`SELECT ${EVENT_COLUMNS} FROM directory_events WHERE organization = ? AND seq < ? ORDER BY seq DESC LIMIT ?`)
    .bind(organization, before ?? Number.MAX_SAFE_INTEGER, limit + 1)
    .all<EventRow>();
  const { page, next } = pageOf(results, limit, (e) => e.seq);
  return { changes: page.map(toChange), next };
}

/** The same, oldest first and after a place, for an export. */
export async function changesAfter(db: D1Database, organization: string, limit: number, after: number): Promise<ReplyOf<"list_member_changes">> {
  const { results } = await db.prepare(`SELECT ${EVENT_COLUMNS} FROM directory_events WHERE organization = ? AND seq > ? ORDER BY seq LIMIT ?`).bind(organization, after, limit + 1).all<EventRow>();
  const { page, next } = pageOf(results, limit, (e) => e.seq);
  return { changes: page.map(toChange), next };
}
