// The Model Context Protocol project's own conformance suite against local mode's MCP server
// (PLAN §8.3), for each generation of the protocol it speaks. Run before each release:
// `pnpm run conformance`. The suite also drives tools a test server is expected to have; those
// checks, and features this server does not offer, are excused below, each for its reason, and any
// other failure fails the run.
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DISCOVERY_PATHS, LOCALDEV_SCHEME, MCP_VERSIONS, isRecord } from "@todospace/spec";
import { startLocalWorker } from "./local-worker.ts";

const SUITE = "@modelcontextprotocol/conformance@0.2.0";
const REVISIONS = [MCP_VERSIONS.stateless[0], MCP_VERSIONS.handshake[0]];

/** Failures that say the suite's own fixtures are missing. */
const NO_FIXTURE = [
  /Unknown (tool|prompt): test_/, /^Not testable: /, /^Tool 'json_schema_2020_12_tool' not found/,
  // The tasks extension's: ask_for_work's own tasks are tested in worker/test/mcp.test.ts.
  /Unknown tool: (greet|slow_compute|failing_job|protocol_error_job|confirm_delete|multi_input)$/, /^routing-task fixture /, /^tools\/call for failing_job /,
];
/** Checks of what this server does not offer or declare, by the scenario they are in. */
const NOT_OFFERED: Readonly<Record<string, string>> = {
  "completion-complete": "no completions",
  "logging-set-level": "no logging (deprecated in 2026-07-28)",
  "tools-call-with-logging": "no logging (deprecated in 2026-07-28)",
  "resources-subscribe": "changes are told on subscriptions/listen, which replaced it",
  "resources-unsubscribe": "changes are told on subscriptions/listen, which replaced it",
  "resources-read-text": "reads test:// fixtures",
  "resources-read-binary": "reads test:// fixtures",
  "resources-templates-read": "reads test:// fixtures",
  "input-required-result-multi-round": "needs a fixture that asks the client for input",
  "input-required-result-tampered-state": "needs a fixture that asks the client for input",
};

interface Check { scenario: string; id: string; status: string; why: string }

/** Every check a run recorded: one folder a scenario, named server-<scenario>-<time>. */
function checksIn(folder: string): Check[] {
  return readdirSync(folder).flatMap((name) => {
    const scenario = name.replace(/^server-/, "").replace(/-\d{4}-\d{2}-\d{2}T.*$/, "");
    const checks: unknown = JSON.parse(readFileSync(join(folder, name, "checks.json"), "utf8"));
    return (Array.isArray(checks) ? checks.filter(isRecord) : []).map((c) => ({ scenario, id: String(c.id), status: String(c.status), why: typeof c.errorMessage === "string" ? c.errorMessage : "" }));
  });
}

const excused = (c: Check): boolean => Object.hasOwn(NOT_OFFERED, c.scenario) || NO_FIXTURE.some((r) => r.test(c.why));

/** Run the suite's command; answers how it exited and what it printed. */
function suite(...args: string[]): Promise<{ code: number | null; said: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn("npx", ["--yes", SUITE, ...args], { stdio: ["ignore", "pipe", "pipe"] });
    let said = "";
    for (const out of [child.stdout, child.stderr]) out.setEncoding("utf8").on("data", (text: string) => (said += text));
    child.on("error", reject);
    child.on("close", (code) => {
      resolve({ code, said });
    });
  });
}

/** Run the suite for one revision; answers its checks. Its exit code is no use here: fixtures fail it. */
async function runSuite(url: string, revision: string, folder: string): Promise<Check[]> {
  const { said } = await suite("server", "--url", url, "--requirements", revision, "-o", folder);
  try {
    return checksIn(folder);
  } catch (e) {
    throw new Error(`the suite left no results for ${revision}. It said:\n${said.slice(-2000)}`, { cause: e });
  }
}

/** The suite sends no credential, so it goes through a proxy that signs it in. */
function signingIn(target: string): Promise<{ url: string; close: () => void }> {
  const { hostname, port } = new URL(target);
  const server = createServer((req, res) => {
    const onward = request({ hostname, port, path: req.url, method: req.method, headers: { ...req.headers, authorization: `${LOCALDEV_SCHEME} conformance` } }, (answer) => {
      res.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(res);
    });
    onward.on("error", () => res.destroy());
    res.on("close", () => onward.destroy());
    req.pipe(onward);
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const at = typeof address === "object" && address !== null ? address.port : 0;
      resolve({ url: `http://127.0.0.1:${String(at)}${DISCOVERY_PATHS.mcp}`, close: () => { server.close(); server.closeAllConnections(); } });
    });
  });
}

// Installed before the runs start together: two npx at once can leave it half installed in npx's cache, for good.
const installed = await suite("--version");
if (installed.code !== 0) throw new Error(`${SUITE} does not start; if its files are damaged, delete npx's copy of it (in ~/.npm/_npx). It said:\n${installed.said.slice(-2000)}`);

const worker = await startLocalWorker();
const results = mkdtempSync(join(tmpdir(), "todospace-conformance-"));
let failed = false;
try {
  const proxy = await signingIn(worker.base);
  try {
    const runs = await Promise.all(REVISIONS.map(async (revision) => ({ revision, checks: await runSuite(proxy.url, revision, join(results, revision)) })));
    for (const { revision, checks } of runs) {
      const passed = checks.filter((c) => c.status === "SUCCESS");
      const bad = checks.filter((c) => c.status === "FAILURE");
      const ours = bad.filter((c) => !excused(c));
      console.log(`MCP ${revision}: ${String(passed.length)} checks passed, ${String(ours.length)} failed, ${String(bad.length - ours.length)} excused (fixtures and features this server does not have)`);
      for (const c of ours) console.log(`  ${c.scenario}: ${c.id}: ${c.why}`);
      if (ours.length > 0 || passed.length === 0) failed = true;
    }
  } finally {
    proxy.close();
  }
} finally {
  worker.stop();
  rmSync(results, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
