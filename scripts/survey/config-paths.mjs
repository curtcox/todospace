// Survey prototype (docs/checks.md): every path pattern in the ESLint config's files/ignores matches at least one tracked file.
// usage: node config-paths.mjs <repo>   (needs minimatch, which the repository does not install)
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
const repo = process.argv[2];
const mm = createRequire(join(repo, "package.json"))("minimatch").minimatch;
const tracked = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { cwd: repo, encoding: "utf8" }).split("\n").filter(Boolean);
const config = (await import(pathToFileURL(join(repo, "eslint.config.mjs")))).default;
const problems = [];
config.forEach((c, i) => {
  for (const key of ["files", "ignores"]) for (const p of c[key] ?? []) {
    if (typeof p !== "string" || p.includes("node_modules") || /^\*\*\//.test(p)) continue; // generated output patterns
    if (!tracked.some((f) => mm(f, p) || mm(f, p.replace(/\/\*\*$/, "/**/*")))) problems.push(`eslint.config.mjs[${i}].${key}: ${p} matches no file`);
  }
});
console.log(problems.join("\n") || "no problems");
