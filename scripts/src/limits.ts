// ^tools-limits: a limit that spec declares (spec/src/limits.ts), written again as a number, is a
// copy that goes on refusing or allowing what the schema no longer does. Numbers coincide far more
// than strings do, so only those that say they are a limit count: a maxLength attribute, whatever its
// number; and, equal to one of spec's, a constant named so, or a schema outside spec.
import { relative } from "node:path";
import { LONGEST, MOST } from "@todospace/spec";
import ts from "typescript";
import { ACCEPTED_FILE, readAccepted, type Accepted } from "./accepted.ts";
import { loadSources, type Sources } from "./literals.ts";
import type { Repo } from "./repo.ts";

const DECLARED = "spec/src/limits.ts";
/** Names that say a number is the most of something. */
const SAYS_LIMIT = /LONGEST|MOST|MAX/;

export interface Limit {
  file: string;
  line: number;
  value: number;
  /** Which of spec's it equals; null for a maxLength attribute with a number of its own. */
  is: string | null;
}

const LIMITS = [...Object.entries(LONGEST).map(([k, v]) => [`LONGEST.${k}`, v] as const), ...Object.entries(MOST).map(([k, v]) => [`MOST.${k}`, v] as const)];
const named = (value: number, group = ""): string | null => LIMITS.filter(([name, v]) => v === value && name.startsWith(group)).map(([name]) => name).join(" or ") || null;

export function writtenLimits(sources: Sources): Limit[] {
  const found: Limit[] = [];
  for (const { pkg, program, files } of sources.programs) {
    program.getTypeChecker(); // makes the tree's parents
    for (const sf of files) {
      const file = relative(sources.root, sf.fileName);
      if (file === DECLARED) continue;
      /** The constant whose value this is, or is in. */
      const constant = (n: ts.Node): string => {
        for (let p = n.parent; !ts.isSourceFile(p); p = p.parent) {
          if (ts.isVariableDeclaration(p)) return p.name.getText(sf);
          if (!ts.isPropertyAssignment(p) && !ts.isObjectLiteralExpression(p) && !ts.isAsExpression(p) && !ts.isSatisfiesExpression(p)) return "";
        }
        return "";
      };
      const visit = (n: ts.Node) => {
        if (ts.isNumericLiteral(n)) {
          const value = Number(n.text);
          const p = n.parent;
          const attribute = ts.isJsxExpression(p) && ts.isJsxAttribute(p.parent) && p.parent.name.getText(sf) === "maxLength";
          const key = ts.isPropertyAssignment(p) ? p.name.getText(sf) : "";
          const is = key === "maxLength" ? named(value, "LONGEST") : key === "maxItems" ? named(value, "MOST") : named(value);
          const copied = is !== null && (SAYS_LIMIT.test(constant(n)) || (pkg !== "spec" && (key === "maxLength" || key === "maxItems")));
          if (attribute || copied) found.push({ file, line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1, value, is });
        }
        ts.forEachChild(n, visit);
      };
      visit(sf);
    }
  }
  return found;
}

export function compare(found: readonly Limit[], accepted: Accepted["limitCoincidences"]): string[] {
  const problems = found
    .filter((l) => accepted[l.file]?.[String(l.value)] === undefined)
    .map((l) => `${l.file}:${String(l.line)}: ${String(l.value)} is a limit written as a number${l.is === null ? "" : `, as ${l.is} is`}: read it from ${DECLARED} or the schema, or list it in ${ACCEPTED_FILE} if it limits something else`);
  for (const [file, values] of Object.entries(accepted))
    for (const value of Object.keys(values))
      if (!found.some((l) => l.file === file && String(l.value) === value)) problems.push(`${file}: ${value} is no longer a limit written there: drop it from ${ACCEPTED_FILE}`);
  return problems;
}

export const limits = (repo: Repo): string[] => compare(writtenLimits(loadSources(repo.root)), readAccepted(repo.root).limitCoincidences);
