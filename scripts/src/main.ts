// Repository checks (docs/checks.md). `pnpm run check:repo` runs them all; name some to run those.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { closedSetLint } from "./closed-sets.ts";
import { contract } from "./contract.ts";
import { deadRefs } from "./dead-refs.ts";
import { dup } from "./dup.ts";
import { limits } from "./limits.ts";
import { prices } from "./prices.ts";
import { pythonSdk } from "./python-sdk.ts";
import { ratchet } from "./ratchet.ts";
import { readRepo, type Repo } from "./repo.ts";
import { sqlSets } from "./sql-sets.ts";

/** Each check returns its problems; none means it passed. */
const CHECKS: Record<string, (repo: Repo) => string[] | Promise<string[]>> = {
  "dead-refs": deadRefs,
  dup,
  "closed-sets": closedSetLint,
  "sql-sets": sqlSets,
  limits,
  contract,
  prices,
  "python-sdk": pythonSdk,
  ratchet,
};

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const asked = process.argv.slice(2);
const unknown = asked.filter((name) => !Object.hasOwn(CHECKS, name));
if (unknown.length > 0) {
  console.error(`unknown check: ${unknown.join(", ")} (known: ${Object.keys(CHECKS).join(", ")})`);
  process.exit(2);
}
const repo = readRepo(root);
let failed = false;
for (const [name, check] of Object.entries(CHECKS)) {
  if (asked.length > 0 && !asked.includes(name)) continue;
  const problems = await check(repo);
  failed ||= problems.length > 0;
  console.log(problems.length === 0 ? `${name}: ok` : `${name}:\n${problems.map((p) => `  ${p}`).join("\n")}`);
}
process.exit(failed ? 1 : 0);
