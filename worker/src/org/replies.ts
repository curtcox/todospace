// Replies to writes that carried an Idempotency-Key (PLAN §3, rule 3), kept in the transaction that
// did the write: a retry finds the first reply exactly when the first call's changes were made, so
// two identical requests at once, or a crash after the commit, never do the work twice.
import type { OrgOperationName } from "@todospace/spec";
import { REPLAY_TTL_MS, requireSameRequest, type KeyedRequest } from "../replay.ts";
import type { OrgCall, OrgDb } from "./db.ts";

/** The first reply to this request, as JSON, or null when the call should run. Refuses a reused key. */
export function firstReply(db: OrgDb, call: OrgCall, name: OrgOperationName, keyed: KeyedRequest): string | null {
  const first = db.one<{ operation: string; request_hash: string; reply_json: string }>(
    "SELECT operation, request_hash, reply_json FROM replies WHERE principal = ? AND key = ? AND created_at > ?",
    call.actor,
    keyed.key,
    call.now - REPLAY_TTL_MS,
  );
  if (first === undefined) return null;
  requireSameRequest({ operation: first.operation, requestHash: first.request_hash }, name, keyed.hash);
  return first.reply_json;
}

/** Keep a reply for retries, and drop the ones too old to replay. */
export function keepReply(db: OrgDb, call: OrgCall, name: OrgOperationName, keyed: KeyedRequest, json: string): void {
  db.run("DELETE FROM replies WHERE created_at <= ?", call.now - REPLAY_TTL_MS);
  db.run("INSERT INTO replies (principal, key, operation, request_hash, reply_json, created_at) VALUES (?, ?, ?, ?, ?, ?)", call.actor, keyed.key, name, keyed.hash, json, call.now);
}
