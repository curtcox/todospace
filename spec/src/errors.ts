import errors from "../errors.json" with { type: "json" };
import { s, type Infer } from "./schema.ts";

/** Every error code any surface can return (AGENTS.md: errors are typed). */
export type ErrorCode = keyof typeof errors;
export const ERRORS: Record<ErrorCode, { status: number; title: string }> = errors;
export const ERROR_CODES = Object.keys(errors) as ErrorCode[];

/**
 * The body of every error (REST, MCP tool errors and CLI output), published as is in OpenAPI.
 * Detail goes in `reason` and other named fields, never in `code`.
 */
export const ERROR_BODY_SCHEMA = s.obj({
  error: s.obj(
    {
      code: s.enum(ERROR_CODES),
      message: s.str(),
      "reason?": s.str({ description: "Why, in a word a program can test: detail beyond the code" }),
    },
    { additionalProperties: true },
  ),
});

export type ErrorBody = { error: Infer<typeof ERROR_BODY_SCHEMA>["error"] & { [k: string]: unknown } };
