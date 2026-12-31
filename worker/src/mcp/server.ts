// The MCP server (PLAN §8.3), generated from the operation list: each operation is a tool, a few
// reads are resources too, and every call goes through the operation runner like REST's. It keeps
// nothing between requests, for either generation of the protocol. This is the endpoint: what a request is, and
// which method answers it.
import { DISCOVERY_PATHS, MCP_HTTP_METHOD, MCP_INSTRUCTIONS, MCP_METHODS, MCP_TASKS, MCP_VERSIONS, isHandshakeVersion, rpcMessage, toolOf, type Operation, type RpcMessage } from "@todospace/spec";
import { authenticate } from "../auth/index.ts";
import { BODY_LIMIT, readText } from "../body.ts";
import type { Env } from "../env.ts";
import { NOT_JSON, methodNotAllowed, noCredential, toApiError } from "../errors.ts";
import { noteFault, requestIdOf } from "../faults.ts";
import type { ErasedHandlers } from "../ops/types.ts";
import { apiJson } from "../respond.ts";
import { FRESH, type Catalog, type McpCall, type Methods } from "./call.ts";
import { PROMPT_METHODS } from "./prompts.ts";
import { RpcError, SERVER_INFO, allowsOrigin, generationOf, refuse, resultMessage, type Exchange } from "./protocol.ts";
import { listenMethods, resourceMethods } from "./resources.ts";
import { taskMethods } from "./tasks.ts";
import { toolMethods } from "./tools.ts";

export function createMcp(operations: readonly Operation[], handlers: ErasedHandlers) {
  const served: Catalog = new Map(
    operations.flatMap((op) => {
      const handler = handlers[op.name];
      return handler && op.restOnly !== true ? [[op.name, { op, handler, tool: toolOf(op) }] as const] : [];
    }),
  );

  /** What both generations answer. */
  const methods: Methods = { ...toolMethods(served), ...resourceMethods(served), ...PROMPT_METHODS };

  const own: Record<Exchange["generation"], Methods> = {
    stateless: {
      "server/discover": async () => ({
        supportedVersions: [...MCP_VERSIONS.stateless, ...MCP_VERSIONS.handshake],
        capabilities: { tools: {}, resources: { subscribe: true }, prompts: {}, extensions: { [MCP_TASKS]: {} } },
        instructions: MCP_INSTRUCTIONS,
        ...FRESH.server,
      }),
      ...listenMethods(served),
      ...taskMethods(served),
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
      const error = toApiError(e);
      noteFault(env, waitUntil, error, { doing: DISCOVERY_PATHS.mcp, request: requestIdOf(req) });
      return refuse(message?.id ?? null, new RpcError("internal_error", error.message, { status: 500 }));
    }
  };
}
