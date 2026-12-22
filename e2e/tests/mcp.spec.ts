// An agent's way in over MCP, against a real server: `todospace mcp` on stdio, and a client that
// hangs up while it waits, which only a real connection can show.
import { spawn } from "node:child_process";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { expect, test } from "@playwright/test";
import { ROOT } from "@todospace/scripts/src/local-worker.ts";
import { DISCOVERY_PATHS, MCP_VERSIONS, isRecord } from "@todospace/spec";
import { agent, newOrg } from "./helpers.ts";

/** Call a tool over HTTP as ana, as a client of the handshake protocol does. */
const callTool = (name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<Response> =>
  fetch(`${String(process.env.E2E_BASE_URL)}${DISCOVERY_PATHS.mcp}`, {
    method: "POST",
    headers: { authorization: "LocalDev ana", "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    ...(signal ? { signal } : {}),
  });

test("todospace mcp serves a client on stdio: handshake, tools, and a wait that ends with work", async () => {
  const org = await newOrg();
  const child = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", join(ROOT, "cli/src/bin.ts"), "mcp"], {
    env: { ...process.env, TODOSPACE_URL: process.env.E2E_BASE_URL, TODOSPACE_AS: "ana" },
    stdio: ["pipe", "pipe", "inherit"],
  });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const send = (message: object) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  const next = async (): Promise<Record<string, unknown>> => {
    const { value } = await lines.next();
    const message: unknown = JSON.parse(String(value));
    if (!isRecord(message)) throw new Error("not a message");
    return message;
  };
  const exited = new Promise((resolve) => child.on("close", resolve));

  send({ id: 1, method: "initialize", params: { protocolVersion: MCP_VERSIONS.handshake[0], capabilities: {}, clientInfo: { name: "e2e", version: "0" } } });
  expect(await next()).toMatchObject({ id: 1, result: { protocolVersion: MCP_VERSIONS.handshake[0] } });
  send({ method: "notifications/initialized" });
  send({ id: 2, method: "tools/call", params: { name: "ask_for_work", arguments: { organization: org.id, wait_s: 20 } } });
  await agent("ana").call("report_needed", { organization: org.id, tasks: [{ title: "Over MCP" }] });
  expect(await next()).toMatchObject({ id: 2, result: { structuredContent: { outcome: "task", task: { title: "Over MCP" } } } });
  child.stdin.end();
  expect(await exited).toBe(0);
});

test("a client that hangs up while it waits is left with no task", async () => {
  const org = await newOrg();
  const hangUp = new AbortController();
  await callTool("ask_for_work", { organization: org.id, wait_s: 20 }, hangUp.signal);
  hangUp.abort();
  const { created } = await agent("ana").call("report_needed", { organization: org.id, tasks: [{ title: "For someone else" }] });
  const id = created[0]?.id ?? "";
  const task = () => agent("ana").call("get_task", { organization: org.id, task: id });
  // The waiting ask may take it for a moment, and must then give it back.
  await expect.poll(async () => { const t = await task(); return `${t.state} ${String(t.attempts)}`; }, { timeout: 5000 }).toMatch(/^open 1$/);
});
