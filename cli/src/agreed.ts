// What a Tasklines file and todospace last agreed on (PLAN §8.9), kept in a file beside it, so that a
// sync knows which of the two has changed since. It holds no task's text but its title.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { ORGANIZATION_ID, TASK_ID, defined, problemsText, s, validate, type Infer } from "@todospace/spec";
import type { Status } from "./merge.ts";

const STATUSES = ["open", "active", "done", "cancelled"] as const satisfies readonly Status[];
const TEXT = s.nullable(s.str());
/** Every field may be missing: nothing was agreed about it. */
const SAID = s.obj({
  "status?": s.enum(STATUSES),
  "title?": s.str(),
  "body?": s.str({ description: "A hash of it" }),
  "priority?": TEXT,
  "due?": TEXT,
  "start?": TEXT,
  "every?": TEXT,
  "est?": s.nullable(s.num()),
  "needs?": s.arr(s.str()),
  "tags?": s.arr(s.str()),
  "after?": s.arr(s.str()),
});
/** What one side said of a task. */
export type Said = Infer<typeof SAID>;

const AGREED = s.obj({
  format: s.lit("todospace-sync"),
  version: s.lit(1),
  organization: ORGANIZATION_ID,
  source: s.str(),
  "only?": s.str({ description: "The tag of the tasks that go over, if not all do" }),
  "no_notes?": s.lit(true, { description: "Their notes stay in the file" }),
  tasks: s.record(s.obj({ task: TASK_ID, file: SAID, there: SAID })),
});
export type Agreed = Infer<typeof AGREED>;
export type Link = Agreed["tasks"][string];

/** What is agreed now: what is said now, but of what is still open, what was agreed before. */
export const agreedOn = (was: Said | undefined, now: Said, open: ReadonlySet<string>): Said => ({ ...was, ...Object.fromEntries(Object.entries(now).filter(([field]) => !open.has(field))) });

/** A text as it is compared, so that the record holds none. */
export const hashOf = (text: string): string => (text === "" ? "" : createHash("sha256").update(text).digest("hex").slice(0, 16));

/** Where the record for a file is. */
export const recordOf = (file: string): string => `${file}.sync.json`;

/** What was agreed for the file; nothing yet, for one never synced. */
export function readAgreed(path: string, organization: string, source: string): Agreed {
  if (!existsSync(path)) return { format: "todospace-sync", version: 1, organization, source, tasks: {} };
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new Error(`${path} is not JSON: put back the one that was committed with the file`);
  }
  const { value, problems } = validate(AGREED, json);
  if (problems.length > 0) throw new Error(`${path}: ${problemsText(problems)}`);
  if (value.organization !== organization) throw new Error(`${path} is about ${value.organization}, not ${organization}: a file is kept in step with one organization`);
  return value;
}

/** One task to a line, in order, so that two people's changes to different tasks merge. */
export function agreedText({ tasks, ...about }: Agreed): string {
  const lines = Object.entries(tasks).sort(([a], [b]) => (a < b ? -1 : 1)).map(([ref, link]) => `  ${JSON.stringify(ref)}: ${JSON.stringify(link)}`);
  return `${JSON.stringify(about, null, 1).slice(0, -2)},\n "tasks": {\n${lines.join(",\n")}\n }\n}\n`;
}

/** Write a file whole or not at all, with the permissions of the one there unless a mode is given. */
export function replaceFile(path: string, text: string, mode?: number): void {
  const there = existsSync(path);
  const at = there ? realpathSync(path) : path;
  const part = `${at}.${String(process.pid)}.part`;
  writeFileSync(part, text, { flag: "wx", ...defined({ mode: mode ?? (there ? statSync(at).mode : undefined) }) });
  renameSync(part, at);
}
