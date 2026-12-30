// Whose key the organization's members publish texts at HashBin with (PLAN §8.8), which an owner
// sets. The publishing itself, which takes time, is the Worker's (worker/src/ops/content.ts).
import { KEPT_MONTHS, type InputOf, type ReplyOf } from "@todospace/spec";
import { noStore } from "../errors.ts";
import { iso } from "../time.ts";
import { snapshotSoon, snapshotsNow } from "./audit.ts";
import type { OrgCall, OrgDb } from "./db.ts";

/** A HashBin key, sealed, and how long to keep what is published with it. A type, not an interface, so OrgDb reads it as a row. */
export type ContentKey = { key_sealed: string; keep_months: number };
type StoreRow = ContentKey & { snapshots: number; set_by: string; set_at: number };

const storeOf = (db: OrgDb): StoreRow | undefined => db.one<StoreRow>("SELECT key_sealed, keep_months, snapshots, set_by, set_at FROM content_store WHERE one = 1");

/** What the Worker publishes with; null where nothing can be. */
export function contentKey(db: OrgDb): ContentKey | null {
  const store = storeOf(db);
  return store === undefined ? null : { key_sealed: store.key_sealed, keep_months: store.keep_months };
}

/** publish_content, as far as the organization is asked: whether it may be done. The Worker does it, and fills in the reply. */
export function publishContent(db: OrgDb): ReplyOf<"publish_content"> {
  if (storeOf(db) === undefined) throw noStore("nothing can be published for this organization until an owner sets a HashBin key (set_content_store). A 256t link made elsewhere does as well");
  return { ref: "", url: null, bytes: 1, kept_until: null, microdollars: 0 };
}

export const notePublished = (db: OrgDb, call: OrgCall, cid: string, bytes: number): void => {
  db.event(call, "content.published", null, { cid, bytes });
};

/** get_content_store */
export function getContentStore(db: OrgDb): ReplyOf<"get_content_store"> {
  const store = storeOf(db);
  return { store: store === undefined ? null : { keep_months: store.keep_months, set_by: store.set_by, set_at: iso(store.set_at), snapshots: store.snapshots === 1, ...snapshotsNow(db) } };
}

/** set_content_store. The Worker has tried the key, and sealed it. */
export function setContentStore(db: OrgDb, call: OrgCall, { key, keep_months = KEPT_MONTHS.default, snapshots }: InputOf<"set_content_store">): ReplyOf<"set_content_store"> {
  const was = storeOf(db);
  const sealed = key ?? was?.key_sealed;
  if (sealed === undefined) throw noStore("publishing at HashBin needs an API key from there");
  const [before, on] = [was?.snapshots === 1, snapshots ?? was?.snapshots === 1];
  db.run("INSERT OR REPLACE INTO content_store (one, key_sealed, keep_months, snapshots, set_by, set_at) VALUES (1, ?, ?, ?, ?, ?)", sealed, keep_months, on ? 1 : 0, call.actor, call.now);
  db.event(call, "content_store.set", null, { keep_months, snapshots: on });
  // The first shows that it works; another key may do what the last could not.
  if (on && (!before || key !== undefined)) snapshotSoon(db, call.org, call.now);
  return getContentStore(db);
}

/** remove_content_store. Nothing changes if there was none. */
export function removeContentStore(db: OrgDb, call: OrgCall): ReplyOf<"remove_content_store"> {
  if (storeOf(db) !== undefined) {
    db.run("DELETE FROM content_store WHERE one = 1");
    db.event(call, "content_store.removed", null);
  }
  return { store: null };
}
