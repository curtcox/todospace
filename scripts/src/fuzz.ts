// Schemathesis against local mode (docs/checks.md, ^tools-fuzz): property-based requests from the
// published OpenAPI document, checked against it, on a fresh `wrangler dev` with throwaway state.
// Run before each release: `pnpm run fuzz`, with any Schemathesis options after `--`
// (for example `pnpm run fuzz -- --max-examples 500`). Needs Python 3.10 or later.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ASK_LIMITS, DISCOVERY_PATHS, LOCALDEV_SCHEME } from "@todospace/spec";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const worker = join(root, "worker");
const requirements = join(root, "scripts/fuzz/requirements.txt");
const venv = join(root, ".cache/fuzz-venv");
const st = join(venv, "bin/st");

/** Settings every run uses; options after `--` are added. */
const ST_OPTIONS = [
  "--checks", "all",
  "--max-examples", "100",
  // ask_for_work may hold a request up to ASK_LIMITS.max_wait_s.
  "--request-timeout", String(ASK_LIMITS.max_wait_s + 5),
  "--no-color",
];

/** The passes, in order: each operation alone, then chains along the links. */
const PASSES = [
  { phases: "examples,coverage,fuzzing", config: [] },
  { phases: "stateful", config: ["--config-file", join(root, "scripts/fuzz/stateful.toml")] },
];

function run(cmd: string, args: string[], cwd = root): void {
  const r = spawnSync(cmd, args, { cwd, stdio: "inherit", env: quiet });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} failed`);
}

const quiet = { ...process.env, WRANGLER_SEND_METRICS: "false" };

/** The virtualenv, rebuilt whenever the pinned requirements change. */
function ensureVenv(): void {
  const stamp = join(venv, "requirements.sha256");
  const want = createHash("sha256").update(readFileSync(requirements)).digest("hex");
  if (existsSync(st) && existsSync(stamp) && readFileSync(stamp, "utf8") === want) return;
  rmSync(venv, { recursive: true, force: true });
  run("python3", ["-m", "venv", venv]);
  run(join(venv, "bin/pip"), ["install", "--quiet", "--require-hashes", "-r", requirements]);
  writeFileSync(stamp, want);
}

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (typeof address === "object" && address !== null ? resolve(address.port) : reject(new Error("no port"))));
    });
  });

async function waitForHealth(base: string, child: ChildProcess): Promise<void> {
  for (let i = 0; i < 120; i++) {
    if (child.exitCode !== null) throw new Error("wrangler dev exited before it was ready");
    try {
      if ((await fetch(`${base}${DISCOVERY_PATHS.health}`)).ok) return;
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("wrangler dev did not become ready in 60 s");
}

ensureVenv();
run("pnpm", ["--filter", "@todospace/ui", "build"]);
const state = mkdtempSync(join(tmpdir(), "todospace-fuzz-"));
const port = await freePort();
const base = `http://127.0.0.1:${String(port)}`;
// The worker package's own scripts (its dev script runs the same two), with throwaway state.
run("pnpm", ["run", "migrate:local", "--persist-to", state], worker);
const dev = spawn("pnpm", ["run", "serve", "--port", String(port), "--ip", "127.0.0.1", "--persist-to", state], { cwd: worker, env: quiet, stdio: ["ignore", "ignore", "inherit"], detached: true });
let status = 1;
try {
  await waitForHealth(base, dev);
  const extra = process.argv.slice(2).filter((a) => a !== "--");
  // Two passes: each operation alone, then chains of calls along the OpenAPI links, with its own
  // settings (stateful.toml). Schemathesis keeps its example database in its working directory:
  // run it in .cache too.
  for (const pass of PASSES) {
    const r = spawnSync(st, [...pass.config, "run", `${base}${DISCOVERY_PATHS.openapi}`, "--url", base, "-H", `Authorization: ${LOCALDEV_SCHEME} fuzz`, ...ST_OPTIONS, "--phases", pass.phases, ...extra], { stdio: "inherit", cwd: dirname(venv) });
    status = r.status ?? 1;
    if (status !== 0) break;
  }
} finally {
  // wrangler dev starts workerd as a child: stop the whole group.
  if (dev.pid !== undefined) process.kill(-dev.pid, "SIGTERM");
  rmSync(state, { recursive: true, force: true });
}
process.exit(status);
