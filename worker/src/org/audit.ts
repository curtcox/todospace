// Audit snapshots (PLAN §8.8; spec/src/audit.ts): what is kept of them, and when the next is due. The daily run
// asks for one; worker/src/durable/snapshots.ts hashes and publishes, outside any transaction.
import { CID_SCHEME, contentUrl, type AuditedEvent, type ContentStoreView, type OrganizationExport } from "@todospace/spec";
import { EVENT_COLUMNS } from "../stored.ts";
import { iso } from "../time.ts";
import type { OrgDb } from "./db.ts";
import { toEvent, type EventRow } from "./events.ts";
import { afterFailures } from "./topics.ts";

/** How many events are hashed at once. */
const HASHED_AT_ONCE = 500;
/** How often one is tried before it waits for the next daily run: over some hours. */
const TRIES = 8;

export type SnapshotRow = { seq: number; cid: string; at: number; kept_until: number };
export const SNAPSHOT_COLUMNS = "seq, cid, at, kept_until";
export const toSnapshot = ({ seq, cid, at, kept_until }: SnapshotRow): OrganizationExport["snapshots"][number] => ({ seq, at: iso(at), ref: CID_SCHEME + cid, url: contentUrl(cid), kept_until: iso(kept_until) });

const lastSnapshot = (db: OrgDb): SnapshotRow | undefined => db.one<SnapshotRow>(`SELECT ${SNAPSHOT_COLUMNS} FROM snapshots ORDER BY seq DESC LIMIT 1`);

/** What owners are shown of them. */
export function snapshotsNow(db: OrgDb): Pick<ContentStoreView, "last_snapshot" | "snapshot_problem"> {
  const last = lastSnapshot(db);
  return { last_snapshot: last === undefined ? null : toSnapshot(last), snapshot_problem: db.one<{ problem: string | null }>("SELECT problem FROM hashed WHERE one = 1")?.problem ?? null };
}

const isOn = (db: OrgDb): boolean => db.one<{ snapshots: number }>("SELECT snapshots FROM content_store WHERE one = 1")?.snapshots === 1;

/** Publish one soon, if they are wanted and anything happened since the last. */
export function snapshotSoon(db: OrgDb, org: string, now: number): void {
  if (!isOn(db) || db.one("SELECT 1 FROM events WHERE seq > ? LIMIT 1", lastSnapshot(db)?.seq ?? 0) === undefined) return;
  db.run("INSERT INTO hashed (one, seq, hash, due_at) VALUES (1, 0, ?, ?) ON CONFLICT DO UPDATE SET due_at = excluded.due_at, failures = 0", org, now);
}

/** When to publish the next; null while none is asked for. */
export const nextSnapshot = (db: OrgDb): number | null => (isOn(db) ? (db.one<{ due_at: number | null }>("SELECT due_at FROM hashed WHERE one = 1")?.due_at ?? null) : null);

/** How far the events are hashed. */
export interface Hashed {
  seq: number;
  hash: string;
}
export const hashedSoFar = (db: OrgDb): Hashed | undefined => db.one<{ seq: number; hash: string }>("SELECT seq, hash FROM hashed WHERE one = 1");
export const keepHashed = (db: OrgDb, { seq, hash }: Hashed): void => {
  db.run("UPDATE hashed SET seq = ?, hash = ? WHERE one = 1", seq, hash);
};
/** The next events to hash, as an export has them. */
export const toHash = (db: OrgDb, { seq }: Hashed): AuditedEvent[] => db.all<EventRow>(`SELECT ${EVENT_COLUMNS} FROM events WHERE seq > ? ORDER BY seq LIMIT ?`, seq, HASHED_AT_ONCE).map(toEvent);

/** One is published. */
export function keepSnapshot(db: OrgDb, { seq, cid, at, kept_until }: SnapshotRow): void {
  db.run("INSERT OR REPLACE INTO snapshots (seq, cid, at, kept_until) VALUES (?, ?, ?, ?)", seq, cid, at, kept_until);
  db.run("UPDATE hashed SET due_at = NULL, failures = 0, problem = NULL WHERE one = 1");
}

/** It could not be: why, for owners to see, and when to try again. */
export function snapshotFailed(db: OrgDb, why: string, now: number): void {
  const failures = (db.one<{ failures: number }>("SELECT failures FROM hashed WHERE one = 1")?.failures ?? 0) + 1;
  db.run("UPDATE hashed SET failures = ?, problem = ?, due_at = ? WHERE one = 1", failures, why, failures < TRIES ? now + afterFailures(failures) : null);
}
