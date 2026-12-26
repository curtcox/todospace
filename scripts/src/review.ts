// What changed in the reviewed exceptions since the last release (docs/release.md): the ratchet's
// counts, accepted repeats and coincidences, suppression comments added, and the configuration
// that draws module boundaries; and what can be counted of the inside of modules, which no check
// judges: who writes each table, what most modules call, what changes most. It reports; the owner decides whether each change still holds.
// `pnpm run release:review [ref]`: since that ref, or the latest release-* tag, or the first commit.
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isRecord } from "@todospace/spec";
import { SUPPRESSION } from "./ratchet.ts";

/** Where module boundaries and their exceptions are declared. */
export const BOUNDARY_FILES = [".dependency-cruiser.cjs", "eslint.config.mjs", "scripts/eslint/rules.mjs", "scripts/eslint/tables.mjs", "scripts/src/dead-refs.ts"];
const RATCHET = "scripts/ratchet.json";
const ACCEPTED = "scripts/accepted.json";
const SOURCES = ["*.ts", "*.tsx", "*.mjs", "*.cjs"];

/** Flattened entries of a JSON object, as "a.b.c" → value, so two versions can be compared entry by entry. */
export function entries(value: unknown, prefix = ""): Map<string, string> {
  const out = new Map<string, string>();
  if (isRecord(value)) for (const [k, v] of Object.entries(value)) for (const [kk, vv] of entries(v, prefix ? `${prefix}.${k}` : k)) out.set(kk, vv);
  else out.set(prefix, JSON.stringify(value));
  return out;
}

/** What differs between two versions of a JSON file, one line per entry. */
export function jsonChanges(before: unknown, after: unknown): string[] {
  const a = entries(before);
  const b = entries(after);
  const lines: string[] = [];
  for (const [k, v] of b) if (!a.has(k)) lines.push(`+ ${k}: ${v}`);
  else if (a.get(k) !== v) lines.push(`~ ${k}: ${a.get(k) ?? ""} → ${v}`);
  for (const [k, v] of a) if (!b.has(k)) lines.push(`- ${k}: ${v}`);
  return lines;
}

/** Suppression comments a unified diff (-U0) adds, as "file: line". */
export function suppressionsAdded(diff: string): string[] {
  let file = "";
  const added: string[] = [];
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++ ")) file = line.slice(4).replace(/^b\//, "");
    else if (line.startsWith("+") && SUPPRESSION.test(line)) added.push(`${file}: ${line.slice(1).trim()}`);
  }
  return added;
}

/** The tables some source writes in SQL. */
export const tablesWritten = (source: string): Set<string> =>
  new Set([...source.matchAll(/\b(?:INSERT (?:OR \w+ )?INTO|REPLACE INTO|UPDATE|DELETE FROM)\s+([a-z_]+)\b(?!\s*\.)/g)].map((m) => m[1] ?? ""));

/** Each table, and the modules that write it. */
export function writers(sources: ReadonlyMap<string, string>): Map<string, string[]> {
  const found = new Map<string, string[]>();
  for (const [file, text] of [...sources].sort(([a], [b]) => (a < b ? -1 : 1))) for (const table of tablesWritten(text)) found.set(table, [...(found.get(table) ?? []), file]);
  return found;
}

/** Tables that other modules write than did, and those that several do. */
export function writerChanges(before: Map<string, string[]>, after: Map<string, string[]>): string[] {
  return [...after].sort(([a], [b]) => (a < b ? -1 : 1)).flatMap(([table, files]) => {
    const was = before.get(table);
    const added = files.filter((f) => was?.includes(f) !== true);
    const gone = (was ?? []).filter((f) => !files.includes(f));
    if (files.length < 2 && (was === undefined || (added.length === 0 && gone.length === 0))) return [];
    const changed = was === undefined ? ["a new table"] : [...added.map((f) => `+ ${f}`), ...gone.map((f) => `- ${f}`)];
    return [`${table}: ${files.join(", ")}${changed.length > 0 ? ` (${changed.join(", ")})` : ""}`];
  });
}

/** Functions other modules of a folder import most: those a caller may have to remember. */
export function mostImported(sources: ReadonlyMap<string, string>, least = 4): Map<string, number> {
  const counts = new Map<string, number>();
  for (const text of sources.values())
    for (const [, names = "", from = ""] of text.matchAll(/^import \{([^}]*)\} from "\.\/([\w-]+\.ts)";/gm))
      for (const name of names.split(",").map((n) => n.trim())) if (/^[a-z]/.test(name) && !name.startsWith("type ")) counts.set(`${from} ${name}`, (counts.get(`${from} ${name}`) ?? 0) + 1);
  return new Map([...counts].filter(([, n]) => n >= least).sort(([a, n], [b, m]) => m - n || (a < b ? -1 : 1)));
}

/** The files a log names most, with how many commits changed each. */
export function often(log: string, shown = 10): string[] {
  const counts = new Map<string, number>();
  for (const file of log.split("\n").filter(Boolean)) counts.set(file, (counts.get(file) ?? 0) + 1);
  return [...counts].sort(([a, n], [b, m]) => m - n || (a < b ? -1 : 1)).slice(0, shown).map(([file, n]) => `${file}: ${String(n)} commit${n === 1 ? "" : "s"}`);
}

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
// The first release is compared with the first commit, so a diff can be the whole repository: far over Node's 1 MiB.
const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 2 ** 28 });
const jsonAt = (ref: string, path: string): unknown => {
  try {
    return JSON.parse(git("show", `${ref}:${path}`));
  } catch {
    return {}; // not there yet at that ref
  }
};

/** The Worker's sources at a commit, but for the migrations. */
function workerAt(ref: string): Map<string, string> {
  const files = git("ls-tree", "-r", "--name-only", ref, "--", "worker/src").split("\n").filter((f) => f.endsWith(".ts") && f !== "worker/src/org/schema.ts");
  return new Map(files.map((f) => [f, git("show", `${ref}:${f}`)]));
}

function since(): { ref: string; label: string } {
  const asked = process.argv[2];
  if (asked !== undefined) return { ref: asked, label: asked };
  const tag = git("tag", "--list", "release-*", "--sort=-creatordate").split("\n")[0]?.trim();
  if (tag) return { ref: tag, label: `the last release, ${tag}` };
  const first = git("rev-list", "--max-parents=0", "HEAD").split("\n")[0]?.trim() ?? "";
  return { ref: first, label: `the first commit (no release-* tag yet)` };
}

if (import.meta.url === `file://${process.argv[1] ?? ""}`) {
  const { ref, label } = since();
  const section = (title: string, lines: string[]) => console.log(`\n## ${title}\n${lines.length ? lines.join("\n") : "(no change)"}`);
  console.log(`# Reviewed exceptions since ${label}`);
  section(`Ratchet (${RATCHET})`, jsonChanges(jsonAt(ref, RATCHET), jsonAt("HEAD", RATCHET)));
  section(`Accepted repeats and coincidences (${ACCEPTED})`, jsonChanges(jsonAt(ref, ACCEPTED), jsonAt("HEAD", ACCEPTED)));
  section("Suppression comments added", suppressionsAdded(git("diff", "-U0", ref, "HEAD", "--", ...SOURCES)));
  section("Boundary configuration", git("diff", "--stat", ref, "HEAD", "--", ...BOUNDARY_FILES).trimEnd().split("\n").filter(Boolean));
  const diff = git("diff", ref, "HEAD", "--", ...BOUNDARY_FILES).trim();
  if (diff) console.log(`\n${diff}`);

  console.log(`\n# Inside the Worker's modules`);
  const [before, after] = [workerAt(ref), workerAt("HEAD")];
  section("Tables that several modules write, or others than did", writerChanges(writers(before), writers(after)));
  const org = (all: Map<string, string>) => new Map([...all].filter(([f]) => f.startsWith("worker/src/org/")));
  const was = mostImported(org(before), 1);
  section("Functions most modules of worker/src/org call, which a new caller may have to remember", [...mostImported(org(after))].map(([name, n]) => `${name}: ${String(n)} modules (${String(was.get(name) ?? 0)} before)`));
  section("Files changed most often: does one new case need edits in several of them?", often(git("log", "--format=", "--name-only", `${ref}..HEAD`, "--", "spec/src", "worker/src", "cli/src", "ui/src")));
}
