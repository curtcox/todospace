// Publishing an organization's audit snapshots at HashBin (PLAN §8.8), with the key its owner gave. Run by its object
// on its alarm, outside its transactions, since hashing and HashBin both take time: how far it came is kept
// (worker/src/org/audit.ts), so one cut short goes on, and one published twice is there once, by its CID.
import { TEXT_MEDIA_TYPE, computeCid, hashAfter, snapshotText, type AuditedEvent } from "@todospace/spec";
import { hashedSoFar, keepHashed, keepSnapshot, nextSnapshot, snapshotFailed, toHash, type Hashed } from "../org/audit.ts";
import { contentKey } from "../org/content.ts";
import type { OrgDb } from "../org/db.ts";
import { oweForSnapshot } from "../org/money/owing.ts";
import type { Content } from "../providers/types.ts";
import { unpaid, whyOf, type Post } from "./messenger.ts";

/** How many times one alarm reads more events, so that a long history is hashed over several. */
const READS = 20;

/** Publish the next snapshot, if it is due. What fails is tried again later, so this never does. */
export async function publishSnapshot(db: OrgDb, post: Pick<Post, "unseal" | "isPaidFor" | "transaction"> & { content: () => Content }, now: number = Date.now()): Promise<void> {
  if ((nextSnapshot(db) ?? Infinity) > now) return;
  let keep: () => void;
  try {
    const from = hashedSoFar(db);
    const store = contentKey(db);
    if (from === undefined || store === null) return;
    let hashed: Hashed = from;
    for (let read = 0; ; read++) {
      const events: AuditedEvent[] = toHash(db, hashed);
      const last = events.at(-1);
      if (last === undefined) break;
      let { hash } = hashed;
      for (const event of events) hash = await hashAfter(hash, event);
      const next: Hashed = { seq: last.seq, hash };
      hashed = next;
      post.transaction(() => {
        keepHashed(db, next);
        oweForSnapshot(db, false);
      });
      // Still due, so the next alarm goes on.
      if (read === READS) return;
    }
    if (!(await post.isPaidFor())) throw unpaid();
    const { seq, hash } = hashed;
    const bytes = new TextEncoder().encode(snapshotText(hash));
    const cid = await computeCid(bytes);
    const { kept_until } = await post.content().publish(await post.unseal(store.key_sealed), { cid, bytes, type: `${TEXT_MEDIA_TYPE}; charset=utf-8`, keep_months: store.keep_months, now });
    keep = () => {
      keepSnapshot(db, { seq, cid, at: now, kept_until });
    };
  } catch (e) {
    const why = whyOf(e);
    keep = () => {
      snapshotFailed(db, why, now);
    };
  }
  post.transaction(() => {
    keep();
    oweForSnapshot(db, true);
  });
}
