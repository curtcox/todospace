// What was put at HashBin, and with whose key.
import { PRINCIPAL_ID } from "../fields.ts";
import { type Infer, s } from "../schema.ts";

export const PUBLISH_CONTENT_REPLY = s.obj({
  ref: s.str({ description: "The link to give as evidence: t256: and the content's 256t CID" }),
  url: s.nullable(s.str({ description: "Where anyone can read it" }), { description: "Null for content of 64 bytes or less, which its link holds: nothing was published" }),
  bytes: s.int({ minimum: 1 }),
  kept_until: s.nullable(s.time(), { description: "Until when it is paid for; null for what its link holds" }),
  microdollars: s.int({ minimum: 0, description: "What it cost the HashBin account: nothing if it was there already" }),
});
export type Published = Infer<typeof PUBLISH_CONTENT_REPLY>;

/** An audit snapshot (audit.ts). */
export const SNAPSHOT = s.obj({
  seq: s.int({ minimum: 1, description: "The last event it is of: it is of every one up to it" }),
  at: s.time({ description: "When it was published" }),
  ref: s.str({ description: "Its link: t256: and its 256t CID" }),
  url: s.str({ description: "Where anyone can read it" }),
  kept_until: s.time({ description: "Until when it is paid for" }),
});

const CONTENT_STORE = s.obj({
  keep_months: s.int({ minimum: 1 }),
  set_by: PRINCIPAL_ID,
  set_at: s.time(),
  snapshots: s.bool({ description: "Whether audit snapshots are published" }),
  last_snapshot: s.nullable(SNAPSHOT),
  snapshot_problem: s.nullable(s.str(), { description: "Why the latest could not be published, if so" }),
});
export type ContentStoreView = Infer<typeof CONTENT_STORE>;
export const CONTENT_STORE_OR_NONE = s.nullable(CONTENT_STORE, { description: "Null while nothing can be published" });
export const CONTENT_STORE_REPLY = s.obj({ store: CONTENT_STORE_OR_NONE });
