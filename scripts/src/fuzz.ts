// Schemathesis against local mode (docs/checks.md, ^tools-fuzz): property-based requests from the
// published OpenAPI document, checked against it, on a fresh `wrangler dev` with throwaway state.
// Run before each release: `pnpm run fuzz`, with any Schemathesis options after `--`
// (for example `pnpm run fuzz -- --max-examples 500`). Needs Python 3.10 or later.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ASK_LIMITS, DISCOVERY_PATHS, LOCALDEV_SCHEME, createClient } from "@todospace/spec";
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

/** Who the fuzz calls as. */
const PRINCIPAL = "fuzz";
const AUTHORIZATION = `${LOCALDEV_SCHEME} ${PRINCIPAL}`;

/** The passes, in order: each operation alone, then chains along the links (with stateful.toml's settings). */
const PASSES = [
  { phases: "examples,coverage,fuzzing", settings: null },
  { phases: "stateful", settings: join(ROOT, "scripts/fuzz/stateful.toml") },
];

/**
 * A pass's Schemathesis settings, written to .cache: every operation in an organization calls in
 * one the fuzz principal owns, or nearly all would be refused as not_a_member.
 */
function configFile(organization: string, settings: string | null, n: number): string {
  const file = join(dirname(venv), `fuzz-${n}.toml`);
  const pinned = `[parameters]\n"path.organization" = ${JSON.stringify(organization)}\n\n`;
  writeFileSync(file, pinned + (settings === null ? "" : readFileSync(settings, "utf8")));
  return file;
}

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
  const owner = createClient({ baseUrl: worker.base, headers: { authorization: AUTHORIZATION } });
  const { id } = await owner.call("create_organization", { name: "Fuzz" });
  // Schemathesis keeps its example database in its working directory: run it in .cache too.
  for (const [n, pass] of PASSES.entries()) {
    const config = configFile(id, pass.settings, n);
    const r = spawnSync(st, ["--config-file", config, "run", `${worker.base}${DISCOVERY_PATHS.openapi}`, "--url", worker.base, "-H", `Authorization: ${AUTHORIZATION}`, ...ST_OPTIONS, "--phases", pass.phases, ...extra], { stdio: "inherit", cwd: dirname(venv) });
    status = r.status ?? 1;
    if (status !== 0) break;
  }
} finally {
  worker.stop();
}
process.exit(status);
