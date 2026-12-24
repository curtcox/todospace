// The exceptions the repository checks accept, each with its reason, in one reviewed file
// (scripts/accepted.json). An entry a check no longer needs fails that check, so the file holds no
// stale exceptions.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { problemsText, s, validate, type Infer } from "@todospace/spec";

export const ACCEPTED_FILE = "scripts/accepted.json";

const reasons = s.record(s.str({ minLength: 1 }));

const ACCEPTED_SCHEMA = s.obj({
  /** ^tools-dup: values written as the same literal in more than one file. */
  repeats: s.obj({ strings: reasons, regexes: reasons }),
  /** ^tools-closed-set-lint: by file, plain strings that equal a closed-set value by coincidence. */
  closedSetCoincidences: s.record(reasons),
  /** ^tools-limits: by file, limits as numbers that equal one of spec's by coincidence. */
  limitCoincidences: s.record(reasons),
});

export type Accepted = Infer<typeof ACCEPTED_SCHEMA>;

export function readAccepted(root: string): Accepted {
  const { value, problems } = validate(ACCEPTED_SCHEMA, JSON.parse(readFileSync(join(root, ACCEPTED_FILE), "utf8")));
  if (problems.length > 0) throw new Error(`${ACCEPTED_FILE}: ${problemsText(problems)}`);
  return value;
}
