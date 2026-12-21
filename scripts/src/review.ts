// What changed in the reviewed exceptions since the last release (docs/release.md): the ratchet's
// counts, accepted repeats and coincidences, suppression comments added, and the configuration
// that draws module boundaries. It reports; the owner decides whether each change still holds.
// `pnpm run release:review [ref]`: since that ref, or the latest release-* tag, or the first commit.
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isRecord } from "@todospace/spec";
import { SUPPRESSION } from "./ratchet.ts";

/** Where module boundaries and their exceptions are declared. */
export const BOUNDARY_FILES = [".dependency-cruiser.cjs", "eslint.config.mjs", "scripts/eslint/rules.mjs", "scripts/src/dead-refs.ts"];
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

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
const jsonAt = (ref: string, path: string): unknown => {
  try {
    return JSON.parse(git("show", `${ref}:${path}`));
  } catch {
    return {}; // not there yet at that ref
  }
};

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
}
