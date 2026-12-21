// `todospace instance check|render|schema`: instance files (PLAN §6.4) to Wrangler configs on disk.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { InvalidInstance, assertInstance, instanceJsonSchema, parseJsonc, renderWrangler, type Instance, type RenderPaths, type WranglerBase } from "@todospace/spec";
import type { Io } from "./io.ts";

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const WORKER = join(REPO_ROOT, "worker");
export const INSTANCE_SCHEMA_PATH = join(REPO_ROOT, "spec", "instance.schema.json");

function readInstance(file: string): Instance {
  let value: unknown;
  try {
    value = parseJsonc(readFileSync(file, "utf8"));
  } catch (e) {
    throw new Error(`can't read ${file}: ${e instanceof Error ? e.message : String(e)}`);
  }
  try {
    assertInstance(value);
  } catch (e) {
    if (e instanceof InvalidInstance) throw new Error(`${file} is not a valid instance file:\n${e.problems.map((p) => `  ${p.path} ${p.message}`).join("\n")}`);
    throw e;
  }
  return value;
}

function readBase(): WranglerBase {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- this repository's own wrangler.jsonc, which Wrangler checks
  return parseJsonc(readFileSync(join(WORKER, "wrangler.jsonc"), "utf8")) as WranglerBase;
}

/** The default build directory for an environment's rendered config. */
const defaultOut = (env: string) => join(REPO_ROOT, "build", "instances", env);

/** Render one environment to <out>/wrangler.jsonc, pointing into this checkout; returns that path. */
function renderToDir(file: string, env: string, out = defaultOut(env)): string {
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
function options(argv: string[], names: string[]): { opts: Record<string, string>; rest: string[] } {
  const opts: Record<string, string> = {};
  const rest: string[] = [];
  const queue = [...argv];
  for (let a = queue.shift(); a !== undefined; a = queue.shift()) {
    const m = /^--([\w-]+)(?:=(.*))?$/s.exec(a);
    const name = m?.[1];
    if (name !== undefined && names.includes(name)) {
      const v = m?.[2] ?? queue.shift();
      if (v === undefined) throw new Error(`--${name} needs a value`);
      opts[name] = v;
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
