// String and regex literals in the product's sources, read through the TypeScript checker so a
// check can tell a copy of a value from a use the compiler ties to its type.
import { join, relative } from "node:path";
import ts from "typescript";

/** The packages whose sources the literal checks read (scripts/ is tooling, tests repeat on purpose). */
const PACKAGES = ["spec", "worker", "cli", "ui"] as const;

export interface Literal {
  /** Repository-relative file. */
  file: string;
  line: number;
  kind: "string" | "regex";
  /** The string's value, or the regex as written. */
  value: string;
  /**
   * The compiler checks it against a union of string literals: an argument or property typed by a
   * closed set, a comparison with such a value (typeof included), or a key of a typed record.
   */
  typed: boolean;
  node: ts.Node;
}

export interface Sources {
  root: string;
  /** One program per package; each program reads only its own package's sources. */
  programs: { pkg: string; program: ts.Program; files: ts.SourceFile[] }[];
}

const loaded = new Map<string, Sources>();

/** Programs for the packages' sources, built once per run: type checking is the slow part. */
export function loadSources(root: string, packages: readonly string[] = PACKAGES): Sources {
  const key = `${root}:${packages.join(",")}`;
  const cached = loaded.get(key);
  if (cached !== undefined) return cached;
  const programs = packages.map((pkg) => {
    const host: ts.ParseConfigFileHost = { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => undefined };
    const config = ts.getParsedCommandLineOfConfigFile(join(root, pkg, "tsconfig.json"), {}, host);
    if (config === undefined) throw new Error(`${pkg}/tsconfig.json: cannot read`);
    const src = join(root, pkg, "src") + "/";
    const program = ts.createProgram(config.fileNames.filter((f) => f.startsWith(src)), config.options);
    const files = program.getSourceFiles().filter((f) => !f.isDeclarationFile && f.fileName.startsWith(src));
    return { pkg, program, files };
  });
  const sources = { root, programs };
  loaded.set(key, sources);
  return sources;
}

const EQUALITY = new Set([
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
]);

/** A string literal type, or a union of them (undefined and null aside, for optional slots). */
function isLiteralUnion(checker: ts.TypeChecker, type: ts.Type | undefined): boolean {
  if (type === undefined) return false;
  const t = type.isTypeParameter() ? checker.getBaseConstraintOfType(type) : type;
  if (t === undefined) return false;
  const parts = (t.isUnion() ? t.types : [t]).filter((p) => !(p.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null)));
  return parts.length > 0 && parts.every((p) => p.isStringLiteral());
}

function isTyped(checker: ts.TypeChecker, node: ts.StringLiteralLike): boolean {
  if (isLiteralUnion(checker, checker.getContextualType(node))) return true;
  const p = node.parent;
  if (ts.isBinaryExpression(p) && EQUALITY.has(p.operatorToken.kind))
    return isLiteralUnion(checker, checker.getTypeAtLocation(p.left === node ? p.right : p.left));
  if (ts.isCaseClause(p)) return isLiteralUnion(checker, checker.getTypeAtLocation(p.parent.parent.expression));
  // A key the object's type declares, such as a record over a closed set (not an index signature).
  if (ts.isPropertyAssignment(p) && p.name === node) {
    const shape = checker.getContextualType(p.parent);
    return shape !== undefined && (shape.isUnion() ? shape.types : [shape]).some((t) => t.getProperty(node.text) !== undefined);
  }
  return false;
}

/**
 * JSX attributes whose values are HTML's own vocabulary (a CSS class, a button type, an ARIA
 * role), not the product's constants. Other attributes, such as value and placeholder, are checked.
 */
const MARKUP_ATTRIBUTES = new Set(["class", "className", "type", "role", "autoComplete", "rel", "target", "lang"]);

/** A list given to an attribute named head: a table's column names, which are text on the page as what is between tags is. */
const isHead = (p: ts.Node): boolean =>
  ts.isArrayLiteralExpression(p) && ts.isJsxExpression(p.parent) && ts.isJsxAttribute(p.parent.parent) && ts.isIdentifier(p.parent.parent.name) && p.parent.parent.name.text === "head";

const isMarkup = (p: ts.Node): boolean =>
  isHead(p) ||
  ts.isJsxAttribute(p) && ts.isIdentifier(p.name) && (MARKUP_ATTRIBUTES.has(p.name.text) || p.name.text.startsWith("aria-"));

/** Literals that are values: not module specifiers, not literal types in type positions, not markup. */
function isValue(node: ts.Node): boolean {
  const p = node.parent;
  return !ts.isImportDeclaration(p) && !ts.isExportDeclaration(p) && !ts.isLiteralTypeNode(p) && !ts.isExternalModuleReference(p) && !isMarkup(p);
}

export function scanLiterals(sources: Sources): Literal[] {
  const found: Literal[] = [];
  for (const { program, files } of sources.programs) {
    const checker = program.getTypeChecker();
    for (const sf of files) {
      const file = relative(sources.root, sf.fileName);
      const visit = (node: ts.Node) => {
        const line = () => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
        if (ts.isStringLiteralLike(node) && isValue(node))
          found.push({ file, line: line(), kind: "string", value: node.text, typed: isTyped(checker, node), node });
        else if (node.kind === ts.SyntaxKind.RegularExpressionLiteral)
          found.push({ file, line: line(), kind: "regex", value: node.getText(sf), typed: false, node });
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }
  }
  return found;
}

/** A whole string or template, with what is put into it as it is written: ${…}. */
export interface Text {
  file: string;
  line: number;
  text: string;
}

export function scanTexts(sources: Sources): Text[] {
  const found: Text[] = [];
  for (const { program, files } of sources.programs) {
    program.getTypeChecker(); // makes the tree's parents
    for (const sf of files) {
      const visit = (node: ts.Node) => {
        const text = ts.isStringLiteralLike(node) && isValue(node) ? node.text : ts.isTemplateExpression(node) ? node.head.text + node.templateSpans.map((s) => `\${${s.expression.getText(sf)}}${s.literal.text}`).join("") : null;
        if (text !== null) found.push({ file: relative(sources.root, sf.fileName), line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1, text });
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }
  }
  return found;
}
