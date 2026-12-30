// `todospace export` (PLAN §8.9): everything an organization holds, as one JSON document
// (spec/src/export.ts; docs/export.md), printed or written to a file. The operation itself,
// `todospace export-organization`, answers one page of it.
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ORGANIZATION_FIELD, exportJsonSchema, readExport, type TodospaceClient } from "@todospace/spec";
import { CONNECTION_FLAGS, CONNECTION_USAGE, ENV, connect, refusal } from "./call.ts";
import { BadFlags, bareFlag, flagName, parseFlags, textFlag } from "./flags.ts";
import { replaceFile } from "./agreed.ts";
import { checkExport } from "./audit-check.ts";
import { REPO_ROOT, SCHEMA } from "./instance.ts";
import type { Io } from "./io.ts";
import { tasklinesOf } from "./render.ts";
import { openExport, publishSealed, readExportKey, sealExport } from "./sealed-export.ts";

export const EXPORT_USAGE = [
  "usage: todospace export [<file>] [--organization <id>] [--tasklines]",
  "       todospace export --publish <key file> [--organization <id>] [--tasklines]",
  "       todospace export --read <key file> [<file>]",
  "       todospace export --check <file> [<link>...]",
  "       todospace export --schema",
  `  and ${CONNECTION_USAGE.flags}`,
  "  Everything the organization holds, as one JSON document: to the file, in place of one there, or printed.",
  "  For its owners. It has names and private work in it, so the file is for you alone to read.",
  `  --organization  Which (default $${ENV.organization})`,
  "  --tasklines     Its tasks as a Tasklines file instead, with what Tasklines can't say in a line of JSON under each",
  "  --publish       Encrypt it here, publish that at HashBin, and write its link and key to a new file, which",
  "                  is all it takes to read it: keep it as you would a password. Anyone can fetch what is",
  "                  published, but not read it, and it can't be taken back. An owner sets up HashBin first",
  "  --read          Read one that was published, with its key file alone, and print it or write it to the file",
  "  --check         Whether the events in an export are those that these audit snapshots were made of, or all that it",
  "                  lists (docs/audit.md): exits 1 if any is not",
  "  --schema        Print the document's JSON Schema",
  ...CONNECTION_USAGE.lines,
];

const TASKLINES = "tasklines";
const PUBLISH = "publish";
const READ = "read";
const CHECK = "check";
/** For their owner alone to read. */
const PRIVATE = 0o600;
const FLAGS = [ORGANIZATION_FIELD, SCHEMA, TASKLINES, PUBLISH, READ, CHECK, ...CONNECTION_FLAGS];

export const EXPORT_SCHEMA_PATH = join(REPO_ROOT, "spec", "export.schema.json");
/** The text of spec/export.schema.json, but for its last newline. */
export const exportSchemaText = () => JSON.stringify(exportJsonSchema(), null, 2);

/** Put the text where the command said: in place of a file there, or printed. */
function put(text: string, file: string | undefined, io: Io): void {
  if (file === undefined) io.out(text);
  // Written beside it first, so that a copy already there is lost only to a whole one.
  else replaceFile(file, `${text}\n`, PRIVATE);
}

/** Publish a text encrypted, with what opens it in a file that is not there yet. */
async function publish(client: TodospaceClient, organization: string, text: string, keyFile: string, io: Io): Promise<void> {
  const { objects, key } = await sealExport(text);
  // Before anything is published, since without it that could never be read. Never over another, which may open an earlier export.
  writeFileSync(keyFile, `${JSON.stringify(key, null, 2)}\n`, { flag: "wx", mode: PRIVATE });
  try {
    const { kept_until, microdollars } = await publishSealed(client, organization, objects);
    io.out(key.link);
    io.err(`Published${kept_until === null ? "" : `, until ${kept_until}`}, for ${String(microdollars)} micro-dollars. ${keyFile} is all it takes to read it, and nothing else does: keep it safe.`);
  } catch (e) {
    rmSync(keyFile, { force: true });
    throw e;
  }
}

/** todospace export --read: needs no account, and no instance. */
async function openCommand(keyFile: string, file: string | undefined, io: Io): Promise<number> {
  try {
    put((await openExport(readExportKey(readFileSync(keyFile, "utf8")), io.fetch ?? fetch)).trimEnd(), file, io);
    return 0;
  } catch (e) {
    io.err(refusal(e));
    return 1;
  }
}

export async function exportCommand(argv: readonly string[], io: Io): Promise<number> {
  const { flags, positional, command } = parseFlags(argv);
  const stray = [...flags.keys()].find((f) => !FLAGS.includes(f));
  if (stray !== undefined) throw new BadFlags(`export has no --${flagName(stray)}: see todospace help export`);
  const checked = textFlag(flags, CHECK);
  if (checked !== undefined) {
    if (flags.size > 1 || command.length > 0) throw new BadFlags("export --check takes a file and links, and no other flag");
    return (await checkExport(readFileSync(checked, "utf8"), positional, io)) ? 0 : 1;
  }
  if (positional.length > 1 || command.length > 0) throw new BadFlags("export takes one file: see todospace help export");
  if (bareFlag(flags, SCHEMA)) {
    io.out(exportSchemaText());
    return 0;
  }
  const [file] = positional;
  const [keyFile, opened] = [textFlag(flags, PUBLISH), textFlag(flags, READ)];
  if (opened !== undefined) {
    if (flags.size > 1) throw new BadFlags("export --read takes a key file, and no other flag");
    return openCommand(opened, file, io);
  }
  if (keyFile !== undefined) {
    if (file !== undefined) throw new BadFlags("export --publish writes no copy: run export again for one");
    if (existsSync(keyFile)) throw new BadFlags(`${keyFile} is there already, and may be the key of another export: name a new file`);
  }
  const organization = textFlag(flags, ORGANIZATION_FIELD) ?? io.env?.[ENV.organization];
  if (!organization) throw new BadFlags(`Set ${ENV.organization}, or pass --organization, to say what to export`);
  const client = connect(flags, io);
  const asTasklines = bareFlag(flags, TASKLINES);
  let items = 0;
  try {
    const whole = await readExport(client, organization, (n) => {
      items = n;
    });
    const text = asTasklines ? tasklinesOf(whole).trimEnd() : JSON.stringify(whole, null, 2);
    if (keyFile === undefined) put(text, file, io);
    else await publish(client, organization, text, keyFile, io);
  } catch (e) {
    io.err(refusal(e));
    return 1;
  }
  if (file !== undefined) io.err(`${file}: ${String(items)} items`);
  return 0;
}
