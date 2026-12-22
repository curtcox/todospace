// A fresh local-mode Worker for checks that need a real server (the fuzz run, the end-to-end
// tests): `wrangler dev` through the worker package's own scripts (its dev script runs the same
// two), with throwaway state on a free port, once /health answers.
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DISCOVERY_PATHS } from "@todospace/spec";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const WORKER = join(ROOT, "worker");

/** The environment for commands these checks run: no Wrangler metrics. */
const QUIET_ENV = { ...process.env, WRANGLER_SEND_METRICS: "false" };

/** Run a command to completion, or throw. */
export function run(cmd: string, args: string[], cwd = ROOT): void {
  const r = spawnSync(cmd, args, { cwd, stdio: "inherit", env: QUIET_ENV });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} failed`);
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

export interface LocalWorker {
  /** http://127.0.0.1:<port> */
  base: string;
  /** Stop the server and delete its state. */
  stop(): void;
}

/**
 * Build the website, then start a local-mode Worker serving it, and wait until it answers. The
 * site is built beside the server's state, not into worker/public: wrangler dev starts again when
 * its assets change, so another build there would cut off the calls this one is answering.
 */
export async function startLocalWorker(opts: { port?: number } = {}): Promise<LocalWorker> {
  const state = mkdtempSync(join(tmpdir(), "todospace-local-"));
  const site = join(state, "site");
  run("pnpm", ["--filter", "@todospace/ui", "exec", "vite", "build", "--outDir", site]);
  run("pnpm", ["run", "migrate:local", "--persist-to", state], WORKER);
  // Chosen last, so that nothing else started meanwhile takes it.
  const port = opts.port ?? (await freePort());
  const base = `http://127.0.0.1:${String(port)}`;
  // Inspector port 0: the system picks it. By default wrangler looks for a free one from 9229 up, and
  // servers starting together find the same one.
  const dev = spawn("pnpm", ["run", "serve", "--port", String(port), "--ip", "127.0.0.1", "--inspector-port", "0", "--persist-to", state, "--assets", site, "--var", `PUBLIC_URL:${base}`], { cwd: WORKER, env: QUIET_ENV, stdio: ["ignore", "ignore", "inherit"], detached: true });
  const stop = () => {
    // wrangler dev starts workerd as a child: stop the whole group.
    if (dev.pid !== undefined && dev.exitCode === null) {
      try {
        process.kill(-dev.pid, "SIGTERM");
      } catch {
        // already gone
      }
    }
    rmSync(state, { recursive: true, force: true });
  };
  // Interrupted (Ctrl-C, a timeout): stop the server too, since it runs in its own process group.
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      stop();
      process.exit(128 + (signal === "SIGINT" ? 2 : 15));
    });
  }
  try {
    for (let i = 0; ; i++) {
      if (dev.exitCode !== null) throw new Error("wrangler dev exited before it was ready");
      if (i >= 120) throw new Error("wrangler dev did not become ready in 60 s");
      try {
        if ((await fetch(`${base}${DISCOVERY_PATHS.health}`)).ok) break;
      } catch {
        // not listening yet
      }
      await new Promise((r) => setTimeout(r, 500));
    }
  } catch (e) {
    stop();
    throw e;
  }
  return { base, stop };
}
