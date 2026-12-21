// Survey prototype (docs/checks.md): count type assertions (x as T, <T>x, non-null x!) in source files, excluding `as const`.
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
const repo = process.argv[2];
const ts = createRequire(join(repo, "package.json"))("typescript");
const files = execFileSync("git", ["ls-files", "spec/src", "worker/src", "cli/src", "ui/src"], { cwd: repo, encoding: "utf8" }).split("\n").filter((f) => /\.tsx?$/.test(f));
let as = 0, nonNull = 0, doubled = 0;
for (const f of files) {
  const sf = ts.createSourceFile(f, readFileSync(join(repo, f), "utf8"), ts.ScriptTarget.Latest, true);
  const visit = (n) => {
    if (ts.isAsExpression(n) && n.type.getText(sf) !== "const") { as++; if (ts.isAsExpression(n.expression)) doubled++; }
    if (ts.isNonNullExpression(n)) nonNull++;
    ts.forEachChild(n, visit);
  };
  visit(sf);
}
console.log(`as: ${as} (as-of-as: ${doubled}), non-null !: ${nonNull}, files: ${files.length}`);
