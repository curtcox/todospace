// ^tools-probes: whether the checks still refuse what they are for (docs/release.md). A check that
// has quietly stopped covering something passes like any other, so this plants a small fault for
// each in a throwaway copy of the repository, runs what `pnpm check` runs, and fails for each fault
// that goes unnamed. `pnpm run probes`. A new check gets a fault here.
import { spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readRepo } from "./repo.ts";

/** What is run, as `pnpm run` names it. */
type Command = "lint" | "check:boundaries" | "check:repo" | "typecheck";

export interface Fault {
  /** What is wrong with it. */
  what: string;
  by: Command;
  /** A new file, or one to change. */
  file: string;
  /** All of a new file; or in a file there is, the text to find, and what to put for it. */
  plant: string | { find: string; put: string };
  /** What the check must say of that file, or of the one named. */
  says: string;
  of?: string;
}

const DB = 'import type { OrgDb } from "./db.ts";\n';

/** Planted together: each in a file of its own, so that none hides another. */
export const FAULTS: readonly Fault[] = [
  { what: "an organization's table read outside it", by: "lint", file: "worker/src/planted-table.ts", plant: 'export const q = "SELECT id FROM tasks";\n', says: "todospace/table-owner" },
  { what: "a D1 table read by another module", by: "lint", file: "worker/src/planted-d1.ts", plant: 'export const q = "SELECT id FROM sessions";\n', says: "todospace/table-owner" },
  { what: "a task's state written outside state.ts", by: "lint", file: "worker/src/org/planted-state.ts", plant: `${DB}export const f = (db: OrgDb) => { db.run("UPDATE tasks SET state = ? WHERE id = ?", "x", "y"); };\n`, says: "tasks.state is written only by" },
  { what: "a task's columns written as they come", by: "lint", file: "worker/src/org/planted-columns.ts", plant: `${DB}export const f = (db: OrgDb, set: string) => { db.run(\`UPDATE tasks SET \${set}\`); };\n`, says: "can't be read here" },
  { what: "a route outside the operation list", by: "lint", file: "worker/src/planted-route.ts", plant: 'import { Hono } from "hono";\nexport const app = new Hono();\n', says: "todospace/route-owner" },
  { what: "a call to a vendor outside its adapter", by: "lint", file: "worker/src/planted-fetch.ts", plant: 'export const f = () => fetch("https://example.com");\n', says: "Providers behind adapters" },
  { what: "the website calling the server without the client", by: "lint", file: "ui/src/planted-fetch.ts", plant: 'export const f = () => fetch("/v1/me");\n', says: "One operation list" },
  { what: "an environment compared by name", by: "lint", file: "worker/src/planted-env.ts", plant: 'export const f = (env: { ENVIRONMENT: string }) => env.ENVIRONMENT === "x";\n', says: "Environment checks" },
  { what: "a caller's name looked up with in", by: "lint", file: "spec/src/planted-in.ts", plant: "export const f = (name: string, o: object) => name in o;\n", says: "Object.hasOwn" },
  { what: "a switch that leaves a value out", by: "lint", file: "worker/src/planted-switch.ts", plant: 'export function f(x: "a" | "b"): number {\n  switch (x) {\n    case "a":\n      return 1;\n  }\n  return 2;\n}\n', says: "switch-exhaustiveness-check" },
  { what: "an assertion the compiler can't verify", by: "lint", file: "worker/src/planted-cast.ts", plant: "export const f = (x: unknown) => x as string;\n", says: "no-unsafe-type-assertion" },
  { what: "a suppression without a reason", by: "lint", file: "worker/src/planted-disable.ts", plant: "// eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion\nexport const f = (x: unknown) => x as string;\n", says: "require-description" },
  { what: "the website importing the Worker", by: "check:boundaries", file: "ui/src/planted-import.ts", plant: 'export { newId } from "../../worker/src/ids.ts";\n', says: "ui-only-through-spec" },
  { what: "the contract importing the CLI", by: "check:boundaries", file: "spec/src/planted-import.ts", plant: 'export { runnerOf } from "../../cli/src/io.ts";\n', says: "spec-no-upstream" },
  { what: "an action importing a package", by: "check:boundaries", file: "actions/src/planted-import.ts", plant: 'export { createClient } from "@todospace/spec";\n', says: "actions-only-the-contract" },
  { what: "the Worker reaching into an organization", by: "check:boundaries", file: "worker/src/planted-reach.ts", plant: 'export { insertTask } from "./org/state.ts";\n', says: "org-only-through-its-object" },
  { what: "analysis that is not pure", by: "check:boundaries", file: "worker/src/analysis/planted-impure.ts", plant: 'export { newId } from "../ids.ts";\n', says: "analysis-is-pure" },
  { what: "modules that import each other", by: "check:boundaries", file: "worker/src/planted-circle.ts", plant: 'export { b } from "./planted-circle-b.ts";\nexport const a = 1;\n', says: "no-circular", of: "worker/src/planted-circle" },
  { what: "the other half of that circle", by: "check:boundaries", file: "worker/src/planted-circle-b.ts", plant: 'export { a } from "./planted-circle.ts";\nexport const b = 1;\n', says: "no-circular", of: "worker/src/planted-circle" },
  { what: "a value written in two files", by: "check:repo", file: "worker/src/planted-repeat.ts", plant: 'export const a = "planted twice";\n', says: '"planted twice"' },
  { what: "the same value, in another package", by: "check:repo", file: "cli/src/planted-repeat.ts", plant: 'export const a = "planted twice";\n', says: '"planted twice"' },
  { what: "a closed-set value as a plain string", by: "check:repo", file: "worker/src/planted-value.ts", plant: 'export const a: string = "decomposed";\n', says: "written as a plain string" },
  { what: "a closed-set value quoted in SQL", by: "check:repo", file: "worker/src/org/planted-sql.ts", plant: "export const a = \"SELECT 1 FROM tasks WHERE state = 'leased'\";\n", says: "quoted in SQL" },
  { what: "a rule repeated between queries", by: "check:repo", file: "worker/src/org/planted-rule.ts", plant: 'import { stateIs } from "./sets.ts";\nexport const a = `SELECT 1 FROM tasks WHERE ${stateIs("open")} AND unmet = 0`;\n', says: "is a rule written in" },
  { what: "a list that leaves some of a set out", by: "check:repo", file: "worker/src/org/planted-list.ts", plant: 'import type { SystemRule } from "@todospace/spec";\nexport const SOME = ["review", "research"] as const satisfies readonly SystemRule[];\n', says: "SOME names some of SystemRule" },
  { what: "a limit written again", by: "check:repo", file: "worker/src/planted-limit.ts", plant: "export const LONGEST_NOTE = 20_000;\n", says: "is a limit written as a number" },
  { what: "a limit written in an attribute", by: "check:repo", file: "ui/src/planted-limit.tsx", plant: "export const a = <input maxLength={7} />;\n", says: "is a limit written as a number" },
  { what: "one more type assertion than is counted", by: "check:repo", file: "worker/src/planted-count.ts", plant: "export const f = (x: unknown) => x as string;\n", says: "" },
  { what: "a comment that names a file there is not", by: "check:repo", file: "worker/src/planted-comment.ts", plant: "// See worker/src/planted-nowhere.ts.\nexport const a = 1;\n", says: "planted-nowhere.ts" },
  { what: "a cost changed without its prices", by: "check:repo", file: "pricing/costs.ts", plant: { find: "  row_written: 1,", put: "  row_written: 2," }, says: "does not follow from pricing/costs.ts", of: "spec/src/price-list.ts" },
  { what: "a rule of the system without its record", by: "typecheck", file: "spec/src/tasks.ts", plant: { find: 'export const SYSTEM_RULES = [', put: 'export const SYSTEM_RULES = ["planted", ' }, says: "planted", of: "src/analysis/rules.ts" },
  { what: "a task state no transition is declared for", by: "typecheck", file: "spec/src/tasks.ts", plant: { find: "export const TASK_STATES = [", put: 'export const TASK_STATES = ["planted", ' }, says: "planted", of: "src/analysis/states.ts" },
];

/** Planted on its own, since it stops the lint before it reads a file. */
export const UNOWNED: Fault = { what: "a table no module owns", by: "lint", file: "worker/migrations/9999_planted.sql", plant: "CREATE TABLE planted (id TEXT);\n", says: "owner of planted", of: "" };

/** Whether a command's output names the fault: its file and what is wrong together. ESLint names a file once, above all that is wrong with it. */
export function names(output: string, { file, of = file, says }: Pick<Fault, "file" | "of" | "says">, by: Command): boolean {
  return output.split(by === "lint" ? /\n\s*\n/ : "\n").some((part) => part.includes(of) && part.includes(says));
}

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");

function plant(dir: string, { file, plant: given }: Fault): void {
  const path = join(dir, file);
  mkdirSync(dirname(path), { recursive: true });
  if (typeof given === "string") {
    writeFileSync(path, given);
    return;
  }
  const was = readFileSync(path, "utf8");
  if (!was.includes(given.find)) throw new Error(`${file} no longer has ${given.find}: change the fault planted there`);
  writeFileSync(path, was.replace(given.find, given.put));
}

/** Without colours, or what pnpm was told of how to run this: pnpm -s would silence what is run here too. */
const ENV = { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(?:npm|pnpm)_config_/i.test(name))), NO_COLOR: "1", FORCE_COLOR: "0" };

/** Run something in the copy; its exit code, and all it said. */
const run = (dir: string, command: string, ...args: string[]): Promise<{ code: number | null; output: string }> =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: dir, env: ENV, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.once("error", reject);
    child.once("close", (code) => resolve({ code, output }));
  });

async function must(dir: string, command: string, ...args: string[]): Promise<void> {
  const { code, output } = await run(dir, command, ...args);
  if (code !== 0) throw new Error(`${command} ${args.join(" ")} failed in the copy:\n${output}`);
}

/** A copy of the repository as it is on disk, installed, where a check runs as it does here. */
async function copy(to: string): Promise<string> {
  const { files, exists } = readRepo(root);
  for (const file of files.filter(exists)) cpSync(join(root, file), join(to, file));
  await must(to, "git", "init", "--quiet");
  await must(to, "pnpm", "install", "--frozen-lockfile", "--prefer-offline", "--ignore-scripts");
  return to;
}

async function main(): Promise<number> {
  const dir = mkdtempSync(join(tmpdir(), "todospace-probes-"));
  const missed: Fault[] = [];
  const look = async (at: string, by: Command, faults = FAULTS.filter((f) => f.by === by)) => {
    const { code, output } = await run(at, "pnpm", "run", by);
    const unnamed = faults.filter((f) => !names(output, f, by));
    missed.push(...(code === 0 ? faults : unnamed));
    if (unnamed.length > 0) console.error(`${by} said:\n${output}`);
  };
  try {
    // The types have a copy of their own: pnpm stops at the first package that fails, and the other faults would fail others.
    const [all, types] = [await copy(join(dir, "all")), await copy(join(dir, "types"))];
    for (const fault of FAULTS) plant(fault.by === "typecheck" ? types : all, fault);
    // Two at a time: each loads the types of the whole repository.
    await Promise.all([look(all, "lint"), look(types, "typecheck").then(() => look(all, "check:boundaries")).then(() => look(all, "check:repo"))]);
    plant(all, UNOWNED);
    await look(all, UNOWNED.by, [UNOWNED]);
    for (const { what, file, by } of missed) console.error(`not refused by pnpm run ${by}: ${what} (${file})`);
    if (missed.length === 0) console.log(`all ${String(FAULTS.length + 1)} planted faults were refused`);
    return missed.length === 0 ? 0 : 1;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (import.meta.url === `file://${process.argv[1] ?? ""}`) process.exitCode = await main();
