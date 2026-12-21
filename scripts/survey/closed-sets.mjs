// Survey prototype (docs/checks.md): string literals equal to a closed-set value, outside the set's declaration.
// usage: node closed-sets.mjs <repo>   (prints findings; "typed" = the checker ties it to its set)
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
const repo = process.argv[2];
const ts = createRequire(join(repo, "package.json"))("typescript");
const pkgs = ["spec", "worker", "cli", "ui"];
const sets = new Map(); // value -> [{set, file}]
const decls = []; // [file, start, end]
const errorsJson = JSON.parse(readFileSync(join(repo, "spec/errors.json"), "utf8"));
for (const k of Object.keys(errorsJson)) sets.set(k, [{ set: "errors.json", file: "spec/errors.json" }]);
const programs = pkgs.map((p) => {
  const cfg = ts.getParsedCommandLineOfConfigFile(join(repo, p, "tsconfig.json"), {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} });
  const prog = ts.createProgram(cfg.fileNames.filter((f) => f.includes(`/${p}/src/`)), cfg.options);
  prog.getTypeChecker(); // binds the files, which sets parent links
  return prog;
});
const srcFiles = (prog) => prog.getSourceFiles().filter((f) => !f.isDeclarationFile && /\/(spec|worker|cli|ui)\/src\//.test(f.fileName));
const isAsConst = (n) => ts.isAsExpression(n) && n.type.getText() === "const";
// 1. collect: string-literal arrays and object values under `as const` (directly or via satisfies)
for (const prog of programs) for (const sf of srcFiles(prog)) {
  const file = relative(repo, sf.fileName);
  const visit = (n, name) => {
    if (ts.isVariableDeclaration(n) && n.initializer) {
      let init = n.initializer;
      while (ts.isSatisfiesExpression(init)) init = init.expression;
      if (isAsConst(init)) {
        decls.push([sf.fileName, n.getStart(), n.getEnd()]);
        const collect = (e, setName) => {
          if (ts.isArrayLiteralExpression(e) && e.elements.length && e.elements.every((x) => ts.isStringLiteral(x))) {
            for (const x of e.elements) (sets.get(x.text) ?? sets.set(x.text, []).get(x.text)).push({ set: setName, file });
          } else if (ts.isArrayLiteralExpression(e)) for (const x of e.elements) collect(x, setName);
          else if (ts.isObjectLiteralExpression(e)) for (const p of e.properties) if (ts.isPropertyAssignment(p)) {
            if (p.name.getText() === "name" && ts.isStringLiteral(p.initializer)) (sets.get(p.initializer.text) ?? sets.set(p.initializer.text, []).get(p.initializer.text)).push({ set: setName, file });
            else collect(p.initializer, `${setName}.${p.name.getText()}`);
          }
        };
        collect(init.expression, n.name.getText());
      }
    }
    ts.forEachChild(n, (c) => visit(c));
  };
  visit(sf);
}
// 2. find literals elsewhere
const inDecl = (sf, n) => decls.some(([f, s, e]) => f === sf.fileName && n.getStart() >= s && n.getEnd() <= e);
const literalUnion = (t) => t && (t.isUnion() ? t.types.every((x) => x.isStringLiteral()) : t.isStringLiteral());
const findings = [];
for (const prog of programs) {
  const checker = prog.getTypeChecker();
  for (const sf of srcFiles(prog)) {
    const visit = (n) => {
      if ((ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) && sets.has(n.text) && !inDecl(sf, n)
          && !ts.isImportDeclaration(n.parent) && !ts.isLiteralTypeNode(n.parent) && !ts.isExportDeclaration(n.parent)) {
        let typed = literalUnion(checker.getContextualType(n));
        const p = n.parent;
        if (!typed && ts.isBinaryExpression(p) && [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken].includes(p.operatorToken.kind)) {
          typed = literalUnion(checker.getTypeAtLocation(p.left === n ? p.right : p.left));
        }
        if (!typed && ts.isPropertyAssignment(p) && p.name === n) typed = true; // key of a typed record
        const { line } = sf.getLineAndCharacterOfPosition(n.getStart());
        findings.push({ where: `${relative(repo, sf.fileName)}:${line + 1}`, value: n.text, sets: [...new Set(sets.get(n.text).map((s) => s.set))].join(","), typed: !!typed, text: sf.text.split("\n")[line].trim().slice(0, 90) });
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
}
const seen = new Set();
const uniq = findings.filter((f) => !seen.has(f.where + f.value) && seen.add(f.where + f.value));
for (const f of uniq) console.log(`${f.typed ? "typed  " : "UNTYPED"} ${f.where}  "${f.value}" [${f.sets}]  ${f.text}`);
console.log(`-- ${uniq.length} literals, ${uniq.filter((f) => !f.typed).length} untyped; ${sets.size} closed-set values`);
