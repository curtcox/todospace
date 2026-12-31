// Command-line flags: `--name value`, `--name=value`, a bare `--name` (true), and `--` before a
// command of its own. Names may use dashes or underscores: `--wait-s` is the field wait_s.

export interface Parsed {
  flags: Map<string, string | true>;
  positional: string[];
  /** What follows `--`. */
  command: string[];
}

/** A flag's name as the field it sets. */
const fieldName = (flag: string): string => flag.replaceAll("-", "_");
/** A field as the flag that sets it. */
export const flagName = (field: string): string => field.replaceAll("_", "-");

type Flags = ReadonlyMap<string, string | true>;

/** A flag that takes text; undefined when it is not given. */
export function textFlag(flags: Flags, field: string): string | undefined {
  const v = flags.get(field);
  if (v === true) throw new Error(`--${flagName(field)} needs a value`);
  return v;
}

/** A flag that takes a whole number from 1, as it was written; undefined when it is not given. */
export function wholeFlag(flags: Flags, field: string, of: string, most = Infinity): string | undefined {
  const v = textFlag(flags, field);
  if (v !== undefined && !(/^[1-9]\d*$/.test(v) && Number(v) <= most)) throw new BadFlags(`--${flagName(field)} takes a whole number of ${of}${most === Infinity ? "" : `, from 1 to ${String(most)}`}`);
  return v;
}

/** The most money a flag takes: more than this is a slip of the hand. */
export const MOST_DOLLARS = 999;
export const dollarsFlag = (flags: Flags, field: string): string | undefined => wholeFlag(flags, field, "dollars", MOST_DOLLARS);

/** Whether a flag that takes no value is given: --name, or --name=true. */
export function bareFlag(flags: Flags, field: string): boolean {
  const v = flags.get(field) ?? "false";
  if (v !== true && v !== "true" && v !== "false") throw new Error(`--${flagName(field)} takes no value, not ${v}`);
  return v !== "false";
}

/** Flags that cannot be read, whatever the command: it exits 2, as for any bad flag. */
export class BadFlags extends Error {}

export function parseFlags(argv: readonly string[]): Parsed {
  const flags = new Map<string, string | true>();
  const positional: string[] = [];
  const end = argv.indexOf("--");
  const own = end === -1 ? argv : argv.slice(0, end);
  for (let i = 0; i < own.length; i++) {
    const a = own[i] ?? "";
    const m = /^--([\w-]+)(?:=(.*))?$/s.exec(a);
    const name = m?.[1];
    if (name === undefined) {
      positional.push(a);
      continue;
    }
    // Keeping one of the two would drop the other without a word.
    if (flags.has(fieldName(name))) throw new BadFlags(`--${flagName(name)} is given twice`);
    const next = own[i + 1];
    if (m?.[2] !== undefined) flags.set(fieldName(name), m[2]);
    else if (next !== undefined && !next.startsWith("--")) {
      flags.set(fieldName(name), next);
      i++;
    } else flags.set(fieldName(name), true);
  }
  return { flags, positional, command: end === -1 ? [] : argv.slice(end + 1) };
}
