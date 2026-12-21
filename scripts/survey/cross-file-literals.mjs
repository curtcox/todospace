// Survey prototype (docs/checks.md): string and regex literals that appear in more than one source file.
// usage: node cross-file-literals.mjs <repo> [minLength]
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
const repo = process.argv[2];
const min = Number(process.argv[3] ?? 6);
const ts = createRequire(join(repo, "package.json"))("typescript");
const files = execFileSync("git", ["ls-files", "spec/src", "worker/src", "cli/src", "ui/src"], { cwd: repo, encoding: "utf8" }).split("\n").filter((f) => /\.tsx?$/.test(f));
const seen = new Map(); // literal -> Set(file:line)
for (const f of files) {
  const sf = ts.createSourceFile(f, readFileSync(join(repo, f), "utf8"), ts.ScriptTarget.Latest, true);
  const visit = (n) => {
    const isStr = ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n);
    const isRe = n.kind === ts.SyntaxKind.RegularExpressionLiteral;
    if ((isStr || isRe) && !ts.isImportDeclaration(n.parent) && !ts.isExportDeclaration(n.parent) && !ts.isLiteralTypeNode(n.parent)) {
      const key = isRe ? n.getText(sf) : JSON.stringify(n.text);
      if ((isRe || n.text.length >= min)) {
        const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
        (seen.get(key) ?? seen.set(key, new Set()).get(key)).add(`${f}:${line}`);
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
}
let count = 0;
for (const [k, where] of [...seen].sort()) {
  const fileSet = new Set([...where].map((w) => w.replace(/:\d+$/, "")));
  if (fileSet.size < 2) continue;
  count++;
  console.log(`${k.slice(0, 60).padEnd(60)} ${[...where].join(" ")}`);
}
console.log(`-- ${count} literals in more than one file`);
