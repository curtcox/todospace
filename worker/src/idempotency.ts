// Idempotency-Key handling for writes (PLAN §3, rule 3): reading keys, hashing requests, and keeping
// replies to the Worker's own operations in D1, per principal and key. Failed calls are not stored,
// so they can be retried.
//
// Two identical requests arriving at the same moment can both run here. An organization's
// operations do not use this store: its object keeps their replies in the transaction that did the
// write (worker/src/org/replies.ts), so those are exactly-once.
import { IDEMPOTENCY_HEADER, IDEMPOTENCY_KEY_SCHEMA, isRecord, parseJson, validate } from "@todospace/spec";
import { ApiError } from "./errors.ts";
import { sha256Hex } from "./hash.ts";
import { REPLAY_TTL_MS, requireSameRequest, type FirstRequest } from "./replay.ts";

interface StoredReply extends FirstRequest {
  response: unknown;
}

export interface IdempotencyStore {
  get(principal: string, key: string, now: number): Promise<StoredReply | null>;
  put(principal: string, key: string, reply: StoredReply, now: number): Promise<void>;
}

export function d1IdempotencyStore(db: D1Database): IdempotencyStore {
  return {
    async get(principal, key, now) {
      const row = await db
        .prepare("SELECT operation, request_hash, response_json FROM idempotency WHERE principal = ? AND key = ? AND created_at > ?")
        .bind(principal, key, now - REPLAY_TTL_MS)
        .first<{ operation: string; request_hash: string; response_json: string }>();
      return row ? { operation: row.operation, requestHash: row.request_hash, response: parseJson(row.response_json) } : null;
    },
    async put(principal, key, reply, now) {
      await db.batch([
        // Replies too old to replay go: invite_member's hold codes, which are kept nowhere else.
        db.prepare("DELETE FROM idempotency WHERE created_at <= ?").bind(now - REPLAY_TTL_MS),
        db
          .prepare("INSERT OR REPLACE INTO idempotency (principal, key, operation, request_hash, response_json, created_at) VALUES (?, ?, ?, ?, ?, ?)")
          .bind(principal, key, reply.operation, reply.requestHash, JSON.stringify(reply.response), now),
      ]);
    },
  };
}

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

/** Replays a stored reply, refuses a reused key, or returns null when the call should run. */
export async function replay(store: IdempotencyStore, principal: string, key: string, operation: string, hash: string, now: number): Promise<{ response: unknown } | null> {
  const prior = await store.get(principal, key, now);
  if (!prior) return null;
  requireSameRequest(prior, operation, hash);
  return { response: prior.response };
}
