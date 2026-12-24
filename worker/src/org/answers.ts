// What an organization's handler can answer besides a value: one that may wait for a better one,
// and a refusal whose writes are kept.
import type { JsonValue } from "@todospace/spec";
import type { ApiError } from "../errors.ts";

/**
 * An answer that may wait for a better one (a long poll): the Worker holds the call up to
 * wait_s, and has it run again after a change that may have made work ready, or after recheck_s, whichever comes first.
 */
export class Waiting<T extends JsonValue = JsonValue> {
  readonly value: T;
  readonly wait_s: number;
  readonly recheck_s: number;
  constructor(value: T, wait_s: number, recheck_s: number) {
    this.value = value;
    this.wait_s = wait_s;
    this.recheck_s = recheck_s;
  }
}

/** A refusal that still commits what the handler wrote (a late report is kept for review). */
export class Kept {
  readonly error: ApiError;
  constructor(error: ApiError) {
    this.error = error;
  }
}

export type Answer = JsonValue | Waiting | Kept;
