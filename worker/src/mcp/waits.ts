// Waits longer than a call can be held (PLAN §8.3), by the protocol's tasks extension: the call
// answers with a task, and the client polls it. Its id says what was asked and for how long, so
// nothing is kept here: each poll asks again, as the caller. All the polls share one idempotency
// key, so once one has been given work a later one gets the same answer, should the first be lost.
// Work is only ever given to a poll, so a client that has gone, or has cancelled, holds none.
// (These are MCP's tasks. An organization's are nothing to do with them.)
import { ASK_LIMITS, HOUR_MS, IDEMPOTENCY_KEY_SCHEMA, LONG_WAIT, MCP_META, MCP_RESULT, MCP_TASKS, fromBase64, isRecord, metaOf, parseJson, s, toBase64, validate, type AskOutcome, type Infer, type TryAgainReason } from "@todospace/spec";
import { RpcError, type Exchange } from "./protocol.ts";

/** How often the client is asked to poll. */
const POLL_MS = 5000;
/** How long after its wait ends a task can still be read. */
const READABLE_MS = HOUR_MS;
/** The longest id given. It travels in a header, which servers and proxies limit; a longer ask is held like a short one. */
const MAX_ID = 4000;

/** What a client is told while it waits, for people to read. */
export const WAITING = "Waiting for work to become ready";

const WAIT = s.obj({
  caller: s.str(),
  tool: s.str(),
  arguments: s.record(s.json()),
  key: IDEMPOTENCY_KEY_SCHEMA,
  since: s.int({ minimum: 0 }),
  wait_s: LONG_WAIT,
});
/** A call that waits: who made it and when, what it asked, and how long for. */
export interface Wait extends Omit<Infer<typeof WAIT>, "arguments"> {
  arguments: Record<string, unknown>;
}

/** The id of a wait's task, or null when it would be too long. */
export function taskIdOf(wait: Wait): string | null {
  const id = toBase64(JSON.stringify(wait)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
  return id.length > MAX_ID ? null : id;
}

/**
 * The wait a task's id stands for, for the one who made it. An id someone made up only asks what
 * they could ask anyway, since each poll is checked like any call; so it is not signed.
 */
export function waitOf(taskId: string, caller: string, now: number): Wait {
  const { value, problems } = validate(WAIT, contentsOf(taskId));
  if (problems.length > 0 || value.caller !== caller || now >= value.since + ttlOf(value)) throw noTask();
  return value;
}

function contentsOf(taskId: string): unknown {
  try {
    return parseJson(fromBase64(taskId.replaceAll("-", "+").replaceAll("_", "/")) ?? "null");
  } catch {
    return null;
  }
}

export const noTask = (): RpcError => new RpcError("invalid_params", "Task not found");

const ttlOf = (wait: Wait): number => wait.wait_s * 1000 + READABLE_MS;

/** Whether an answer is worth waiting past: there is no work yet, and the caller's time is not up. */
export const mayImprove = (reply: unknown): boolean =>
  isRecord(reply) && reply.outcome === ("try_again_later" satisfies AskOutcome) && reply.reason !== ("outside_availability" satisfies TryAgainReason);

/** Whether a wait still has time left. */
export const isWaiting = (wait: Wait, now: number): boolean => now < wait.since + wait.wait_s * 1000;

/** A wait as the extension describes a task: working, or completed with the call's result. */
export function taskOf(taskId: string, wait: Wait, now: number, result: Record<string, unknown> | null): Record<string, unknown> {
  return {
    taskId,
    createdAt: new Date(wait.since).toISOString(),
    lastUpdatedAt: new Date(now).toISOString(),
    ttlMs: ttlOf(wait),
    pollIntervalMs: POLL_MS,
    ...(result === null ? { status: "working", statusMessage: WAITING } : { status: "completed", result: { resultType: MCP_RESULT.complete, ...result } }),
  };
}

/** Whether a request says its client knows the extension, which only the stateless protocol has. */
export function knowsTasks({ generation }: Exchange, params: Record<string, unknown>): boolean {
  if (generation !== "stateless") return false;
  const capabilities = metaOf(params)[MCP_META.clientCapabilities];
  return isRecord(capabilities) && isRecord(capabilities.extensions) && isRecord(capabilities.extensions[MCP_TASKS]);
}

/** Refuse a client that uses the extension without saying it knows it. */
export function requireTasks(x: Exchange, params: Record<string, unknown>): void {
  if (!knowsTasks(x, params)) throw new RpcError("missing_capability", `this needs a client that declares ${MCP_TASKS}`, { status: 400, data: { requiredCapabilities: { extensions: { [MCP_TASKS]: {} } } } });
}

/** Whether a wait is longer than a call is held. */
export const isLong = (wait_s: number): boolean => wait_s > ASK_LIMITS.max_wait_s;
