// The MCP server (PLAN §8.3), generated from the operation list: each operation is a tool, a few
// reads are resources too, and every call goes through the operation runner like REST's. It keeps
// nothing between requests, for either generation of the protocol.
import {
  DISCOVERY_PATHS, MCP_HTTP_METHOD, MCP_INSTRUCTIONS, MCP_METHODS, IDEMPOTENCY_ARGUMENT, MCP_PROMPTS, MCP_RESOURCES, MCP_VERSIONS, JSON_MEDIA_TYPE,
  acceptsIdempotencyKey, isHandshakeVersion, isRecord, isReservedParam, metaOf, resourceAt, rolesGive, rpcMessage, summaryUri, toolOf, undoOf, waitAsked,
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
import { runOperation } from "../run.ts";
import { HOUR_MS } from "../time.ts";
import { listen } from "./listen.ts";
import { RpcError, SERVER_INFO, allowsOrigin, generationOf, refuse, resultMessage, type Exchange } from "./protocol.ts";
import { pause, streamed, takesStream, type Stream } from "./stream.ts";

/** An operation with what runs it. */
export interface Served {
  op: Operation;
  handler: ErasedHandler;
  tool: McpTool;
}

/** The organizations the caller belongs to. */

/** Tell a client that asked for progress how long its call has been held, until the signal. */
async function tellProgress(c: McpCall, { send }: Stream, total: number, until: AbortSignal): Promise<void> {
  const progressToken = metaOf(c.params).progressToken;
  if (typeof progressToken !== "string" && typeof progressToken !== "number") return;
  const start = Date.now();
  for (;;) {
    await pause(PROGRESS_MS, until);
    if (until.aborted) return;
    await send({ jsonrpc: "2.0", method: "notifications/progress", params: { progressToken, progress: Math.round((Date.now() - start) / 1000), total, message: "Waiting for work to become ready" } });
  }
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
      const reply = await run(tool, c, raw, reserved, key);
      return { content: [{ type: "text", text: JSON.stringify(reply) }], structuredContent: reply };
    } catch (e) {
      // The model reads why, and can put it right: the same typed error REST answers.
      return { content: [{ type: "text", text: JSON.stringify(toApiError(e).toJSON()) }], isError: true };
    }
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
      return { tools: [...served.values()].filter(({ op }) => offered(c.principal, organizations, op.scope)).map(({ tool }) => tool), ...FRESH.caller };
    },
    [MCP_METHODS.callTool]: callTool,
    "resources/list": async (c) => {
      const { title, description, name } = MCP_RESOURCES.summary;
      const readable = (await organizationsOf(c.env.DB, c.principal)).filter((o) => mayIn(c.principal, o, "tasks:read"));
      return { resources: readable.map((o) => ({ uri: summaryUri(o.id), name: `${name}: ${o.name}`, title: `${title}: ${o.name}`, description, mimeType: JSON_MEDIA_TYPE })), ...FRESH.caller };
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
        capabilities: { tools: {}, resources: { subscribe: true }, prompts: {} },
        instructions: MCP_INSTRUCTIONS,
        ...FRESH.server,
      }),
      [MCP_METHODS.listen]: openListen,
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
