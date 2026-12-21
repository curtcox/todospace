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
    const next = own[i + 1];
    if (m?.[2] !== undefined) flags.set(fieldName(name), m[2]);
    else if (next !== undefined && !next.startsWith("--")) {
      flags.set(fieldName(name), next);
      i++;
    } else flags.set(fieldName(name), true);
  }
  return { flags, positional, command: end === -1 ? [] : argv.slice(end + 1) };
}
