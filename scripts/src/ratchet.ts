// ^tools-ratchet: for what can't be zero yet, the count is kept in scripts/ratchet.json and must
// match. A rise fails, so a new assertion or exception is a reviewed change to that file; a fall
// fails too, until the file is lowered, so every gain is kept.
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { problemsText, s, validate } from "@todospace/spec";
import ts from "typescript";
import { readAccepted, type Accepted } from "./accepted.ts";
import { loadSources, type Sources } from "./literals.ts";
import type { Repo } from "./repo.ts";

const RATCHET_FILE = "scripts/ratchet.json";

interface Context {
  sources: Sources;
  accepted: Accepted;
}

/** Walk every product source node; report where `hit` is true. */
const nodes = (hit: (n: ts.Node) => boolean) => (ctx: Context) =>
  ctx.sources.programs.flatMap(({ files }) =>
    files.flatMap((sf) => {
      const at: string[] = [];
      const visit = (n: ts.Node) => {
        if (hit(n)) at.push(`${relative(ctx.sources.root, sf.fileName)}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}`);
        ts.forEachChild(n, visit);
      };
      visit(sf);
      return at;
    }),
  );

export const SUPPRESSION = /(?:\/\/|\/\*)\s*(?:eslint-disable|@ts-ignore|@ts-expect-error|@ts-nocheck)/;

/** What is counted, and where each instance is. */
export const MEASURES: Record<string, { what: string; at: (ctx: Context) => string[] }> = {
  typeAssertions: {
    what: "type assertions (x as T or <T>x, not as const)",
    at: nodes((n) => (ts.isAsExpression(n) && !ts.isConstTypeReference(n.type)) || ts.isTypeAssertionExpression(n)),
  },
  suppressions: {
    what: "eslint-disable and @ts- suppression comments",
    at: (ctx) =>
      ctx.sources.programs.flatMap(({ files }) =>
        files.flatMap((sf) =>
          sf.text.split("\n").flatMap((line, i) => (SUPPRESSION.test(line) ? [`${relative(ctx.sources.root, sf.fileName)}:${i + 1}`] : [])),
        ),
      ),
  },
  acceptedRepeats: {
    what: "accepted repeats in scripts/accepted.json",
    at: ({ accepted }) => [...Object.keys(accepted.repeats.strings), ...Object.keys(accepted.repeats.regexes)],
  },
  closedSetCoincidences: {
    what: "accepted closed-set coincidences in scripts/accepted.json",
    at: ({ accepted }) => Object.entries(accepted.closedSetCoincidences).flatMap(([file, values]) => Object.keys(values).map((v) => `${file}: ${v}`)),
  },
  limitCoincidences: {
    what: "accepted limit coincidences in scripts/accepted.json",
    at: ({ accepted }) => Object.entries(accepted.limitCoincidences).flatMap(([file, values]) => Object.keys(values).map((v) => `${file}: ${v}`)),
  },
};

export function compare(counts: Record<string, number>, found: Record<string, string[]>): string[] {
  const problems: string[] = [];
  for (const name of Object.keys(counts)) if (!Object.hasOwn(MEASURES, name)) problems.push(`${name} is not a measure: drop it from ${RATCHET_FILE}`);
  for (const [name, { what }] of Object.entries(MEASURES)) {
    const at = found[name] ?? [];
    const kept = counts[name];
    if (kept === undefined) problems.push(`${name} is missing from ${RATCHET_FILE}: add "${name}": ${at.length}`);
    else if (at.length > kept)
      problems.push(
        `${name} (${what}) rose from ${kept} to ${at.length}: remove the new one, or raise it in ${RATCHET_FILE} as a reviewed change. They are at:\n    ${at.join("\n    ")}`,
      );
    else if (at.length < kept) problems.push(`${name} fell from ${kept} to ${at.length}: lower it in ${RATCHET_FILE} to keep the gain`);
  }
  return problems;
}

function readCounts(root: string): Record<string, number> {
  const { value, problems } = validate(s.record(s.int({ minimum: 0 })), JSON.parse(readFileSync(join(root, RATCHET_FILE), "utf8")));
  if (problems.length > 0) throw new Error(`${RATCHET_FILE}: ${problemsText(problems)}`);
  return value;
}

export function ratchet(repo: Repo): string[] {
  const ctx = { sources: loadSources(repo.root), accepted: readAccepted(repo.root) };
  const found = Object.fromEntries(Object.entries(MEASURES).map(([name, m]) => [name, m.at(ctx)]));
  return compare(readCounts(repo.root), found);
}
