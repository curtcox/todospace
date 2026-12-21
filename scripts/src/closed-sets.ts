// ^tools-closed-set-lint: a closed-set value written where the compiler does not tie it to its set
// is a copy that a rename or removal will miss (docs/checks.md: it flagged ^environments).
// A closed set is any union of string literals that @todospace/spec exports as a type, so a new
// set is covered without being listed here.
import { join } from "node:path";
import ts from "typescript";
import { ACCEPTED_FILE, readAccepted, type Accepted } from "./accepted.ts";
import type { Repo } from "./repo.ts";
import { loadSources, scanLiterals, type Literal, type Sources } from "./literals.ts";

/** Each closed-set value and the exported types whose unions hold it. */
export function closedSets(sources: Sources): Map<string, string[]> {
  const spec = sources.programs.find((p) => p.pkg === "spec");
  if (spec === undefined) throw new Error("closed sets: no spec program");
  const checker = spec.program.getTypeChecker();
  const index = spec.program.getSourceFile(join(sources.root, "spec/src/index.ts"));
  const module = index === undefined ? undefined : checker.getSymbolAtLocation(index);
  if (module === undefined) throw new Error("closed sets: cannot read spec/src/index.ts");
  const sets = new Map<string, string[]>();
  for (const exported of checker.getExportsOfModule(module)) {
    const symbol = exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported;
    if (!(symbol.flags & ts.SymbolFlags.TypeAlias)) continue;
    const type = checker.getDeclaredTypeOfSymbol(symbol);
    if (!type.isUnion() || !type.types.every((t) => t.isStringLiteral())) continue;
    for (const t of type.types) if (t.isStringLiteral()) sets.set(t.value, [...(sets.get(t.value) ?? []), exported.name]);
  }
  return sets;
}

/** Inside `… as const`: where a set is declared, not used. */
function inConstDeclaration(node: ts.Node): boolean {
  for (let n = node.parent; !ts.isSourceFile(n); n = n.parent) if (ts.isAsExpression(n) && ts.isConstTypeReference(n.type)) return true;
  return false;
}

export function untypedClosedSetLiterals(literals: Literal[], sets: Map<string, string[]>): (Literal & { sets: string[] })[] {
  return literals.flatMap((l) => {
    const owners = sets.get(l.value);
    return l.kind === "string" && !l.typed && owners !== undefined && !inConstDeclaration(l.node) ? [{ ...l, sets: owners }] : [];
  });
}

export function compare(found: (Pick<Literal, "file" | "line" | "value"> & { sets: string[] })[], accepted: Accepted["closedSetCoincidences"]): string[] {
  const problems = found
    .filter((l) => accepted[l.file]?.[l.value] === undefined)
    .map(
      (l) =>
        `${l.file}:${l.line}: "${l.value}" is a ${l.sets.join(" / ")} value written as a plain string: type it (a typed constant, or satisfies), or list it in ${ACCEPTED_FILE} if it means something else`,
    );
  for (const [file, values] of Object.entries(accepted))
    for (const value of Object.keys(values))
      if (!found.some((l) => l.file === file && l.value === value))
        problems.push(`${file}: "${value}" is no longer a plain closed-set value there: drop it from ${ACCEPTED_FILE}`);
  return problems;
}

export function closedSetLint(repo: Repo): string[] {
  const sources = loadSources(repo.root);
  return compare(untypedClosedSetLiterals(scanLiterals(sources), closedSets(sources)), readAccepted(repo.root).closedSetCoincidences);
}
