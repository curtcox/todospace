// An MCP client for the tests of the server at /mcp: requests as the protocol has them, and its streams.
import { SELF } from "cloudflare:test";
import { expect } from "vitest";
import { MCP_META, MCP_VERSIONS, toMcpHeader, type Role } from "@todospace/spec";
import { withMembers } from "./members.ts";

export const VERSION = MCP_VERSIONS.stateless[0];
export const URL_ = "https://todospace.test/mcp";
export type Json = Record<string, any>;

export interface Opts { as?: string | null; headers?: Record<string, string | null>; meta?: Json; accept?: string; signal?: AbortSignal; scopes?: string }

export function request(message: unknown, method: string | null, opts: Opts = {}, name?: string): Request {
  const headers = new Headers({ "content-type": "application/json", accept: opts.accept ?? "application/json, text/event-stream" });
  if (opts.as !== null) headers.set("authorization", `LocalDev ${opts.as ?? "ana"}`);
  if (opts.scopes !== undefined) headers.set("x-localdev-scopes", opts.scopes);
  if (method !== null) {
    headers.set("mcp-protocol-version", VERSION);
    headers.set("mcp-method", method);
  }
  if (name !== undefined) headers.set("mcp-name", toMcpHeader(name));
  for (const [k, v] of Object.entries(opts.headers ?? {})) if (v === null) headers.delete(k); else headers.set(k, v);
  return new Request(URL_, { method: "POST", headers, body: typeof message === "string" ? message : JSON.stringify(message) });
}

/** A request of the current, stateless protocol. */
export const send = (method: string, params: Json = {}, opts: Opts = {}) =>
  SELF.fetch(request({ jsonrpc: "2.0", id: 7, method, params: { ...params, _meta: { [MCP_META.protocolVersion]: VERSION, [MCP_META.clientCapabilities]: {}, ...opts.meta } } }, method, opts, params.name ?? params.uri ?? params.taskId));

export async function rpc(method: string, params: Json = {}, opts: Opts = {}): Promise<{ status: number; body: Json }> {
  const res = await send(method, params, opts);
  return { status: res.status, body: (await res.json()) as Json };
}
export const tool = async (name: string, args: Json = {}, opts: Opts = {}): Promise<Json> => (await rpc("tools/call", { name, arguments: args }, opts)).body.result as Json;
export const ok = async (name: string, args: Json = {}, opts: Opts = {}): Promise<Json> => {
  const r = await tool(name, args, opts);
  expect(r.isError, JSON.stringify(r.content)).toBeUndefined();
  return r.structuredContent as Json;
};
export const toolNames = async (opts: Opts = {}): Promise<string[]> => (await rpc("tools/list", {}, opts)).body.result.tools.map((t: Json) => t.name);

export async function orgWith(names: readonly string[], roles: readonly Role[] = ["worker"]): Promise<string> {
  const org = `org_${crypto.randomUUID()}`;
  await withMembers(org, names, roles);
  return org;
}

/** The JSON messages on a stream, one at a time. */
export function messages(res: Response): { next: () => Promise<Json | null>; cancel: () => Promise<void> } {
  expect(res.headers.get("content-type")).toBe("text/event-stream");
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let text = "";
  const next = async (): Promise<Json | null> => {
    for (;;) {
      const end = text.indexOf("\n\n");
      if (end >= 0) {
        const event = text.slice(0, end);
        text = text.slice(end + 2);
        const data = event.split("\n").find((l) => l.startsWith("data: "));
        if (data) return JSON.parse(data.slice(6)) as Json;
        continue;
      }
      const { value, done } = await reader.read();
      if (done) return null;
      text += decoder.decode(value, { stream: true });
    }
  };
  return { next, cancel: () => reader.cancel("the test hung up") };
}
export const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
