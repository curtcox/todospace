// Idempotency-Key handling for writes (PLAN §3, rule 3). Replies are kept per principal and key
// for a day. The same key with the same request replays the stored reply; with a different request
// it is refused, as tally does. Failed calls are not stored, so they can be retried.
//
// Two identical requests arriving at the same moment can both run here. Writes inside an
// organization will be made exactly-once by its Durable Object's transaction (phase 1).
import { IDEMPOTENCY_HEADER, IDEMPOTENCY_KEY_SCHEMA, isRecord, validate } from "@todospace/spec";
import { ApiError } from "./errors.ts";

export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

export interface StoredReply {
  operation: string;
  requestHash: string;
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
        .bind(principal, key, now - IDEMPOTENCY_TTL_MS)
        .first<{ operation: string; request_hash: string; response_json: string }>();
      return row ? { operation: row.operation, requestHash: row.request_hash, response: JSON.parse(row.response_json) as unknown } : null;
    },
    async put(principal, key, reply, now) {
      await db
        .prepare("INSERT OR REPLACE INTO idempotency (principal, key, operation, request_hash, response_json, created_at) VALUES (?, ?, ?, ?, ?, ?)")
        .bind(principal, key, reply.operation, reply.requestHash, JSON.stringify(reply.response), now)
        .run();
    },
  };
}

/** JSON with object keys sorted, so equal inputs hash equally whatever their key order. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (isRecord(v)) {
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k])}`).join(",")}}`;
  }
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- TypeScript says string, but JSON.stringify(undefined) is undefined
  return JSON.stringify(v) ?? "null";
}

export async function requestHash(operation: string, input: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(`${operation}\n${canonicalJson(input)}`);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function checkKey(key: string): void {
  if (validate(IDEMPOTENCY_KEY_SCHEMA, key).problems.length) {
    throw new ApiError("bad_request", `${IDEMPOTENCY_HEADER} must be 1 to 200 visible ASCII characters`, { reason: "bad_idempotency_key" });
  }
}

/** Replays a stored reply, refuses a reused key, or returns null when the call should run. */
export async function replay(store: IdempotencyStore, principal: string, key: string, operation: string, hash: string, now: number): Promise<{ response: unknown } | null> {
  const prior = await store.get(principal, key, now);
  if (!prior) return null;
  if (prior.operation !== operation || prior.requestHash !== hash) {
    throw new ApiError("conflict", "this Idempotency-Key was already used for a different request", { reason: "idempotency_key_reused", operation: prior.operation });
  }
  return { response: prior.response };
}
