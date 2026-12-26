// The CLI as a process (cli/src/bin.ts): how signals stop it. The server stands in for an instance.
import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import { readFileSync } from "node:fs";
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
  const bodies: unknown[] = [];
  let start = () => {};
  const started = new Promise<void>((resolve) => (start = resolve));
  server = createServer((req, res) => {
    paths.push(req.url ?? "");
    start();
    if (asked === null) return;
    let text = "";
    req.on("data", (chunk: Buffer) => (text += chunk.toString()));
    req.on("end", () => {
      bodies.push(JSON.parse(text));
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(req.url?.endsWith("/ask") ? asked : req.url?.endsWith("/report") ? { outcome: "failed", task: TASK.task.id, not_before: null } : { released: true }));
    });
  });
  await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  return { paths, bodies, started, url: `http://127.0.0.1:${String(typeof address === "object" ? address?.port : 0)}` };
}

const todospace = (url: string, args: string[]) => {
  const child = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", BIN, ...args], { env: { ...process.env, TODOSPACE_URL: url, TODOSPACE_AS: "ana", TODOSPACE_ORG: "org_1" }, stdio: ["ignore", "pipe", "ignore"] });
  const ended = new Promise<{ code: number | null; signal: string | null }>((resolve) => child.once("exit", (code, signal) => resolve({ code, signal })));
  return { child, ended };
};

describe("work, given a task its command can't be started with", () => {
  // The first would stop a worker, and be open again for the next one to stop too.
  it.each([
    ["a title no environment variable can hold", { title: "a\0b" }],
    // Linux takes 128 KiB in one variable, macOS 1 MiB in all; each of these is six bytes of JSON.
    ["more than one can hold", { title: "Long", body: "\u0001".repeat(200_000) }],
  ])("reports it failed: %s", async (_what, task) => {
    const { url, paths, bodies } = await instance({ ...TASK, task: { ...TASK.task, ...task } });
    const { ended } = todospace(url, ["work", "--once", "--", "true"]);
    expect(await ended).toEqual({ code: 1, signal: null });
    expect(paths.map((p) => p.split("/").at(-1))).toEqual(["ask", "report"]);
    expect(bodies.at(-1)).toMatchObject({ outcome: "failed" });
  });

  it("but stops, giving the task back, when there is no such command", async () => {
    const { url, paths } = await instance(TASK);
    const { ended } = todospace(url, ["work", "--", "no-such-command-here"]);
    expect(await ended).toEqual({ code: 1, signal: null });
    expect(paths.map((p) => p.split("/").at(-1))).toEqual(["ask", "release"]);
  });
});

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

describe("the CLI as it is installed", () => {
  /** What the file's first line has node start with. */
  const OPTIONS = (readFileSync(BIN, "utf8").split("\n")[0] ?? "").split(" ").filter((a) => a.startsWith("--"));

  it("goes through the proxy the environment names", async () => {
    const through: string[] = [];
    const proxy = createServer();
    proxy.on("connect", (req, socket) => {
      through.push(req.url ?? "");
      socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
    });
    await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
    const address = proxy.address();
    const HTTPS_PROXY = `http://127.0.0.1:${String(typeof address === "object" ? address?.port : 0)}`;
    const child = spawn(process.execPath, [...OPTIONS, BIN, "get-sign-in"], { env: { PATH: process.env.PATH, TODOSPACE_URL: "https://todospace.test", HTTPS_PROXY }, stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    child.stderr.on("data", (chunk: Buffer) => (err += chunk.toString()));
    const code = await new Promise((resolve) => child.once("close", resolve));
    proxy.close();
    expect(through[0]).toBe("todospace.test:443");
    expect(code).toBe(1);
    expect(err).toMatch(/^fetch failed: .*403/);
  });

  it("ends as it would have when its reader stops early", async () => {
    const child = spawn(process.execPath, [...OPTIONS, BIN, "help"], { stdio: ["ignore", "pipe", "pipe"] });
    let err = "";
    child.stderr.on("data", (chunk: Buffer) => (err += chunk.toString()));
    child.stdout.destroy();
    expect(await new Promise((resolve) => child.once("close", resolve))).toBe(0);
    expect(err).toBe("");
  });
});
