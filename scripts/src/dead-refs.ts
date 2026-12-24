// ^tools-dead-refs: every path the ESLint, dependency-cruiser and Wrangler configs name still
// matches something. A rule scoped to a folder that moved checks nothing and says nothing
// (docs/checks.md: it would have flagged ^ui-fetch-rule). The same goes for what people and agents
// read (^stale-names): the files that instructions and code comments name, and the code names in
// the instructions.
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { pathToFileURL } from "node:url";
import { isRecord, parseJsonc } from "@todospace/spec";
import { minimatch } from "minimatch";
import type { Repo } from "./repo.ts";

/**
 * Folders a config names before they exist, each with the task that creates it. The exemption
 * lasts while that task is open, and the check fails once the folder appears, so it can't go stale.
 */
const PLANNED: Record<string, string> = {};

/** Keys in worker/wrangler.jsonc whose values are paths, relative to worker/. */
const WRANGLER_PATH_KEYS = new Set(["$schema", "main", "directory", "migrations_dir"]);

export interface Ref {
  /** Where the reference is written, e.g. eslint.config.mjs[3].files. */
  where: string;
  text: string;
  /** Does the reference cover this repository-relative path? */
  test: (path: string) => boolean;
  /** The fixed folder or file the reference sits in, when it has one. */
  base?: string;
}

const GLOB_CHARS = /[*?{}[\]!]/;

export function globRef(where: string, pattern: string): Ref {
  const segments = pattern.replace(/^(\*\*\/)+/, "").split("/");
  const fixed = segments.slice(0, Math.max(0, segments.findIndex((s) => GLOB_CHARS.test(s))));
  return {
    where,
    text: pattern,
    test: (path) => minimatch(path, pattern, { dot: true }),
    base: GLOB_CHARS.test(pattern) ? fixed.join("/") : pattern,
  };
}

export function regexRef(where: string, source: string): Ref {
  const re = new RegExp(source);
  // An installed package, wherever pnpm puts it: it links every one here.
  const installed = /^node_modules\/([\w@/-]+?)\/?$/.exec(source)?.[1];
  return { where, text: `/${source}/`, test: (path) => re.test(path), ...(installed === undefined ? {} : { base: `node_modules/.pnpm/node_modules/${installed}` }) };
}

export function pathRef(where: string, path: string): Ref {
  const p = posix.normalize(path).replace(/\/$/, "");
  return { where, text: path, test: (f) => f === p || f.startsWith(`${p}/`), base: p };
}

type RepoView = Pick<Repo, "files" | "isIgnored" | "exists" | "openTasks">;

export function findDeadRefs(refs: Ref[], repo: RepoView, planned: Record<string, string> = PLANNED): string[] {
  const problems: string[] = [];
  const under = (path: string | undefined, dir: string) => path !== undefined && (path === dir || path.startsWith(`${dir}/`));
  for (const [dir, anchor] of Object.entries(planned)) {
    if (repo.files.some((f) => under(f, dir))) problems.push(`${dir} exists now: drop it from PLANNED in scripts/src/dead-refs.ts`);
    else if (!repo.openTasks.has(anchor)) problems.push(`${dir} is planned for ^${anchor}, which is not an open task in TASKS.md`);
  }
  for (const ref of refs) {
    if (repo.files.some(ref.test)) continue;
    if (Object.keys(planned).some((dir) => ref.test(`${dir}/x.ts`) || under(ref.base, dir))) continue;
    // Ignored paths are build output, which a check may run before, or installs, which it never
    // does: CI and `pnpm check` both install first, so an install path must be there.
    if (ref.base !== undefined && ref.base !== "" && repo.isIgnored(ref.base)) {
      if (!ref.base.split("/").includes("node_modules") || repo.exists(ref.base)) continue;
      problems.push(`${ref.where}: ${ref.text} is not installed`);
      continue;
    }
    problems.push(`${ref.where}: ${ref.text} matches no file`);
  }
  return problems;
}

/** Strings in rule options that name a repository path, like an owning module. */
function optionPaths(value: unknown, topLevel: Set<string>): string[] {
  if (typeof value === "string") {
    const first = value.split("/")[0] ?? "";
    return value.includes("/") && !/\s/.test(value) && topLevel.has(first) ? [value] : [];
  }
  if (Array.isArray(value)) return value.flatMap((v) => optionPaths(v, topLevel));
  if (isRecord(value)) return Object.values(value).flatMap((v) => optionPaths(v, topLevel));
  return [];
}

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.flatMap(strings) : typeof value === "string" ? [value] : [];

async function eslintRefs(root: string, topLevel: Set<string>): Promise<Ref[]> {
  const mod: unknown = await import(pathToFileURL(join(root, "eslint.config.mjs")).href);
  const config = isRecord(mod) ? mod.default : undefined;
  if (!Array.isArray(config)) throw new Error("eslint.config.mjs: expected a default export array");
  return config.flatMap((c: unknown, i) => {
    if (!isRecord(c)) return [];
    const at = `eslint.config.mjs[${i}]`;
    return [
      ...strings(c.files).map((p) => globRef(`${at}.files`, p)),
      ...strings(c.ignores).map((p) => globRef(`${at}.ignores`, p)),
      ...(isRecord(c.rules)
        ? Object.entries(c.rules).flatMap(([rule, v]) => optionPaths(v, topLevel).map((p) => pathRef(`${at}.rules.${rule}`, p)))
        : []),
    ];
  });
}

function depcruiseRefs(root: string): Ref[] {
  const file = ".dependency-cruiser.cjs";
  const config: unknown = createRequire(join(root, "package.json"))(join(root, file));
  if (!isRecord(config)) throw new Error(`${file}: expected an object`);
  const refs: Ref[] = [];
  (Array.isArray(config.forbidden) ? config.forbidden : []).forEach((rule: unknown, i) => {
    if (!isRecord(rule)) return;
    const name = typeof rule.name === "string" ? rule.name : String(i);
    for (const side of ["from", "to"] as const) {
      const ends = rule[side];
      if (!isRecord(ends)) continue;
      for (const key of ["path", "pathNot"] as const)
        for (const source of strings(ends[key])) refs.push(regexRef(`${file} ${name}.${side}.${key}`, source));
    }
  });
  const options = isRecord(config.options) ? config.options : {};
  const tsConfig = isRecord(options.tsConfig) ? options.tsConfig.fileName : undefined;
  if (typeof tsConfig === "string") refs.push(pathRef(`${file} options.tsConfig.fileName`, tsConfig));
  return refs;
}

function wranglerRefs(root: string): Ref[] {
  const file = "worker/wrangler.jsonc";
  const refs: Ref[] = [];
  const walk = (value: unknown, at: string) => {
    if (Array.isArray(value)) value.forEach((v: unknown, i) => walk(v, `${at}[${i}]`));
    else if (isRecord(value))
      for (const [k, v] of Object.entries(value)) {
        const here = at === "" ? k : `${at}.${k}`;
        if (WRANGLER_PATH_KEYS.has(k) && typeof v === "string") refs.push(pathRef(`${file} ${here}`, posix.join("worker", v)));
        else walk(v, here);
      }
  };
  walk(parseJsonc(readFileSync(join(root, file), "utf8")), "");
  return refs;
}

/** What describes the repository as it is now. TASKS.md, PLAN.md and docs/checks.md also tell its history. */
const INSTRUCTIONS = ["AGENTS.md", "README.md", "docs/release.md"];
/** Code whose comments name files; the tests and planted faults left out make up paths. */
const CODE = /^(?!scripts\/test\/|scripts\/src\/probes\.ts$|cli\/test\/generic\.test\.ts$)(?:.*\/)?[\w.-]+\.(?:tsx?|mjs|cjs|sql|jsonc)$/;

/** The files a text names by their path from the root: a top-level folder, then a name with an extension. */
export function pathsNamed(where: string, text: string, folders: readonly string[]): Ref[] {
  const named = new RegExp(`(?<![\\w./@-])(?:${folders.join("|")})/[\\w./-]*\\w\\.(?:tsx?|mjs|cjs|sql|jsonc?|toml|md)\\b`, "g");
  return [...new Set(text.match(named))].map((p) => pathRef(where, p));
}

/** Names in code marks that look like code (camelCase, PascalCase, UPPER_CASE) but that no code has. */
export function namesGone(where: string, text: string, code: string): string[] {
  const marked = [...text.matchAll(/`([a-z]+(?:[A-Z]\w*)+|(?:[A-Z][a-z0-9]+){2,}|[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)\b[^`]*`/g)].map((m) => m[1] ?? "");
  const words = new Set(code.match(/\w+/g));
  return [...new Set(marked)].filter((n) => !words.has(n)).map((n) => `${where}: no code has \`${n}\``);
}

export async function deadRefs(repo: Repo): Promise<string[]> {
  const topLevel = new Set(repo.files.map((f) => f.split("/")[0] ?? ""));
  const refs = [...(await eslintRefs(repo.root, topLevel)), ...depcruiseRefs(repo.root), ...wranglerRefs(repo.root)];
  const read = (f: string) => readFileSync(join(repo.root, f), "utf8");
  const code = repo.files.filter((f) => CODE.test(f) && repo.exists(f)).map((f) => ({ f, text: read(f) }));
  const instructions = INSTRUCTIONS.map((f) => ({ f, text: read(f) }));
  const folders = [...topLevel].filter((d) => repo.files.some((f) => f.startsWith(`${d}/`)) && !d.startsWith("."));
  const named = [...instructions, ...code].flatMap(({ f, text }) => pathsNamed(f, text, folders));
  const everything = code.map((c) => c.text).join("\n");
  return [...findDeadRefs([...refs, ...named], repo), ...instructions.flatMap(({ f, text }) => namesGone(f, text, everything))];
}
