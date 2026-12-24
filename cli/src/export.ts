// `todospace export` (PLAN §8.9): everything an organization holds, as one JSON document
// (spec/src/export.ts; docs/export.md), printed or written to a file. The operation itself,
// `todospace export-organization`, answers one page of it.
import { renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ORGANIZATION_FIELD, exportJsonSchema, readExport } from "@todospace/spec";
import { CONNECTION_FLAGS, CONNECTION_USAGE, ENV, connect, refusal } from "./call.ts";
import { BadFlags, bareFlag, flagName, parseFlags, textFlag } from "./flags.ts";
import { REPO_ROOT, SCHEMA } from "./instance.ts";
import type { Io } from "./io.ts";

export const EXPORT_USAGE = [
  "usage: todospace export [<file>] [--organization <id>]",
  "       todospace export --schema",
  `  and ${CONNECTION_USAGE.flags}`,
  "  Everything the organization holds, as one JSON document: to the file, in place of one there, or printed.",
  "  For its owners. It has names and private work in it, so the file is for you alone to read.",
  `  --organization  Which (default $${ENV.organization})`,
  "  --schema        Print the document's JSON Schema",
  ...CONNECTION_USAGE.lines,
];

const FLAGS = [ORGANIZATION_FIELD, SCHEMA, ...CONNECTION_FLAGS];

export const EXPORT_SCHEMA_PATH = join(REPO_ROOT, "spec", "export.schema.json");
/** The text of spec/export.schema.json, but for its last newline. */
export const exportSchemaText = () => JSON.stringify(exportJsonSchema(), null, 2);

export async function exportCommand(argv: readonly string[], io: Io): Promise<number> {
  const { flags, positional, command } = parseFlags(argv);
  const stray = [...flags.keys()].find((f) => !FLAGS.includes(f));
  if (stray !== undefined) throw new BadFlags(`export has no --${flagName(stray)}: see todospace help export`);
  if (positional.length > 1 || command.length > 0) throw new BadFlags("export takes one file: see todospace help export");
  if (bareFlag(flags, SCHEMA)) {
    io.out(exportSchemaText());
    return 0;
  }
  const organization = textFlag(flags, ORGANIZATION_FIELD) ?? io.env?.[ENV.organization];
  if (!organization) throw new BadFlags(`Set ${ENV.organization}, or pass --organization, to say what to export`);
  const client = connect(flags, io);
  const [file] = positional;
  let items = 0;
  try {
    const whole = await readExport(client, organization, (n) => {
      items = n;
    });
    const text = JSON.stringify(whole, null, 2);
    if (file === undefined) io.out(text);
    else {
      // Written beside it first, so that a copy already there is lost only to a whole one.
      const part = `${file}.${String(process.pid)}.part`;
      writeFileSync(part, `${text}\n`, { mode: 0o600, flag: "wx" });
      renameSync(part, file);
    }
  } catch (e) {
    io.err(refusal(e));
    return 1;
  }
  if (file !== undefined) io.err(`${file}: ${String(items)} items`);
  return 0;
}
