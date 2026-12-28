// The calls the documentation shows. Each is typed by its operation's input, and checked against its schema
// by ui/test/docs.test.ts, so that what is copied from there works. The ids are to be replaced.
import { MCP_METHODS, MCP_VERSIONS, type InputOf, type OperationName } from "@todospace/spec";

const organization = "org_YOURS";
const lease = { organization, lease: "ls_YOURS", fence: 1 };

/** A call of an operation, with an input it takes. */
const calls = <N extends OperationName>(name: N, input: InputOf<N>) => ({ name, input: { ...input } });

export const EXAMPLES = {
  organizations: calls("list_my_organizations", {}),
  ask: calls("ask_for_work", { organization, status: { capabilities: ["ts", "docs"] }, wait_s: 20 }),
  heartbeat: calls("heartbeat", lease),
  done: calls("report_done", { ...lease, outcome: "done", notes: "Checked with the tests", evidence: [{ kind: "url", ref: "https://ci.example.com/runs/1" }] }),
  split: calls("report_done", { ...lease, outcome: "decomposed", parts: [{ key: "write", title: "Write the page" }, { title: "Publish the page", after: ["write"] }], keep_first: true }),
  failed: calls("report_done", { ...lease, outcome: "failed", failure: { class: "blocked_by_missing_info", detail: "It does not say which page" } }),
  needed: calls("report_needed", { organization, tasks: [{ title: "Fix the broken link on the home page", body: "The Prices link answers 404. Done when it opens the price list.", needs: ["docs"], importance: 4 }] }),
  ready: calls("list_tasks", { organization, view: "ready", limit: 20 }),
} as const;

/** What a client that opens with a handshake sends the MCP server first. */
export const MCP_HELLO = {
  jsonrpc: "2.0",
  id: 1,
  method: MCP_METHODS.initialize,
  params: { protocolVersion: MCP_VERSIONS.handshake[0], capabilities: {}, clientInfo: { name: "example", version: "1.0.0" } },
} as const;

/** And a tool's call. */
export const MCP_ASK = { jsonrpc: "2.0", id: 2, method: MCP_METHODS.callTool, params: { name: EXAMPLES.ask.name, arguments: EXAMPLES.ask.input } } as const;
