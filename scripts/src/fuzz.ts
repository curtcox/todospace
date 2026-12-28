// Schemathesis against local mode (docs/checks.md, ^tools-fuzz): property-based requests from the
// published OpenAPI document, checked against it, on a fresh `wrangler dev` with throwaway state.
// Run before each release: `pnpm run fuzz`, with any Schemathesis options after `--`
// (for example `pnpm run fuzz -- --max-examples 500`). Needs Python 3.10 or later.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ASK_LIMITS, DISCOVERY_PATHS, ERRORS, LOCALDEV_SCHEME, createClient, type OperationName } from "@todospace/spec";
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

/**
 * The passes, side by side, each in an organization of its own: each operation alone, with chosen
 * values and with random ones, chains along the links (with stateful.toml's settings), and what stops the rest.
 */
const PASSES = [
  { phases: "examples,coverage", settings: null, goesOn: true },
  { phases: "fuzzing", settings: null, goesOn: true },
  { phases: "stateful", settings: join(ROOT, "scripts/fuzz/stateful.toml"), goesOn: true },
  { phases: "examples,coverage,fuzzing", settings: null, goesOn: false },
];

/** What leaves an organization without money, or deleted, so that the rest would only be refused: these have a pass of their own. */
const STOPS_THE_REST: readonly OperationName[] = ["set_budget", "stop_paying", "delete_organization", "restore_organization"];

/**
 * Operations that refuse, with validation_failed, what their schemas can't rule out: a pair of
 * values the wrong way round, a choice that the task does not give, a link that is no 256t CID. The rest must take whatever their schema allows (Schemathesis's own
 * list of statuses, without 422).
 */
const MAY_REFUSE = (["report_needed", "report_done", "finish_task", "edit_task", "add_note", "set_policy"] satisfies OperationName[])
  .map((op) => `[[operations]]\ninclude-operation-id = "${op}"\nchecks.positive_data_acceptance.expected-statuses = ["2xx", "3xx", "401", "403", "404", "409", "429", "5xx", "${String(ERRORS.validation_failed.status)}"]\n\n`)
  .join("");

/**
 * A pass's Schemathesis settings, written to .cache: every operation in an organization calls in
 * one the fuzz principal owns, or nearly all would be refused as not_a_member.
 */
function configFile(organization: string, settings: string | null, n: number): string {
  const file = join(dirname(venv), `fuzz-${n}.toml`);
  const pinned = `[parameters]\n"path.organization" = ${JSON.stringify(organization)}\n\n`;
  writeFileSync(file, pinned + MAY_REFUSE + (settings === null ? "" : readFileSync(settings, "utf8")));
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

/** One pass, its output kept until it ends so that passes do not mix. Answers its exit code. */
const runPass = (args: readonly string[]): Promise<number> =>
  new Promise((resolve, reject) => {
    const output: Buffer[] = [];
    // Schemathesis keeps its example database in its working directory: run it in .cache too.
    const child = spawn(st, args, { cwd: dirname(venv), stdio: ["ignore", "pipe", "pipe"] });
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk: Buffer) => output.push(chunk));
    child.once("error", reject);
    child.once("close", (code) => {
      process.stdout.write(Buffer.concat(output));
      resolve(code ?? 1);
    });
  });

ensureVenv();
const worker = await startLocalWorker();
let failed = true;
try {
  const extra = process.argv.slice(2).filter((a) => a !== "--");
  const owner = createClient({ baseUrl: worker.base, headers: { authorization: AUTHORIZATION } });
  const codes = await Promise.all(
    PASSES.map(async ({ phases, settings, goesOn }, n) => {
      const { id } = await owner.call("create_organization", { name: `Fuzz ${phases}` });
      return runPass(["--config-file", configFile(id, settings, n), "run", `${worker.base}${DISCOVERY_PATHS.openapi}`, "--url", worker.base, "-H", `Authorization: ${AUTHORIZATION}`, ...ST_OPTIONS, "--phases", phases, ...STOPS_THE_REST.flatMap((op) => [goesOn ? "--exclude-operation-id" : "--include-operation-id", op]), ...extra]);
    }),
  );
  failed = codes.some((code) => code !== 0);
} finally {
  worker.stop();
}
process.exit(failed ? 1 : 0);
