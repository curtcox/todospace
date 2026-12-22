// What a write's Idempotency-Key promises (PLAN §3, rule 3), wherever its reply is kept: D1 for the
// Worker's own operations (worker/src/idempotency.ts), the organization's object for the ones it
// serves (worker/src/org/replies.ts). The same key with the same request gets the first reply
// again; with a different request it is refused, as tally does.
import { DAY_MS } from "@todospace/spec";
import { ApiError } from "./errors.ts";

/** How long a reply is kept for replay. */
export const REPLAY_TTL_MS = DAY_MS;

/** A write sent with a key: the key, and the hash of what it asked. */
export interface KeyedRequest {
  key: string;
  hash: string;
}

/** What is kept of the first request with a key. */
export interface FirstRequest {
  operation: string;
  requestHash: string;
}

/** Refuse a key first used for a different request. */
export function requireSameRequest(first: FirstRequest, operation: string, hash: string): void {
  if (first.operation !== operation || first.requestHash !== hash) {
    throw new ApiError("conflict", "this Idempotency-Key was already used for a different request", { reason: "idempotency_key_reused", operation: first.operation });
  }
}
