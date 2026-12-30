// Audit snapshots (PLAN §8.8; docs/audit.md): a hash of every event so far, published at HashBin, by which whoever has
// the organization's export can tell later that none was changed since. Each event is hashed with the hash
// before it, so that a new snapshot reads only what is new, and a changed event changes every hash after it.
// spec/vectors/audit.json holds the format: another could not check the snapshots there are.
import { SERVICE_NAME } from "./about.ts";
import { sha256Hex } from "./hash.ts";
import type { OrganizationExport } from "./export.ts";

export type AuditedEvent = OrganizationExport["events"][number];

/** JSON in one way only: with every object's keys in order. */
function inOneWay(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) => (typeof v === "object" && v !== null && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v));
}

/** The hash after an event, from the one before it: before the first, the organization's id. */
export const hashAfter = (before: string, { seq, at, actor, credential, type, subject, data }: AuditedEvent): Promise<string> =>
  sha256Hex(`${before}\n${inOneWay([seq, at, actor, credential, type, subject, data])}`);

/** What is published: anyone can read it, so nothing but the hash. More than 64 bytes, or its link would hold it, and nothing would say since when it is there. */
export const snapshotText = (hash: string): string => `A snapshot of an organization's events at ${SERVICE_NAME}, version 1.\nSHA-256: ${hash}\n`;
