import { ERRORS, type ErrorBody, type ErrorCode } from "@todospace/spec";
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

export function toApiError(e: unknown): ApiError {
  if (e instanceof ApiError) return e;
  console.error("unexpected error", e);
  return new ApiError("internal", "unexpected error; it has been logged");
}

export function errorResponse(e: unknown): Response {
  const err = toApiError(e);
  return apiJson(err.toJSON(), err.status);
}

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
