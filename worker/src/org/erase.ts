// When to erase a deleted organization (PLAN §11). The directory says whether it is deleted; this is
// only when the object is to ask, kept before the directory's change is made. So a deletion is never
// forgotten, and one that was undone, or never made, erases nothing (worker/src/durable/organization.ts).
import type { OrgDb } from "./db.ts";

export const eraseAt = (db: OrgDb, at: number | null): void => {
  db.run("UPDATE organization SET erase_at = ?", at);
};

/** When to ask; null while nobody has deleted it. */
export const nextErasure = (db: OrgDb): number | null => db.one<{ erase_at: number | null }>("SELECT erase_at FROM organization")?.erase_at ?? null;
