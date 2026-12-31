import { ERRORS, NO_CREDENTIAL, type ErrorBody, type ErrorCode } from "@todospace/spec";
import { apiJson } from "./respond.ts";

/** A typed error (spec/errors.json): every surface reports it as { error: { code, message, ... } }. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: ErrorCode;
  readonly detail: Record<string, unknown>;
  constructor(code: ErrorCode, message: string, detail: Record<string, unknown> = {}) {
    super(message);
    this.code = code;
    this.detail = detail;
    this.status = ERRORS[code].status;
  }
  toJSON(): ErrorBody {
    return { error: { ...this.detail, code: this.code, message: this.message } };
  }
}

/** Why something cannot be done until the instance's operator sets it up, or right: they are told at once (worker/src/faults.ts). */
export const NOT_SET_UP = {
  ledger: "ledger_not_set_up",
  sealing: "no_sealing_key",
  resealed: "sealed_with_another_key",
  provider: "bad_provider_config",
  localProvider: "local_provider_refused",
  insecure: "insecure_provider_url",
  privateHost: "private_provider_host",
  online: "online_not_set_up",
} as const;
/** Why something is unavailable to one caller, who alone can put it right. */
export const PAYER_WITHOUT_ACCOUNT = "payer_without_account";

/** Refuse two values when the first is more than the second. Times are given in ms. */
export function requireInOrder([low, least]: readonly [path: string, value: number], [high, most]: readonly [path: string, value: number]): void {
  if (least > most) throw new ApiError("validation_failed", `${low} must not be more than ${high}`, { reason: "out_of_order", problems: [{ path: low, message: `must not be more than ${high}` }] });
}

/** Any failure as a typed one: an unexpected one is logged, and told only as internal. */
export function toApiError(e: unknown): ApiError {
  if (e instanceof ApiError) return e;
  console.error("unexpected error", e);
  return new ApiError("internal", "unexpected error; it has been logged");
}

export function errorResponse(e: unknown): Response {
  const err = toApiError(e);
  const res = apiJson(err.toJSON(), err.status);
  if (typeof err.detail.retry_after_s === "number") res.headers.set("retry-after", String(err.detail.retry_after_s));
  return res;
}

/** A call that needs to know who is calling, made without saying. */
export const noCredential = (what: string): ApiError => new ApiError("unauthenticated", `${what} needs a credential`, { reason: NO_CREDENTIAL });

/** A body that should have been JSON. */
export const NOT_JSON = "the request body must be JSON";

/** A path that exists, asked with a method it does not answer: 405, with the Allow header HTTP requires. */
export function methodNotAllowed(method: string, path: string, allow: readonly string[]): Response {
  const res = errorResponse(new ApiError("method_not_allowed", `${path} does not answer ${method}; it answers ${allow.join(", ")}`, { allow }));
  res.headers.set("allow", allow.join(", "));
  return res;
}

/** A path this instance does not serve (or serves only in local mode): not_found, reason no_route. */
export function noRoute(message: string): ApiError {
  return new ApiError("not_found", message, { reason: "no_route" });
}

/** Nothing can be published for an organization with no HashBin key (publish_content). */
export const noStore = (why: string): ApiError => new ApiError("conflict", why, { reason: "no_content_store" });
