// The CLI as a process (cli/src/bin.ts): how signals stop it. The server stands in for an instance.
import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const BIN = fileURLToPath(new URL("../src/bin.ts", import.meta.url));
const TASK = { outcome: "task", lease: { id: "ls_1", fence: 1, expires_at: "2026-12-21T00:10:00Z", heartbeat_every_s: 60 }, task: { id: "tsk_1", title: "Long" }, resumed: false };

let server: Server | null = null;
afterEach(() => {
  server?.closeAllConnections();
  server?.close();
});

/** An instance that answers asks with this, or holds them open, and what it was sent. */
async function instance(asked: object | null) {
  const paths: string[] = [];
  let start = () => {};
  const started = new Promise<void>((resolve) => (start = resolve));
  server = createServer((req, res) => {
    paths.push(req.url ?? "");
    start();
    if (asked === null) return;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(req.url?.endsWith("/ask") ? asked : { released: true }));
  });
  await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  return { paths, started, url: `http://127.0.0.1:${String(typeof address === "object" ? address?.port : 0)}` };
}

const todospace = (url: string, args: string[]) => {
  const child = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", BIN, ...args], { env: { ...process.env, TODOSPACE_URL: url, TODOSPACE_AS: "ana", TODOSPACE_ORG: "org_1" }, stdio: ["ignore", "pipe", "ignore"] });
  const ended = new Promise<{ code: number | null; signal: string | null }>((resolve) => child.once("exit", (code, signal) => resolve({ code, signal })));
  return { child, ended };
};

describe("a signal", () => {
  it("ends an operation command at once", async () => {
    const { url, started } = await instance(null);
    const { child, ended } = todospace(url, ["ask", "--wait-s", "25"]);
    await started;
    child.kill("SIGINT");
    expect(await ended).toEqual({ code: null, signal: "SIGINT" });
  });

  it("from a supervisor stops work's command, and gives its task back", async () => {
    const { url, paths } = await instance(TASK);
    const { child, ended } = todospace(url, ["work", "--", "sh", "-c", "echo ready; exec sleep 60"]);
    await new Promise((resolve) => child.stdout.once("data", resolve));
    child.kill("SIGTERM");
    expect(await ended).toEqual({ code: 0, signal: null });
    expect(paths.map((p) => p.split("/").at(-1))).toEqual(["ask", "release"]);
  });
});
