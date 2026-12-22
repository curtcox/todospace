// `todospace mcp` (PLAN §8.4): an MCP server on stdio that passes each message to the instance's
// own server and its answers back, for clients that can't call a remote one. It adds only what
// HTTP needs: who is calling, and the headers that repeat parts of the message.
import { CONTENT_TYPE_HEADER, DISCOVERY_PATHS, EVENT_STREAM_MEDIA_TYPE, JSON_MEDIA_TYPE, MCP_HEADERS, MCP_HTTP_METHOD, MCP_META, MCP_METHODS, RPC_ERRORS, isRecord, mcpNameOf, metaOf, rpcMessage, toMcpHeader, type RpcId, type RpcMessage } from "@todospace/spec";
import { ENV, instanceFrom, type GlobalFlag } from "./call.ts";
import { parseFlags } from "./flags.ts";
import type { Io } from "./io.ts";

export const MCP_USAGE = [
  "todospace mcp [--url <address>] [--dba <profile>] [--as <name>]",
  "  An MCP server on standard input and output, for clients that can't call a remote server.",
  `  Clients that can should use the instance's ${DISCOVERY_PATHS.mcp} directly.`,
  `  --url  The instance's address (default $${ENV.url})`,
  `  --dba  Sign each call with this profile of the dba CLI (default $${ENV.dba}, then the token in $${ENV.token})`,
  `  --as   Call as this name, in local mode (default $${ENV.as})`,
];

const TAKES: readonly string[] = ["url", "dba", "as"] satisfies GlobalFlag[];

/** The messages in a Server-Sent Events stream, as they arrive. */
async function* eventsIn(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  for (let read = await reader.read(); !read.done; read = await reader.read()) {
    text += decoder.decode(read.value, { stream: true });
    const events = text.split("\n\n");
    text = events.pop() ?? "";
    for (const event of events) {
      const data = event.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n");
      if (data !== "") yield data;
    }
  }
}

/** A client's messages passed to one instance. */
class Bridge {
  private readonly io: Io;
  private readonly endpoint: URL;
  private readonly auth: ReturnType<typeof instanceFrom>["headers"];
  /** The version an initialize handshake settled on, which later messages repeat in a header. */
  private settled: string | null = null;
  /** Requests not yet answered. */
  private readonly open = new Map<RpcId, { method: string; abort: AbortController }>();

  constructor(instance: ReturnType<typeof instanceFrom>, io: Io) {
    this.io = io;
    this.auth = instance.headers;
    this.endpoint = new URL(DISCOVERY_PATHS.mcp.slice(1), instance.url.endsWith("/") ? instance.url : `${instance.url}/`);
  }

  private refuse(id: RpcId | null, message: string): void {
    if (id !== null) this.io.out(JSON.stringify({ jsonrpc: "2.0", id, error: { code: RPC_ERRORS.internal_error, message } }));
  }

  private async headersFor(message: RpcMessage): Promise<Record<string, string>> {
    const stated = metaOf(message.params)[MCP_META.protocolVersion];
    const version = typeof stated === "string" ? stated : this.settled;
    const name = mcpNameOf(message);
    return {
      ...(await this.auth(MCP_HTTP_METHOD, this.endpoint.href)),
      [CONTENT_TYPE_HEADER]: JSON_MEDIA_TYPE,
      accept: `${JSON_MEDIA_TYPE}, ${EVENT_STREAM_MEDIA_TYPE}`,
      ...(version !== null ? { [MCP_HEADERS.version]: version } : {}),
      [MCP_HEADERS.method]: message.method,
      ...(typeof name?.value === "string" ? { [MCP_HEADERS.name]: toMcpHeader(name.value) } : {}),
    };
  }

  private async forward(message: RpcMessage, line: string, signal: AbortSignal): Promise<void> {
    const { id, method } = message;
    const call = this.io.fetch ?? fetch;
    const res = await call(this.endpoint, { method: MCP_HTTP_METHOD, headers: await this.headersFor(message), body: line, signal });
    if (res.body && (res.headers.get(CONTENT_TYPE_HEADER) ?? "").includes(EVENT_STREAM_MEDIA_TYPE)) {
      for await (const data of eventsIn(res.body)) this.io.out(data);
      return;
    }
    const text = await res.text();
    if (text === "") return;
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return this.refuse(id, `the instance answered HTTP ${String(res.status)} without JSON`);
    }
    if (isRecord(body) && body.jsonrpc === "2.0") {
      if (method === MCP_METHODS.initialize && isRecord(body.result) && typeof body.result.protocolVersion === "string") this.settled = body.result.protocolVersion;
      if (id !== null) this.io.out(JSON.stringify(body));
      return;
    }
    // Refused before the MCP server read it (a credential, usually), as REST refuses.
    const error = isRecord(body) && isRecord(body.error) ? body.error : {};
    this.refuse(id, `${String(error.code ?? res.status)}: ${String(error.message ?? "the instance refused the call")}`);
  }

  /** Pass one line on, and what comes back. Never throws. */
  async handle(line: string): Promise<void> {
    let message: RpcMessage | null;
    try {
      message = rpcMessage(JSON.parse(line));
    } catch {
      return this.io.err("ignored a line that is not JSON");
    }
    if (!message) return this.io.err("ignored a line that is not a JSON-RPC request or notification");
    const { id, method, params } = message;
    if (method === MCP_METHODS.cancelled) {
      const { requestId } = params;
      // Over HTTP, hanging up is what cancels.
      if (typeof requestId === "string" || typeof requestId === "number") this.open.get(requestId)?.abort.abort();
      return;
    }
    const abort = new AbortController();
    if (id !== null) this.open.set(id, { method, abort });
    try {
      await this.forward(message, line, abort.signal);
    } catch (e) {
      if (!abort.signal.aborted) this.refuse(id, `could not reach ${this.endpoint.origin}: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      if (id !== null) this.open.delete(id);
    }
  }

  /** The client has gone: listen for nothing more. */
  stopListening(): void {
    for (const { method, abort } of this.open.values()) if (method === MCP_METHODS.listen) abort.abort();
  }
}

/** Run until standard input ends and what it asked is answered. Exit 0 then, 2 for bad flags. */
export async function mcpCommand(argv: readonly string[], io: Io): Promise<number> {
  const { flags, positional, command } = parseFlags(argv);
  const stray = [...flags.keys()].find((f) => !TAKES.includes(f)) ?? positional[0] ?? command[0];
  if (stray !== undefined) {
    io.err(`todospace mcp does not take ${stray}`);
    return 2;
  }
  let bridge: Bridge;
  try {
    bridge = new Bridge(instanceFrom(flags, io), io);
  } catch (e) {
    io.err(e instanceof Error ? e.message : String(e));
    return 2;
  }
  const handling: Promise<void>[] = [];
  for await (const line of io.lines?.() ?? []) if (line.trim() !== "") handling.push(bridge.handle(line));
  bridge.stopListening();
  await Promise.all(handling);
  return 0;
}
