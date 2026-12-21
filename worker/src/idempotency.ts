// Idempotency-Key handling for the Worker's own writes (PLAN §3, rule 3): reading keys, hashing
// requests, and keeping replies in D1, per principal and key. A reply is kept in the transaction
// that does the write, so a retry finds it exactly when the write was made: two identical requests
// at once, or a crash after the commit, never do the work twice. Failed calls are not kept, so they
// can be retried. An organization's object does the same for the operations it serves
// (worker/src/org/replies.ts).
import { IDEMPOTENCY_HEADER, IDEMPOTENCY_KEY_SCHEMA, isRecord, parseJson, validate, type JsonValue } from "@todospace/spec";
import { ApiError } from "./errors.ts";
import { sha256Hex } from "./hash.ts";
import { REPLAY_TTL_MS, requireSameRequest, type KeyedRequest } from "./replay.ts";

/**
 * Runs a write's statements in one transaction, with its reply. Answers whether the write was made:
 * whether the last statement changed anything. When it did not, no reply is kept.
 */
export type Write = (statements: readonly D1PreparedStatement[], reply: JsonValue) => Promise<boolean>;

const changed = (r: D1Result | undefined): boolean => (r?.meta.changes ?? 0) > 0;

/** A write without an Idempotency-Key: its reply is not kept. */
export const plainWrite =
  (db: D1Database): Write =>
  async (statements) =>
    changed((await db.batch([...statements])).at(-1));

/** A write by a principal with an Idempotency-Key. It fails, undone, when another request with the key got there first. */
export const keyedWrite =
  (db: D1Database, principal: string, operation: string, keyed: KeyedRequest, now: number): Write =>
  async (statements, reply) => {
    const results = await db.batch([
      // Replies too old to replay go: invite_member's hold codes, which are kept nowhere else.
      db.prepare("DELETE FROM idempotency WHERE created_at <= ?").bind(now - REPLAY_TTL_MS),
      ...statements,
      // changes() is what the statement before this one changed.
      db
        .prepare("INSERT INTO idempotency (principal, key, operation, request_hash, response_json, created_at) SELECT ?, ?, ?, ?, ?, ? WHERE changes() > 0")
        .bind(principal, keyed.key, operation, keyed.hash, JSON.stringify(reply), now),
    ]);
    return changed(results.at(-1));
  };

/** JSON with object keys sorted, so equal inputs hash equally whatever their key order. */
function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (isRecord(v)) {
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k])}`).join(",")}}`;
  }
  // JSON.stringify(undefined) is undefined, not text.
  return v === undefined ? "null" : JSON.stringify(v);
}

export const requestHash = (operation: string, input: unknown): Promise<string> => sha256Hex(`${operation}\n${canonicalJson(input)}`);

export function checkKey(key: string): void {
  if (validate(IDEMPOTENCY_KEY_SCHEMA, key).problems.length) {
    throw new ApiError("bad_request", `${IDEMPOTENCY_HEADER} must be 1 to 200 visible ASCII characters`, { reason: "bad_idempotency_key" });
  }
}

/** The reply kept for this request, or null when the call should run. Refuses a key used for a different request. */
export async function replay(db: D1Database, principal: string, operation: string, keyed: KeyedRequest, now: number): Promise<{ response: unknown } | null> {
  const row = await db
    .prepare("SELECT operation, request_hash, response_json FROM idempotency WHERE principal = ? AND key = ? AND created_at > ?")
    .bind(principal, keyed.key, now - REPLAY_TTL_MS)
    .first<{ operation: string; request_hash: string; response_json: string }>();
  if (row === null) return null;
  requireSameRequest({ operation: row.operation, requestHash: row.request_hash }, operation, keyed.hash);
  return { response: parseJson(row.response_json) };
}
