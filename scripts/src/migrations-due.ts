// Says whether the database must be migrated before a commit is deployed: whether worker/migrations differs
// from the commit last deployed. CI runs it before the job `migrate` (.github/workflows/ci.yml, docs/deploying.md),
// since the token that deploys the Worker may not ask the database. When it can't tell, the answer is yes, and a person looks.
//   GITHUB_TOKEN=… node --experimental-strip-types scripts/src/migrations-due.ts <environment>
// It needs nothing installed.
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const MIGRATIONS = "worker/migrations";

/** Ask GitHub's API for a path of the repository's. */
export type Ask = (path: string) => Promise<unknown>;

/** The objects of a list, or none when the answer is no list. */
const objects = (answer: unknown): object[] => (Array.isArray(answer) ? answer.filter((o: unknown): o is object => typeof o === "object" && o !== null) : []);

/** The commit of the newest deployment that succeeded, or null. An older one that did stays listed as a success. */
export async function lastDeployed(ask: Ask, environment: string): Promise<string | null> {
  for (const deployment of objects(await ask(`deployments?environment=${encodeURIComponent(environment)}&per_page=30`))) {
    if (!("id" in deployment && "sha" in deployment) || typeof deployment.id !== "number" || typeof deployment.sha !== "string") continue;
    const statuses = objects(await ask(`deployments/${String(deployment.id)}/statuses?per_page=100`));
    if (statuses.some((status) => "state" in status && status.state === "success")) return deployment.sha;
  }
  return null;
}

/** What must be looked at before this commit is deployed: the migrations that differ, or why that is not known. */
export async function due(deployed: () => Promise<string | null>, changed: (since: string) => string[]): Promise<string[]> {
  try {
    const since = await deployed();
    return since === null ? ["no earlier deployment is known"] : changed(since);
  } catch (e) {
    return [`the last deployment could not be compared: ${e instanceof Error ? e.message : String(e)}`];
  }
}

const git = (...of: string[]) => execFileSync("git", of, { encoding: "utf8" }).trim();

/** The migrations that differ between a commit, fetched if need be, and the one checked out. */
function changedSince(commit: string): string[] {
  git("fetch", "-q", "--depth", "1", "origin", commit);
  return git("diff", "--name-only", commit, "HEAD", "--", MIGRATIONS).split("\n").filter(Boolean);
}

async function main(environment: string): Promise<void> {
  const { GITHUB_API_URL = "", GITHUB_REPOSITORY = "", GITHUB_TOKEN = "", GITHUB_OUTPUT, GITHUB_STEP_SUMMARY } = process.env;
  const ask: Ask = async (path) => {
    const r = await fetch(`${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/${path}`, { headers: { authorization: `Bearer ${GITHUB_TOKEN}`, accept: "application/vnd.github+json" } });
    if (!r.ok) throw new Error(`GitHub answered ${String(r.status)}`);
    return r.json();
  };
  const found = await due(() => lastDeployed(ask, environment), changedSince);
  const says = found.length ? `The database must be migrated first, which waits for approval:\n\n${found.map((f) => `- ${f}`).join("\n")}` : "The database is as the last deployment left it.";
  console.log(says);
  if (GITHUB_STEP_SUMMARY) appendFileSync(GITHUB_STEP_SUMMARY, `${says}\n`);
  if (GITHUB_OUTPUT) appendFileSync(GITHUB_OUTPUT, `due=${String(found.length > 0)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv[2] ?? "production");
