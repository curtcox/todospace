// ^tools-sql-sets: SQL is text to the compiler, so a closed-set value quoted in a query is a copy a
// rename or removal misses, and a rule made of several conditions, written in two queries, is two
// rules. Both are named once, and the SQL made from that (worker/src/org/sets.ts). Migrations are
// left out: they say what was so when they were written, and tests compare their sets with spec's.
import { closedSets } from "./closed-sets.ts";
import { loadSources, scanTexts, type Text } from "./literals.ts";
import type { Repo } from "./repo.ts";

const MIGRATIONS = "worker/src/org/schema.ts";

export function quotedValues(texts: readonly Text[], sets: Map<string, string[]>): string[] {
  return texts.flatMap(({ file, line, text }) =>
    [...new Set([...text.matchAll(/'([^'\s]+)'/g)].map((m) => m[1] ?? ""))].flatMap((value) => {
      const names = sets.get(value);
      return names === undefined ? [] : [`${file}:${String(line)}: '${value}' is a ${names.join(" / ")} value quoted in SQL: make the SQL from a typed set or value (worker/src/org/sets.ts), or pass it as a parameter`];
    }),
  );
}

/** Conditions one after another in a query that say something without being told anything: "a = 'x' AND b = 0", not "id = ?". */
function rulesIn(text: string): string[] {
  const clauses = text.replace(/\s+/g, " ").replace(/\b[a-z]\.(?=\w)/g, "").split(/\b(?:WHERE|ORDER BY|GROUP BY|LIMIT|ON|OR|SELECT)\b/);
  return clauses.flatMap((clause) => {
    const said = clause.split(/ AND /).map((c) => c.trim());
    return said.slice(1).flatMap((c, i) => {
      const pair = [said[i] ?? "", c];
      return pair.every((p) => /^(?:\w+ (?:[=<>]|IS\b|IN\b|NOT\b)|\$\{\w*(?:state|outcome)\w*\()/i.test(p) && !p.includes("?")) ? [pair.sort().join(" AND ")] : [];
    });
  });
}

export function repeatedRules(texts: readonly Text[]): string[] {
  const at = new Map<string, Set<string>>();
  for (const { file, line, text } of texts) for (const rule of rulesIn(text)) at.set(rule, (at.get(rule) ?? new Set()).add(`${file}:${String(line)}`));
  return [...at].filter(([, places]) => places.size > 1).map(([rule, places]) => `"${rule}" is a rule written in ${[...places].join(", ")}: name it once, and make each query from that`);
}

export function sqlSets(repo: Repo): string[] {
  const sources = loadSources(repo.root);
  const texts = scanTexts(sources).filter((t) => t.file !== MIGRATIONS);
  return [...quotedValues(texts, closedSets(sources)), ...repeatedRules(texts)];
}
