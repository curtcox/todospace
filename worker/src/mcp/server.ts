// The MCP server (PLAN §8.3), generated from the operation list: each operation is a tool, a few
// reads are resources too, and every call goes through the operation runner like REST's. It keeps
// nothing between requests, for either generation of the protocol.
import {
  ASK_LIMITS, DISCOVERY_PATHS, HOUR_MS, MCP_HTTP_METHOD, MCP_INSTRUCTIONS, MCP_METHODS, IDEMPOTENCY_ARGUMENT, MCP_PROMPTS, MCP_RESOURCES, MCP_RESULT, MCP_TASKS, MCP_VERSIONS, ORGANIZATION_RESOURCES, JSON_MEDIA_TYPE, LONG_WAIT, WAIT_FIELD,
  acceptsIdempotencyKey, isHandshakeVersion, isRecord, isReservedParam, metaOf, resourceAt, resourceUri, rolesGive, rpcMessage, toolOf, undoOf, validate, waitAsked, withLongWait,
  type McpPrompt, type McpTool, type Operation, type OrganizationView, type RpcMessage, type Scope,
} from "@todospace/spec";
import { authenticate } from "../auth/index.ts";
import { holds, reachIn, type Principal } from "../auth/principal.ts";
import { BODY_LIMIT, readText } from "../body.ts";
import { organizationsOf } from "../directory.ts";
import type { Env } from "../env.ts";
import { ApiError, NOT_JSON, methodNotAllowed, noCredential, toApiError } from "../errors.ts";
import { changesIn } from "../ops/org.ts";
import type { ErasedHandler } from "../ops/types.ts";
import { apiJson } from "../respond.ts";
import { randomDigits } from "../ids.ts";
import { runOperation } from "../run.ts";
import { listen } from "./listen.ts";
import { RpcError, SERVER_INFO, allowsOrigin, generationOf, refuse, resultMessage, type Exchange } from "./protocol.ts";
import { pause, streamed, takesStream, type Stream } from "./stream.ts";
import { WAITING, isLong, isWaiting, knowsTasks, mayImprove, noTask, requireTasks, taskIdOf, taskOf, waitOf, type Wait } from "./waits.ts";

/** An operation with what runs it. */
export interface Served {
  op: Operation;
  handler: ErasedHandler;
  tool: McpTool;
}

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

type Result = Record<string, unknown>;

/** How often a held call tells the client it is still waiting. */
const PROGRESS_MS = 5000;

/** Tell a client that asked for progress how long its call has been held, until the signal. */
async function tellProgress(c: McpCall, { send }: Stream, total: number, until: AbortSignal): Promise<void> {
  const progressToken = metaOf(c.params).progressToken;
  if (typeof progressToken !== "string" && typeof progressToken !== "number") return;
  const start = Date.now();
  for (;;) {
    await pause(PROGRESS_MS, until);
    if (until.aborted) return;
    await send({ jsonrpc: "2.0", method: "notifications/progress", params: { progressToken, progress: Math.round((Date.now() - start) / 1000), total, message: WAITING } });
  }
}

/** How long a client may keep an answer, for itself alone: what the server offers, what it offers this caller, and data. */
const fresh = (ms: number) => ({ ttlMs: ms, cacheScope: "private" }) as const;
const FRESH = { server: fresh(HOUR_MS), caller: fresh(60_000), data: fresh(0) } as const;

/** Whether a member's roles and their credential both give a scope in the organization. */
const mayIn = (principal: Principal, o: OrganizationView, scope: Scope): boolean => rolesGive(o.roles, scope) && reachIn(principal, o.id, scope) !== null;

/**
 * Whether an operation is offered to this caller: their credential holds its scope and, once they
 * belong to an organization, a role they have in one gives it. Offering is a courtesy to the model:
 * the runner decides each call.
 */
const offered = (principal: Principal, organizations: readonly OrganizationView[], scope: Scope | null): boolean =>
  scope === null || (holds(principal, scope) && (organizations.length === 0 || organizations.some((o) => mayIn(principal, o, scope))));

/** A call's reply as a tool's result. */
const resultOf = (reply: unknown): Result => ({ content: [{ type: "text", text: JSON.stringify(reply) }], structuredContent: reply });
/** A refused call as a tool's result. The model reads why, and can put it right: the same typed error REST answers. */
const failureOf = (e: ApiError): Result => ({ content: [{ type: "text", text: JSON.stringify(e.toJSON()) }], isError: true });

const textArgument = (params: Record<string, unknown>, name: string): string => {
  const v = params[name];
  if (typeof v !== "string") throw new RpcError("invalid_params", `${name} must be a string`);
  return v;
};

const recordArgument = (params: Record<string, unknown>, name: string): Record<string, unknown> => {
  const v = params[name] ?? {};
  if (!isRecord(v)) throw new RpcError("invalid_params", `${name} must be an object`);
  return v;
};

export function createMcp(operations: readonly Operation[], handlers: Readonly<Partial<Record<string, ErasedHandler>>>) {
  const served = new Map<string, Served>();
  for (const op of operations) {
    const handler = handlers[op.name];
    if (handler && op.restOnly !== true) served.set(op.name, { op, handler, tool: toolOf(op) });
  }

  const run = ({ op, handler }: Served, c: McpCall, raw: Record<string, unknown>, reserved: Record<string, unknown> = {}, idempotencyKey: string | null = null, uncounted = false) =>
    runOperation(op, handler, raw, { env: c.env, principal: c.principal, via: "mcp", req: c.req, reserved, idempotencyKey, uncounted });

  /** The tool a call names, and its arguments with the reserved ones apart. */
  function readCall(c: McpCall) {
    const name = textArgument(c.params, "name");
    const tool = served.get(name);
    if (!tool) throw new RpcError("invalid_params", `Unknown tool: ${name}`);
    const raw = { ...recordArgument(c.params, "arguments") };
    const reserved: Record<string, unknown> = {};
    for (const k of Object.keys(raw)) {
      if (!isReservedParam(k)) continue;
      reserved[k] = raw[k];
      delete raw[k];
    }
    // Anything but text stays in the input, where it is refused as a field no operation has.
    const given = raw[IDEMPOTENCY_ARGUMENT];
    const key = typeof given === "string" && acceptsIdempotencyKey(tool.op) ? given : null;
    if (key !== null) delete raw[IDEMPOTENCY_ARGUMENT];
    return { tool, raw, reserved, key };
  }

  /** A tool's answer: at once, or on a stream for a call that may be held, if the client takes one. */
  async function callTool(c: McpCall): Promise<Result | Response> {
    const call = readCall(c);
    const asked = waitAsked(call.tool.op, call.raw);
    if (isLong(asked) && knowsTasks(c.exchange, c.params) && validate(LONG_WAIT, asked).problems.length === 0) {
      const task = await startWait(c, call, asked);
      if (task) return task;
      call.raw[WAIT_FIELD] = ASK_LIMITS.max_wait_s;
    }
    const wait_s = waitAsked(call.tool.op, call.raw);
    if (wait_s === 0 || !takesStream(c.req)) return answerCall(c, call);
    return streamed(c.waitUntil, async (stream) => {
      const over = new AbortController();
      void tellProgress(c, stream, wait_s, AbortSignal.any([over.signal, stream.gone]));
      const result = await answerCall(c, call);
      over.abort();
      if (await stream.present()) await stream.send(resultMessage(c.exchange, result));
      else await undo(c, call, result);
    });
  }

  /**
   * The client hung up before the answer reached it: undo what the call did (a new lease is given
   * back), rather than leave it to no one. A call with a key is left alone: its retry gets the
   * same answer.
   */
  async function undo(c: McpCall, { tool, raw, key }: ReturnType<typeof readCall>, result: Result): Promise<void> {
    if (key !== null) return;
    for (const { operation, input } of undoOf(tool.op, raw, result.structuredContent)) {
      const by = served.get(operation);
      if (by) await run(by, c, input, {}, null, true);
    }
  }

  async function answerCall(c: McpCall, { tool, raw, reserved, key }: ReturnType<typeof readCall>): Promise<Result> {
    try {
      return resultOf(await run(tool, c, raw, reserved, key));
    } catch (e) {
      return failureOf(toApiError(e));
    }
  }

  /** One look at what a wait asks for: what it answers now, and whether it is worth looking again. */
  async function look(c: McpCall, tool: Served, wait: Wait, reserved: Record<string, unknown> = {}): Promise<{ result: Result; again: boolean }> {
    try {
      const reply = await run(tool, c, { ...wait.arguments, [WAIT_FIELD]: 0 }, reserved, wait.key);
      return { result: resultOf(reply), again: mayImprove(reply) };
    } catch (e) {
      const error = toApiError(e);
      return { result: failureOf(error), again: error.status >= 500 || error.code === "rate_limited" };
    }
  }

  /** Answer a long wait: with the call's result if there is one already, else with a task. Null when its id would be too long. */
  async function startWait(c: McpCall, { tool, raw, reserved, key }: ReturnType<typeof readCall>, wait_s: number): Promise<Result | null> {
    const { [WAIT_FIELD]: _wait, ...args } = raw;
    const wait: Wait = { caller: c.principal.id, tool: tool.op.name, arguments: args, key: key ?? `mcp-task-${randomDigits(26)}`, since: Date.now(), wait_s };
    const taskId = taskIdOf(wait);
    if (taskId === null) return null;
    const { result, again } = await look(c, tool, wait, reserved);
    // A first look that failed says so at once: the call can simply be made again.
    return again && result.isError !== true ? { resultType: MCP_RESULT.task, ...taskOf(taskId, wait, Date.now(), null) } : result;
  }

  /** The wait a request about a task names, and its tool. */
  function readWait(c: McpCall): { taskId: string; wait: Wait; tool: Served } {
    requireTasks(c.exchange, c.params);
    const taskId = textArgument(c.params, "taskId");
    const wait = waitOf(taskId, c.principal.id, Date.now());
    const tool = served.get(wait.tool);
    if (tool?.op.input.properties?.[WAIT_FIELD] === undefined) throw noTask();
    return { taskId, wait, tool };
  }

  async function getTask(c: McpCall): Promise<Result> {
    const { taskId, wait, tool } = readWait(c);
    const { result, again } = await look(c, tool, wait);
    const now = Date.now();
    return taskOf(taskId, wait, now, again && isWaiting(wait, now) ? null : result);
  }

  /** Nothing asks a task's client for input, and a wait that is no longer polled takes no work, so there is nothing to do. */
  async function acknowledgeTask(c: McpCall): Promise<Result> {
    readWait(c);
    return {};
  }

  /** Reads the resource at a URI, as the text it is sent as; null for no resource of ours. */
  function readerOf(c: McpCall, uri: string): (() => Promise<string>) | null {
    const at = resourceAt(uri);
    const read = at && served.get(at.resource.operation);
    return at && read ? async () => JSON.stringify(await run(read, c, at.input)) : null;
  }

  async function readResource(c: McpCall): Promise<Result> {
    const uri = textArgument(c.params, "uri");
    const read = readerOf(c, uri);
    if (!read) throw new RpcError("invalid_params", "Resource not found", { data: { uri } });
    try {
      return { contents: [{ uri, mimeType: JSON_MEDIA_TYPE, text: await read() }], ...FRESH.data };
    } catch (e) {
      const err = toApiError(e);
      throw new RpcError(err.status >= 500 ? "internal_error" : "invalid_params", err.message, { data: { uri, ...err.toJSON() } });
    }
  }

  /** Answer subscriptions/listen with its stream. */
  async function openListen(c: McpCall): Promise<Response> {
    // Tasks are polled: none is told of on a stream, but a client must say it knows them to ask.
    if (isRecord(c.params.notifications) && c.params.notifications.taskIds !== undefined) requireTasks(c.exchange, c.params);
    const work = listen(c.exchange, c.params, {
      read: async (uri) => {
        const read = readerOf(c, uri);
        if (!read) return null;
        try {
          // The stream may outlast the credential it was opened with.
          await c.principal.recheck();
          return await read();
        } catch (e) {
          if (e instanceof ApiError && e.status < 500) return null;
          throw e;
        }
      },
      changes: (organization, since, wait_ms) => changesIn(c.env, organization, c.principal.id, since, wait_ms),
    });
    return streamed(c.waitUntil, work);
  }

  const promptsFor = async (c: McpCall): Promise<readonly McpPrompt[]> => {
    const organizations = await organizationsOf(c.env.DB, c.principal);
    return MCP_PROMPTS.filter((p) => p.scopes.every((scope) => offered(c.principal, organizations, scope)));
  };

  async function getPrompt(c: McpCall): Promise<Result> {
    const name = textArgument(c.params, "name");
    const prompt = MCP_PROMPTS.find((p) => p.name === name);
    if (!prompt) throw new RpcError("invalid_params", `Unknown prompt: ${name}`);
    const given = recordArgument(c.params, "arguments");
    const args: Record<string, string> = {};
    for (const a of prompt.arguments) {
      if (given[a.name] !== undefined) args[a.name] = textArgument(given, a.name);
      else if (a.required) throw new RpcError("invalid_params", `${name} needs ${a.name}`);
    }
    return { description: prompt.description, messages: [{ role: "user", content: { type: "text", text: prompt.text(args) } }] };
  }

  /** What both generations answer. */
  const methods: Readonly<Record<string, (c: McpCall) => Promise<Result | Response>>> = {
    "tools/list": async (c) => {
      const organizations = await organizationsOf(c.env.DB, c.principal);
      const long = knowsTasks(c.exchange, c.params);
      return { tools: [...served.values()].filter(({ op }) => offered(c.principal, organizations, op.scope)).map(({ tool }) => (long ? withLongWait(tool) : tool)), ...FRESH.caller };
    },
    [MCP_METHODS.callTool]: callTool,
    "resources/list": async (c) => {
      const readable = (await organizationsOf(c.env.DB, c.principal)).filter((o) => mayIn(c.principal, o, "tasks:read"));
      const resources = readable.flatMap((o) =>
        ORGANIZATION_RESOURCES.map((r) => ({ uri: resourceUri(r, o.id), name: `${r.name}: ${o.name}`, title: `${r.title}: ${o.name}`, description: r.description, mimeType: JSON_MEDIA_TYPE })),
      );
      return { resources, ...FRESH.caller };
    },
    "resources/templates/list": async () => ({
      resourceTemplates: Object.values(MCP_RESOURCES).map(({ uriTemplate, name, title, description }) => ({ uriTemplate, name, title, description, mimeType: JSON_MEDIA_TYPE })),
      ...FRESH.server,
    }),
    [MCP_METHODS.readResource]: readResource,
    "prompts/list": async (c) => ({ prompts: (await promptsFor(c)).map(({ name, title, description, arguments: args }) => ({ name, title, description, arguments: args })), ...FRESH.caller }),
    [MCP_METHODS.getPrompt]: getPrompt,
  };

  const own: Record<Exchange["generation"], typeof methods> = {
    stateless: {
      "server/discover": async () => ({
        supportedVersions: [...MCP_VERSIONS.stateless, ...MCP_VERSIONS.handshake],
        capabilities: { tools: {}, resources: { subscribe: true }, prompts: {}, extensions: { [MCP_TASKS]: {} } },
        instructions: MCP_INSTRUCTIONS,
        ...FRESH.server,
      }),
      [MCP_METHODS.listen]: openListen,
      [MCP_METHODS.getTask]: getTask,
      [MCP_METHODS.updateTask]: acknowledgeTask,
      [MCP_METHODS.cancelTask]: acknowledgeTask,
    },
    handshake: {
      [MCP_METHODS.initialize]: async (c) => {
        const asked = c.params.protocolVersion;
        const protocolVersion = typeof asked === "string" && isHandshakeVersion(asked) ? asked : MCP_VERSIONS.handshake[0];
        return { protocolVersion, capabilities: { tools: {}, resources: {}, prompts: {} }, serverInfo: SERVER_INFO, instructions: MCP_INSTRUCTIONS };
      },
      ping: async () => ({}),
    },
  };

  /** Answer one HTTP request to the endpoint. */
  return async function serve(env: Env, req: Request, waitUntil: McpCall["waitUntil"]): Promise<Response> {
    if (!allowsOrigin(env, req.headers.get("origin"))) return refuse(null, new RpcError("invalid_request", "pages at this origin may not call this server", { status: 403 }));
    // The stateless generation has no other method, and offering no stream on GET is the older one's right.
    if (req.method !== MCP_HTTP_METHOD) return methodNotAllowed(req.method, DISCOVERY_PATHS.mcp, [MCP_HTTP_METHOD]);
    // Refused as REST refuses it, with the status clients sign in on.
    const principal = await authenticate(env, req);
    if (!principal) throw noCredential("the MCP server");
    const text = await readText(req, BODY_LIMIT.call);

    let message: RpcMessage | null = null;
    try {
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        throw new RpcError("parse_error", NOT_JSON, { status: 400 });
      }
      message = rpcMessage(body);
      if (!message) throw new RpcError("invalid_request", "send one JSON-RPC 2.0 request or notification", { status: 400 });
      const { id, method, params } = message;
      // Notifications ask for nothing: none that a client sends changes anything here.
      if (id === null) return new Response(null, { status: 202 });
      const generation = generationOf(req.headers, message);
      const table = Object.hasOwn(methods, method) ? methods : own[generation];
      const answer = Object.hasOwn(table, method) ? table[method] : undefined;
      if (!answer) throw new RpcError("method_not_found", `Method not found: ${method}`, { status: generation === "stateless" ? 404 : 200 });
      const exchange = { id, generation };
      const result = await answer({ env, req, principal, exchange, waitUntil, params });
      return result instanceof Response ? result : apiJson(resultMessage(exchange, result));
    } catch (e) {
      if (e instanceof RpcError) return refuse(message?.id ?? null, e);
      return refuse(message?.id ?? null, new RpcError("internal_error", toApiError(e).message, { status: 500 }));
    }
  };
}
