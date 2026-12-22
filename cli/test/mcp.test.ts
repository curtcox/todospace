// `todospace mcp` against a stand-in server; e2e/tests/mcp.spec.ts runs it against wrangler dev.
import { describe, expect, it } from "vitest";
import { MCP_META } from "@todospace/spec";
import { main } from "../src/cli.ts";

type Answer = (body: Record<string, any>, headers: Headers, signal: AbortSignal) => Response | Promise<Response>;

/** Run the bridge on these lines; each may be a function, awaited before the next line is read. */
async function bridge(lines: (string | object | (() => Promise<void>))[], answer: Answer, args: string[] = []) {
  const out: string[] = [];
  const err: string[] = [];
  const sent: { url: string; body: Record<string, any>; headers: Headers }[] = [];
  const code = await main(["mcp", ...args], {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    env: { TODOSPACE_URL: "https://todospace.test/base", TODOSPACE_AS: "ana" },
    fetch: async (url, init) => {
      const body = JSON.parse(String(init?.body)) as Record<string, any>;
      const headers = new Headers(init?.headers);
      sent.push({ url: String(url), body, headers });
      return answer(body, headers, init!.signal!);
    },
    lines: async function* () {
      for (const l of lines) {
        if (typeof l === "function") await l();
        else yield typeof l === "string" ? l : JSON.stringify(l);
      }
    },
  });
  return { code, out: out.map((l) => JSON.parse(l) as Record<string, any>), err, sent };
}
const json = (body: unknown, status = 200) => Response.json(body, { status });
const settle = () => new Promise<void>((r) => setTimeout(r, 5));
/** An answer that comes only when the request is given up. */
const held = (signal: AbortSignal) => new Promise<Response>((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted"))));

describe("todospace mcp", () => {
  it("passes requests on with the headers HTTP needs, and answers back", async () => {
    const meta = { [MCP_META.protocolVersion]: "2026-07-28" };
    const call = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "whoami", _meta: meta } };
    const r = await bridge([call, "", "not json", "[]"], (b) => json({ jsonrpc: "2.0", id: b.id, result: { ok: true } }));
    expect(r.code).toBe(0);
    expect(r.out).toEqual([{ jsonrpc: "2.0", id: 1, result: { ok: true } }]);
    expect(r.err).toHaveLength(2);
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]).toMatchObject({ url: "https://todospace.test/base/mcp", body: call });
    expect(Object.fromEntries(r.sent[0]!.headers)).toMatchObject({ authorization: "localdev ana", "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/call", "mcp-name": "whoami" });
  });

  it("repeats the version a handshake settled on, and passes notifications on without an answer", async () => {
    const r = await bridge(
      [{ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }, settle, { jsonrpc: "2.0", method: "notifications/initialized" }, { jsonrpc: "2.0", id: 2, method: "tools/list" }],
      (b) => (b.id === undefined ? new Response(null, { status: 202 }) : json({ jsonrpc: "2.0", id: b.id, result: b.id === 1 ? { protocolVersion: "2025-11-25" } : {} })),
    );
    expect(r.sent.map((s) => s.headers.get("mcp-protocol-version"))).toEqual([null, "2025-11-25", "2025-11-25"]);
    expect(r.out.map((o) => o.id)).toEqual([1, 2]);
  });

  it("passes a stream's messages on as they come, however they are split", async () => {
    const text = `:\n\nevent: message\ndata: {"n":1}\n\ndata: {"n":"é"}\n\n`;
    const bytes = new TextEncoder().encode(text);
    const stream = new ReadableStream({ start(c) { for (const b of bytes) c.enqueue(new Uint8Array([b])); c.close(); } });
    const r = await bridge([{ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "ask_for_work" } }], () => new Response(stream, { headers: { "content-type": "text/event-stream" } }));
    expect(r.out).toEqual([{ n: 1 }, { n: "é" }]);
  });

  it("hangs up on a cancelled request without answering it, and on listening when the client goes", async () => {
    const ask = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "ask_for_work" } };
    const cancelled = await bridge([ask, settle, { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 1 } }], (_b, _h, signal) => held(signal));
    expect([cancelled.code, cancelled.out, cancelled.sent.length]).toEqual([0, [], 1]);
    const listening = await bridge([{ jsonrpc: "2.0", id: 1, method: "subscriptions/listen", params: {} }, settle], (_b, _h, signal) => held(signal));
    expect([listening.code, listening.out]).toEqual([0, []]);
  });

  it("answers in JSON-RPC when the instance refuses the caller, is unreachable or is not one", async () => {
    const list = { jsonrpc: "2.0", id: 1, method: "tools/list" };
    const refused = await bridge([list], () => json({ error: { code: "unauthenticated", message: "no" } }, 401));
    expect(refused.out[0]?.error.message).toBe("unauthenticated: no");
    const away = await bridge([list], () => Promise.reject(new Error("ECONNREFUSED")));
    expect(away.out[0]?.error.message).toContain("could not reach https://todospace.test: ECONNREFUSED");
    const page = await bridge([list], () => new Response("<html>", { status: 502 }));
    expect(page.out[0]?.error.message).toContain("HTTP 502");
  });

  it("takes only --url and --as", async () => {
    const r = await bridge([], () => json({}), ["--queues", "a"]);
    expect([r.code, r.err]).toEqual([2, ["todospace mcp does not take queues"]]);
  });
});
