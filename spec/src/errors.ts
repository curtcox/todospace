import errors from "../errors.json" with { type: "json" };
import { keysOf, s, type Infer } from "./schema.ts";

/** Every error code any surface can return (AGENTS.md: errors are typed). */
export type ErrorCode = keyof typeof errors;
export const ERRORS: Record<ErrorCode, { status: number; title: string }> = errors;
export const ERROR_CODES = keysOf(errors);

/** What a call refused with step_up_required waits for (its reason): an answer from whoever approves the credential's uses, or, in a browser, signing in again. */
export const STEP_UP_REASONS = ["approval_pending", "sign_in_again"] as const;
export type StepUpReason = (typeof STEP_UP_REASONS)[number];
/** How often to ask whether an approval has come, at most: the issuer charges for each look. */
export const APPROVAL_RETRY_S = 5;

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

/** Whether something is a code's or a reason's word: a program chose it, and no person's words are in it. */
export const isWord = (value: unknown): value is string => typeof value === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(value);
