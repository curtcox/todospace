// What the instance's operator is told of without anyone asking (docs/problem-reports.md): its own faults, and only theirs to
// put right. Only fixed words are kept of one, never what a call said: its text could be a task's.
import { REQUEST_ID_HEADER, isWord } from "@todospace/spec";
import { problemReportsOf, type Env } from "./env.ts";
import { ApiError, NOT_SET_UP, PAYER_WITHOUT_ACCOUNT } from "./errors.ts";
import type { Fault, Urgency } from "./objects.ts";

const OPERATORS: ReadonlySet<string> = new Set(Object.values(NOT_SET_UP));

/** Whether a refusal is the operator's to put right, and how soon to say so; null for the caller's own. */
export function urgencyOf(e: ApiError): Urgency | null {
  const reason = typeof e.detail.reason === "string" ? e.detail.reason : "";
  if (e.code === "internal" || OPERATORS.has(reason)) return "at_once";
  return e.code === "unavailable" && reason !== PAYER_WITHOUT_ACCOUNT ? "if_it_lasts" : null;
}

const fixed = (text: unknown): string => (isWord(text) ? text : "");

/** Have the operator told of a failure, if it is theirs and they take reports. It never fails or delays the call: that goes on without it. */
export function noteFault(env: Env, waitUntil: (work: Promise<unknown>) => void, e: ApiError, { doing, request = null }: { doing: string; request?: string | null }): void {
  const urgency = urgencyOf(e);
  if (urgency === null || problemReportsOf(env) === null) return;
  const fault: Fault = { code: e.code, reason: fixed(e.detail.reason), doing, urgency, request };
  try {
    waitUntil(
      env.FAULTS.get(env.FAULTS.idFromName("faults"))
        .note(fault)
        .catch((why: unknown) => {
          console.error("could not note a fault", why);
        }),
    );
  } catch (why) {
    console.error("could not note a fault", why);
  }
}

/** Cloudflare's id for a request. */
export const requestIdOf = (req: Request): string | null => req.headers.get(REQUEST_ID_HEADER);

/** Log that something no call waits for went wrong, and have the operator told of it. */
export function couldNot(env: Env, ctx: { waitUntil: (work: Promise<unknown>) => void }, what: string, e: unknown): void {
  const doing = `could not ${what}`;
  console.error(doing, e);
  noteFault(env, (work) => { ctx.waitUntil(work); }, e instanceof ApiError ? e : new ApiError("internal", doing), { doing });
}
