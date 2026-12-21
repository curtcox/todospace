// `todospace instance check|render|schema`: instance files (PLAN §6.4) to Wrangler configs on disk.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { instanceJsonSchema, renderWrangler, validateInstance, type Instance, type RenderPaths, type WranglerBase } from "@todospace/spec";
import type { Io } from "./io.ts";

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const WORKER = join(REPO_ROOT, "worker");
export const INSTANCE_SCHEMA_PATH = join(REPO_ROOT, "spec", "instance.schema.json");

/** Parse JSON with // and /* comments and trailing commas (wrangler.jsonc), leaving strings alone. */
export function parseJsonc(text: string): unknown {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j;
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (c === "/" && text[i + 1] === "*") {
      i = text.indexOf("*/", i + 2) + 1;
      if (i === 0) break;
    } else out += c;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
}

export function readInstance(file: string): Instance {
  let value: unknown;
  try {
    value = parseJsonc(readFileSync(file, "utf8"));
  } catch (e) {
    throw new Error(`can't read ${file}: ${(e as Error).message}`);
  }
  const problems = validateInstance(value);
  if (problems.length) throw new Error(`${file} is not a valid instance file:\n${problems.map((p) => `  ${p.path} ${p.message}`).join("\n")}`);
  return value as Instance;
}

export function readBase(): WranglerBase {
  return parseJsonc(readFileSync(join(WORKER, "wrangler.jsonc"), "utf8")) as WranglerBase;
}

/** The default build directory for an environment's rendered config. */
export const defaultOut = (env: string) => join(REPO_ROOT, "build", "instances", env);

/** Render one environment to <out>/wrangler.jsonc, pointing into this checkout; returns that path. */
export function renderToDir(file: string, env: string, out = defaultOut(env)): string {
  const instance = readInstance(file);
  const dir = resolve(out);
  const rel = (p: string) => relative(dir, p) || ".";
  const paths: RenderPaths = { main: rel(join(WORKER, "src/index.ts")), migrations: rel(join(WORKER, "migrations")), assets: rel(join(WORKER, "public")) };
  const config = renderWrangler(instance, env, readBase(), paths);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "wrangler.jsonc");
  writeFileSync(path, `// Rendered from ${basename(file)} (environment ${env}) by \`todospace instance render\`.\n// Don't edit it: change the instance file and render again.\n${JSON.stringify(config, null, 2)}\n`);
  return path;
}

/** The text of spec/instance.schema.json. */
export const instanceSchemaText = () => `${JSON.stringify(instanceJsonSchema(), null, 2)}\n`;

/** Pull `--name value` options out of argv; the rest are positional. */
export function options(argv: string[], names: string[]): { opts: Record<string, string>; rest: string[] } {
  const opts: Record<string, string> = {};
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const m = /^--([\w-]+)(?:=(.*))?$/s.exec(a);
    if (m && names.includes(m[1]!)) {
      const v = m[2] ?? argv[++i];
      if (v === undefined) throw new Error(`--${m[1]} needs a value`);
      opts[m[1]!] = v;
    } else rest.push(a);
  }
  return { opts, rest };
}

const USAGE = [
  "usage: todospace instance check <file>",
  "       todospace instance render <file> --env <name> [--out <dir>]",
  "       todospace instance schema [--write]",
];

export function instanceCommand(argv: string[], io: Io): number {
  const [sub, ...rest] = argv;
  if (sub === "schema") {
    if (rest[0] === "--write") {
      writeFileSync(INSTANCE_SCHEMA_PATH, instanceSchemaText());
      io.out(INSTANCE_SCHEMA_PATH);
    } else io.out(instanceSchemaText().trimEnd());
    return 0;
  }
  const { opts, rest: files } = options(rest, ["env", "out"]);
  const file = files[0];
  if ((sub !== "check" && sub !== "render") || !file || files.length > 1) {
    for (const l of USAGE) io.err(l);
    return 2;
  }
  const instance = readInstance(file);
  if (sub === "check") {
    io.out(`${file}: ${Object.keys(instance.environments).join(", ")}`);
    return 0;
  }
  if (!opts.env) throw new Error("--env is required");
  io.out(renderToDir(file, opts.env, opts.out));
  return 0;
}
