// One call to the MCP server: who makes it, what it asks, and how its answer is written. What each kind of
// method does is in tools.ts, tasks.ts, resources.ts and prompts.ts.
import { HOUR_MS, isRecord, rolesGive, type McpTool, type Operation, type OrganizationView, type Scope } from "@todospace/spec";
import { holds, reachIn, type Principal } from "../auth/principal.ts";
import type { Env } from "../env.ts";
import { toApiError, type ApiError } from "../errors.ts";
import { noteFault, requestIdOf } from "../faults.ts";
import type { ErasedHandler } from "../ops/types.ts";
import { runOperation } from "../run.ts";
import { RpcError, type Exchange } from "./protocol.ts";

/** An operation with what runs it, and the tool it is. */
export interface Served {
  op: Operation;
  handler: ErasedHandler;
  tool: McpTool;
}
/** Those the server has, by name. */
export type Catalog = ReadonlyMap<string, Served>;

/** One request's surroundings. */
export interface McpCall {
  env: Env;
  req: Request;
  principal: Principal;
  exchange: Exchange;
  /** Keeps the Worker running for this, after the answer has been sent. */
  waitUntil: (work: Promise<unknown>) => void;
  params: Record<string, unknown>;
}

/** A tool's call, as it was asked for. */
export interface ToolCall {
  tool: Served;
  raw: Record<string, unknown>;
  /** The arguments that are reserved, apart from the operation's own. */
  reserved: Record<string, unknown>;
  key: string | null;
}

export type Result = Record<string, unknown>;
/** What methods answer, by name. */
export type Methods = Readonly<Record<string, (c: McpCall) => Promise<Result | Response>>>;

/** How an operation is run for a call. */
interface Running {
  /** The reserved parameters, apart from the input. */
  reserved?: Record<string, unknown>;
  key?: string | null;
  /** To put right an earlier call: not counted against the organization's rate. */
  uncounted?: boolean;
}
/** Every call goes through the operation runner, like REST's. */
export async function run({ op, handler }: Served, c: McpCall, raw: Record<string, unknown>, { reserved = {}, key = null, uncounted = false }: Running = {}): Promise<unknown> {
  try {
    return await runOperation(op, handler, raw, { env: c.env, principal: c.principal, via: "mcp", req: c.req, reserved, idempotencyKey: key, uncounted });
  } catch (e) {
    const error = toApiError(e);
    noteFault(c.env, c.waitUntil, error, { doing: op.name, request: requestIdOf(c.req) });
    throw error;
  }
}

/** How long a client may keep an answer, for itself alone: what the server offers, what it offers this caller, and data. */
const fresh = (ms: number): { ttlMs: number; cacheScope: "public" | "private" } => ({ ttlMs: ms, cacheScope: "private" });
export const FRESH = { server: fresh(HOUR_MS), caller: fresh(60_000), data: fresh(0) } as const;

/** Whether a member's roles and their credential both give a scope in the organization. */
export const mayIn = (principal: Principal, o: OrganizationView, scope: Scope): boolean => rolesGive(o.roles, scope) && reachIn(principal, o.id, scope) !== null;

/**
 * Whether an operation is offered to this caller: their credential holds its scope and, once they
 * belong to an organization, a role they have in one gives it. Offering is a courtesy to the model:
 * the runner decides each call.
 */
export const offered = (principal: Principal, organizations: readonly OrganizationView[], scope: Scope | null): boolean =>
  scope === null || (holds(principal, scope) && (organizations.length === 0 || organizations.some((o) => mayIn(principal, o, scope))));

/** A call's reply as a tool's result. */
export const resultOf = (reply: unknown): Result => ({ content: [{ type: "text", text: JSON.stringify(reply) }], structuredContent: reply });
/** A refused call as a tool's result. The model reads why, and can put it right: the same typed error REST answers. */
export const failureOf = (e: ApiError): Result => ({ content: [{ type: "text", text: JSON.stringify(e.toJSON()) }], isError: true });

export const textArgument = (params: Record<string, unknown>, name: string): string => {
  const v = params[name];
  if (typeof v !== "string") throw new RpcError("invalid_params", `${name} must be a string`);
  return v;
};

/** What a tool or a prompt is given. */
export const argumentsIn = (params: Record<string, unknown>): Record<string, unknown> => {
  const given = params.arguments ?? {};
  if (!isRecord(given)) throw new RpcError("invalid_params", "arguments must be an object");
  return given;
};
