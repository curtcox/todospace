// Schemathesis against local mode (docs/checks.md, ^tools-fuzz): property-based requests from the
// published OpenAPI document, checked against it, on a fresh `wrangler dev` with throwaway state.
// Run before each release: `pnpm run fuzz`, with any Schemathesis options after `--`
// (for example `pnpm run fuzz -- --max-examples 500`). Needs Python 3.10 or later.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ASK_LIMITS, DISCOVERY_PATHS, LOCALDEV_SCHEME } from "@todospace/spec";
import { ROOT, run, startLocalWorker } from "./local-worker.ts";

const requirements = join(ROOT, "scripts/fuzz/requirements.txt");
const venv = join(ROOT, ".cache/fuzz-venv");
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
  { phases: "stateful", config: ["--config-file", join(ROOT, "scripts/fuzz/stateful.toml")] },
];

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

ensureVenv();
const worker = await startLocalWorker();
let status = 1;
try {
  const extra = process.argv.slice(2).filter((a) => a !== "--");
  // Two passes: each operation alone, then chains of calls along the OpenAPI links, with its own
  // settings (stateful.toml). Schemathesis keeps its example database in its working directory:
  // run it in .cache too.
  for (const pass of PASSES) {
    const r = spawnSync(st, [...pass.config, "run", `${worker.base}${DISCOVERY_PATHS.openapi}`, "--url", worker.base, "-H", `Authorization: ${LOCALDEV_SCHEME} fuzz`, ...ST_OPTIONS, "--phases", pass.phases, ...extra], { stdio: "inherit", cwd: dirname(venv) });
    status = r.status ?? 1;
    if (status !== 0) break;
  }
} finally {
  worker.stop();
}
process.exit(status);
