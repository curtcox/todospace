import errors from "../errors.json" with { type: "json" };

/** Every error code any surface can return (AGENTS.md: errors are typed). */
export type ErrorCode = keyof typeof errors;
export const ERRORS: Record<ErrorCode, { status: number; title: string }> = errors;
export const ERROR_CODES = Object.keys(errors) as ErrorCode[];

/**
 * The body of every error (REST, MCP tool errors and CLI output). Detail goes in `reason` and
 * other named fields, never in `code`.
 */
export interface ErrorBody {
  error: { code: ErrorCode; message: string; reason?: string; [k: string]: unknown };
}
