// ^tools-closed-set-lint: a closed-set value written where the compiler does not tie it to its set
// is a copy that a rename or removal will miss (docs/checks.md: it flagged ^environments).
// A closed set is any union of string literals that @todospace/spec exports as a type, so a new
// set is covered without being listed here.
import { join, relative } from "node:path";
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

/** Where the organization's code names the parts of sets its rules are about (AGENTS.md). */
const NAMED_SETS = "worker/src/org/sets.ts";

const stringsOf = (type: ts.Type): string[] => (type.isUnion() ? type.types : [type]).flatMap((t) => (t.isStringLiteral() ? [t.value] : []));

/**
 * Top-level lists and records in the Worker that name some of a closed set and leave out others
 * without a word: when the set grows, nothing says that they may have to. A record over the whole
 * set does, and so the compiler asks; a part of a set that is a rule of its own has its name in
 * sets.ts, where whoever adds a value looks.
 */
export function partialLists(sources: Sources, sets: Map<string, string[]>): string[] {
  const whole = new Map<string, Set<string>>();
  for (const [value, names] of sets) for (const name of names) whole.set(name, (whole.get(name) ?? new Set()).add(value));
  const worker = sources.programs.find((p) => p.pkg === "worker");
  if (worker === undefined) return [];
  const checker = worker.program.getTypeChecker();
  /** The set these values are some of, given the values the list may hold. */
  const partOf = (values: readonly string[], may: readonly string[]) => {
    const exact = [...whole].find(([, all]) => all.size === new Set(may).size && may.every((v) => all.has(v)));
    const set = exact ?? (values.length > 1 ? [...whole].find(([, all]) => values.every((v) => all.has(v))) : undefined);
    return set === undefined ? undefined : { name: set[0], left: [...set[1]].filter((v) => !values.includes(v)) };
  };
  const listed = (declared: ts.VariableDeclaration, value: ts.Expression) => {
    const type = declared.type !== undefined ? checker.getTypeFromTypeNode(declared.type) : ts.isSatisfiesExpression(value) ? checker.getTypeFromTypeNode(value.type) : checker.getTypeAtLocation(value);
    let bare = value;
    while (ts.isSatisfiesExpression(bare) || ts.isAsExpression(bare)) bare = bare.expression;
    if (ts.isArrayLiteralExpression(bare)) {
      const item = checker.getIndexTypeOfType(type, ts.IndexKind.Number);
      const values = bare.elements.flatMap((e) => (ts.isStringLiteralLike(e) ? [e.text] : ts.isSpreadElement(e) ? stringsOf(checker.getIndexTypeOfType(checker.getTypeAtLocation(e.expression), ts.IndexKind.Number) ?? checker.getNeverType()) : []));
      return values.length === 0 || item === undefined ? undefined : partOf(values, stringsOf(item));
    }
    if (!ts.isObjectLiteralExpression(bare)) return undefined;
    const fields = type.getProperties();
    if (!fields.some((f) => f.flags & ts.SymbolFlags.Optional)) return undefined;
    return partOf(bare.properties.flatMap((p) => (p.name !== undefined && (ts.isIdentifier(p.name) || ts.isStringLiteralLike(p.name)) ? [p.name.text] : [])), fields.map((f) => f.name));
  };
  return worker.files.flatMap((sf) => {
    const file = relative(sources.root, sf.fileName);
    if (file === NAMED_SETS) return [];
    return sf.statements.filter(ts.isVariableStatement).flatMap((s) =>
      s.declarationList.declarations.flatMap((d) => {
        const part = d.initializer && listed(d, d.initializer);
        if (part === undefined || part.left.length === 0) return [];
        return [`${file}:${String(sf.getLineAndCharacterOfPosition(d.getStart(sf)).line + 1)}: ${d.name.getText(sf)} names some of ${part.name} and says nothing of ${part.left.join(", ")}: make it a record over all of ${part.name}, or name that part of it in ${NAMED_SETS}`];
      }),
    );
  });
}

export function closedSetLint(repo: Repo): string[] {
  const sources = loadSources(repo.root);
  const sets = closedSets(sources);
  return [...compare(untypedClosedSetLiterals(scanLiterals(sources), sets), readAccepted(repo.root).closedSetCoincidences), ...partialLists(sources, sets)];
}
