// `todospace instance check|render|schema`: instance files (PLAN §6.4) to Wrangler configs on disk. `setup` is in instance-setup.ts.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { InvalidInstance, assertInstance, instanceJsonSchema, parseJsonc, problemText, renderWrangler, type Instance, type RenderPaths, type WranglerBase } from "@todospace/spec";
import { parseFlags } from "./flags.ts";
import type { Io } from "./io.ts";

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const WORKER = fileURLToPath(new URL("../../worker/", import.meta.url));
export const INSTANCE_SCHEMA_PATH = join(REPO_ROOT, "spec", "instance.schema.json");

export function readInstance(file: string): Instance {
  let value: unknown;
  try {
    value = parseJsonc(readFileSync(file, "utf8"));
  } catch (e) {
    throw new Error(`can't read ${file}: ${e instanceof Error ? e.message : String(e)}`);
  }
  try {
    assertInstance(value);
  } catch (e) {
    if (e instanceof InvalidInstance) throw new Error(`${file} is not a valid instance file:\n${e.problems.map((p) => `  ${problemText(p)}`).join("\n")}`);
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
export function renderToDir(file: string, env: string, out = defaultOut(env)): string {
  const instance = readInstance(file);
  const dir = resolve(out);
  const rel = (p: string) => relative(dir, p) || ".";
  const base = readBase();
  const paths: RenderPaths = { main: rel(join(WORKER, "src/index.ts")), migrations: rel(join(WORKER, "migrations")), assets: rel(join(WORKER, base.assets?.directory ?? ".")) };
  const config = renderWrangler(instance, env, base, paths);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "wrangler.jsonc");
  writeFileSync(path, `// Rendered from ${basename(file)} (environment ${env}) by \`todospace instance render\`.\n// Don't edit it: change the instance file and render again.\n${JSON.stringify(config, null, 2)}\n`);
  return path;
}

/** The text of spec/instance.schema.json. */
export const instanceSchemaText = () => `${JSON.stringify(instanceJsonSchema(), null, 2)}\n`;


/** What asks for a JSON Schema: here a word, and a flag of export. */
export const SCHEMA = "schema";

/** What it takes, besides `setup`. */
export const FILE_USAGE = [
  "       todospace instance check <file>",
  "       todospace instance render <file> --env <name> [--out <dir>]",
  "       todospace instance schema [--write]",
];
const USAGE = ["usage:", ...FILE_USAGE, "       todospace instance setup <file> --env <name>      (todospace help instance)"];

export function instanceCommand(argv: string[], io: Io): number {
  const [sub, ...rest] = argv;
  if (sub === SCHEMA) {
    if (rest[0] === "--write") {
      writeFileSync(INSTANCE_SCHEMA_PATH, instanceSchemaText());
      io.out(INSTANCE_SCHEMA_PATH);
    } else io.out(instanceSchemaText().trimEnd());
    return 0;
  }
  const { flags, positional: files } = parseFlags(rest);
  const env = flags.get("env");
  const out = flags.get("out");
  const file = files[0];
  const known = [...flags.keys()].every((f) => f === "env" || f === "out");
  if ((sub !== "check" && sub !== "render") || !file || files.length > 1 || !known || env === true || out === true) {
    for (const l of USAGE) io.err(l);
    return 2;
  }
  const instance = readInstance(file);
  if (sub === "check") {
    io.out(`${file}: ${Object.keys(instance.environments).join(", ")}`);
    return 0;
  }
  if (env === undefined) throw new Error("--env is required");
  io.out(renderToDir(file, env, out));
  return 0;
}
