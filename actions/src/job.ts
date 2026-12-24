// The job an action runs in: its inputs, what GitHub says of the run, and what it tells the job back.
// Titles, descriptions and names are other people's text, so what is written for GitHub to read is escaped.
import { appendFileSync, readFileSync } from "node:fs";
import { isRecord, parseJson } from "../../spec/src/index.ts";

export type Env = Readonly<Record<string, string | undefined>>;

export interface Job {
  /** An input; empty when it was not given. */
  input: (name: string) => string;
  /** A variable GitHub sets; throws without it. */
  github: (name: string) => string;
  /** The event that started the workflow. */
  event: () => Record<string, unknown>;
  output: (name: string, value: string) => void;
  /** Add to the job's summary, in Markdown. */
  summary: (markdown: string) => void;
  /** Show a line in the log and beside the run. */
  annotate: (level: "notice" | "warning" | "error", text: string) => void;
}

/** A problem to tell the person who wrote the workflow, without a stack. */
export class Refused extends Error {}

/** Text in a workflow command, which ends at the line's end: a second line could be another command. */
const inCommand = (text: string): string => text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");

/** Text that Markdown shows as it is, on one line. */
export const asText = (text: string): string => text.replace(/\s+/g, " ").replace(/[\\`*_{}[\]()<>#+!|~&@-]/g, (c) => `&#${String(c.charCodeAt(0))};`);

export function jobFrom(env: Env, log: (line: string) => void): Job {
  const github = (name: string): string => {
    const value = env[`GITHUB_${name}`];
    if (!value) throw new Refused(`GITHUB_${name} is not set: this runs in a GitHub Actions job`);
    return value;
  };
  return {
    input: (name) => (env[`INPUT_${name.toUpperCase().replaceAll("-", "_")}`] ?? "").trim(),
    github,
    event: () => {
      const event = parseJson(readFileSync(github("EVENT_PATH"), "utf8"));
      return isRecord(event) ? event : {};
    },
    output: (name, value) => {
      if (/[\r\n]/.test(value)) throw new Error(`the output ${name} has more than one line`);
      appendFileSync(github("OUTPUT"), `${name}=${value}\n`);
    },
    summary: (markdown) => {
      appendFileSync(github("STEP_SUMMARY"), `${markdown}\n`);
    },
    annotate: (level, text) => {
      log(`::${level}::${inCommand(text)}`);
    },
  };
}

/** An input that is a list, separated by commas; undefined for none. */
export function listed(text: string): string[] | undefined {
  const names = text.split(",").map((n) => n.trim()).filter(Boolean);
  return names.length > 0 ? names : undefined;
}

export function isDryRun(job: Job): boolean {
  const given = job.input("dry-run") || "false";
  if (given !== "true" && given !== "false") throw new Refused(`dry-run must be true or false, not ${given}`);
  return given === "true";
}

/** The repository, as people reach it. */
export const repositoryOf = (job: Job): string => `${job.github("SERVER_URL")}/${job.github("REPOSITORY")}`;
