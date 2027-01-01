// Deploys one environment of an instance file (PLAN §6.4): builds the website, renders the
// Wrangler config, applies the D1 migrations, then uploads the Worker.
//   pnpm run deploy <instance file> <environment> [--dry-run | --only database | --only worker]
// `--only` does one half, so that each can have a token that can't do the other.
// CI runs it for every commit on main that passes the tests (.github/workflows/ci.yml, docs/deploying.md).
// Only what is committed is deployed, and the version is tagged with the commit.
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { ROOT, run } from "./local-worker.ts";

const args = process.argv.slice(2).filter((a) => a !== "--");
const dryRun = args.includes("--dry-run");
const at = args.indexOf("--only");
const only = at < 0 ? undefined : args[at + 1];
const [file, env, ...more] = args.filter((a, i) => a !== "--dry-run" && (at < 0 || (i !== at && i !== at + 1)));
if (!file || !env || more.length > 0 || (at >= 0 && (dryRun || (only !== "database" && only !== "worker")))) {
  console.error("usage: pnpm run deploy <instance file> <environment> [--dry-run | --only database | --only worker]");
  process.exit(2);
}

const git = (...of: string[]) => execFileSync("git", of, { cwd: ROOT, encoding: "utf8" }).trim();
if (!dryRun && git("status", "--porcelain") !== "") {
  console.error("There are uncommitted changes: commit them first, so that what is deployed can be found again.");
  process.exit(1);
}
const commit = git("rev-parse", "HEAD");

const out = join(ROOT, "build", "instances", env);
const config = join(out, "wrangler.jsonc");
const wrangler = (...of: string[]) => run("pnpm", ["--filter", "@todospace/worker", "exec", "wrangler", ...of, "--config", config]);

if (only !== "database") run("pnpm", ["--filter", "@todospace/ui", "build"]);
run("pnpm", ["todospace", "instance", "render", resolve(file), "--env", env, "--out", out]);
if (dryRun) {
  wrangler("deploy", "--dry-run");
} else {
  // The schema first: until the upload the Worker there now runs with it, so a migration may take away only what no deployed version uses.
  if (only !== "worker") wrangler("d1", "migrations", "apply", "DB", "--remote");
  if (only !== "database") wrangler("deploy", "--tag", commit.slice(0, 12), "--message", `commit ${commit}`);
}
