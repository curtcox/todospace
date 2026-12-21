// ^tools-dup: a value written as the same literal in more than one source file is a second copy
// that can drift (docs/checks.md: it flagged ^wire, ^scope-attrs and ^environments). A new repeat
// fails; one that is fine is listed in scripts/accepted-repeats.json with its reason.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ERROR_CODES, isRecord } from "@todospace/spec";
import type { Repo } from "./repo.ts";
import { loadSources, scanLiterals, type Literal } from "./literals.ts";

export const ACCEPTED_FILE = "scripts/accepted-repeats.json";

/** Shorter strings are words ("id", "local") that coincide; closed-set values among them are ^tools-closed-set-lint's. */
export const MIN_LENGTH = 6;

/**
 * Values whose repeats are their intended use: error codes are named at each throw (and typed
 * there), and type names are the JSON Schema and typeof vocabulary.
 */
const EXEMPT = new Set<string>([
  ...ERROR_CODES,
  ...["string", "number", "integer", "boolean", "object", "array", "null", "bigint", "symbol", "undefined", "function"],
]);

export interface Accepted {
  strings: Record<string, string>;
  regexes: Record<string, string>;
}

export type Repeats = Map<string, { kind: Literal["kind"]; value: string; at: string[] }>;

/** Untyped literals that appear in two or more files, keyed by kind and value. */
export function repeats(literals: Pick<Literal, "file" | "line" | "kind" | "value" | "typed">[]): Repeats {
  const all: Repeats = new Map();
  for (const l of literals) {
    if (l.typed || EXEMPT.has(l.value) || (l.kind === "string" && l.value.length < MIN_LENGTH)) continue;
    const key = `${l.kind}:${l.value}`;
    const entry = all.get(key) ?? { kind: l.kind, value: l.value, at: [] };
    entry.at.push(`${l.file}:${l.line}`);
    all.set(key, entry);
  }
  const files = (at: string[]) => new Set(at.map((a) => a.replace(/:\d+$/, ""))).size;
  return new Map([...all].filter(([, r]) => files(r.at) > 1));
}

export function compare(found: Repeats, accepted: Accepted): string[] {
  const problems: string[] = [];
  const listed = (kind: Literal["kind"]) => (kind === "string" ? accepted.strings : accepted.regexes);
  const show = (kind: Literal["kind"], value: string) => (kind === "string" ? JSON.stringify(value) : value);
  for (const r of found.values())
    if (!(r.value in listed(r.kind)))
      problems.push(
        `${show(r.kind, r.value)} is written in ${r.at.join(", ")}: name it once and import it, or list it in ${ACCEPTED_FILE} with the reason`,
      );
  for (const kind of ["string", "regex"] as const)
    for (const value of Object.keys(listed(kind)))
      if (!found.has(`${kind}:${value}`)) problems.push(`${show(kind, value)} is no longer repeated: drop it from ${ACCEPTED_FILE}`);
  return problems;
}

export function readAccepted(root: string): Accepted {
  const raw: unknown = JSON.parse(readFileSync(join(root, ACCEPTED_FILE), "utf8"));
  const section = (key: string): Record<string, string> => {
    const v = isRecord(raw) ? raw[key] : undefined;
    if (!isRecord(v)) throw new Error(`${ACCEPTED_FILE}: expected an object at ${key}`);
    return Object.fromEntries(Object.entries(v).map(([k, why]) => [k, typeof why === "string" && why !== "" ? why : `${k}: give a reason`]));
  };
  return { strings: section("strings"), regexes: section("regexes") };
}

export function dup(repo: Repo): string[] {
  return compare(repeats(scanLiterals(loadSources(repo.root))), readAccepted(repo.root));
}
