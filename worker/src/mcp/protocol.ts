// How MCP travels over HTTP (PLAN §8.3; the spec's Streamable HTTP transport): which generation of
// the protocol a request speaks, whether its headers and body agree, and how answers are written.
import { MCP_HEADERS, MCP_META, MCP_METHODS, MCP_RESULT, MCP_VERSIONS, RPC_ERRORS, SERVICE_NAME, SPEC_VERSION, fromMcpHeader, isHandshakeVersion, isRecord, isStatelessVersion, mcpNameOf, metaOf, type RpcErrorName, type RpcId, type RpcMessage } from "@todospace/spec";
import { allowsLocalDev, type Env } from "../env.ts";
import { isLoopback } from "../providers/http.ts";
import { apiJson } from "../respond.ts";

/** The server, as it names itself to clients. */
export const SERVER_INFO = { name: SERVICE_NAME, version: SPEC_VERSION } as const;

/** A refusal in JSON-RPC's own terms. A tool that fails is not one: its result says so. */
export class RpcError extends Error {
  readonly kind: RpcErrorName;
  readonly status: number;
  readonly data: Record<string, unknown> | undefined;
  constructor(kind: RpcErrorName, message: string, opts: { status?: number; data?: Record<string, unknown> } = {}) {
    super(message);
    this.kind = kind;
    this.status = opts.status ?? 200;
    this.data = opts.data;
  }
}

/** Whether a request opened with a handshake (or is one), or carries its version itself. */
export type Generation = "handshake" | "stateless";

/** What a request asks for a result: how to answer it. */
export interface Exchange {
  id: RpcId;
  generation: Generation;
}

/**
 * Which generation a message speaks. A request that names its version in _meta, or a version only
 * that generation has in its header, is stateless, and refused if its headers and body disagree.
 */
export function generationOf(headers: Headers, { method, params }: RpcMessage): Generation {
  const stated = metaOf(params)[MCP_META.protocolVersion];
  const header = headers.get(MCP_HEADERS.version);
  if (stated === undefined && (method === MCP_METHODS.initialize || header === null || isHandshakeVersion(header))) return "handshake";
  requireAgreement(headers, header, stated, method, params);
  return "stateless";
}

function requireAgreement(headers: Headers, header: string | null, stated: unknown, method: string, params: Record<string, unknown>): void {
  const mismatch = (message: string) => new RpcError("header_mismatch", message, { status: 400 });
  if (typeof stated !== "string") throw new RpcError("invalid_params", `_meta needs ${MCP_META.protocolVersion}`, { status: 400 });
  if (header === null) throw mismatch(`the ${MCP_HEADERS.version} header is missing`);
  if (header !== stated) throw mismatch(`${MCP_HEADERS.version} is ${header} but the body says ${stated}`);
  if (!isStatelessVersion(stated)) {
    throw new RpcError("unsupported_version", `this server speaks MCP ${MCP_VERSIONS.stateless.join(", ")}, or ${MCP_VERSIONS.handshake.join(" and ")} after initialize`, {
      status: 400,
      data: { supported: [...MCP_VERSIONS.stateless, ...MCP_VERSIONS.handshake], requested: stated },
    });
  }
  if (!isRecord(metaOf(params)[MCP_META.clientCapabilities])) throw new RpcError("invalid_params", `_meta needs ${MCP_META.clientCapabilities}`, { status: 400 });
  const calls = headers.get(MCP_HEADERS.method);
  if (calls !== method) throw mismatch(`${MCP_HEADERS.method} is ${calls ?? "missing"} but the body says ${method}`);
  const named = mcpNameOf({ method, params });
  if (named === null) return;
  const name = headers.get(MCP_HEADERS.name);
  if (name === null) throw mismatch(`the ${MCP_HEADERS.name} header is missing`);
  if (fromMcpHeader(name) !== named.value) throw mismatch(`${MCP_HEADERS.name} does not match the body's ${named.param}`);
}

/**
 * Whether a browser page at this origin may call: the instance's own, and any on this computer in
 * local mode. The protocol requires the check, so a page elsewhere can't reach a server on localhost.
 */
export function allowsOrigin(env: Env, origin: string | null): boolean {
  if (origin === null || origin === new URL(env.PUBLIC_URL).origin) return true;
  return allowsLocalDev(env) && URL.canParse(origin) && isLoopback(new URL(origin).hostname);
}

/** A result, with what the stateless generation asks of every one. */
export const resultMessage = (x: Exchange, result: Record<string, unknown>) => ({
  jsonrpc: "2.0",
  id: x.id,
  result: x.generation === "handshake" ? result : { resultType: MCP_RESULT.complete, ...result, _meta: { [MCP_META.serverInfo]: SERVER_INFO, ...(isRecord(result._meta) ? result._meta : {}) } },
});

/** A refusal; one that answers no request in particular leaves its id out. */
const errorMessage = (id: RpcId | null, e: RpcError) => ({
  jsonrpc: "2.0",
  ...(id === null ? {} : { id }),
  error: { code: RPC_ERRORS[e.kind], message: e.message, ...(e.data ? { data: e.data } : {}) },
});

export const refuse = (id: RpcId | null, e: RpcError): Response => apiJson(errorMessage(id, e), e.status);
