import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { LONGEST, MOST } from "@todospace/spec";
import { compare, writtenLimits } from "../src/limits.ts";
import { loadSources } from "../src/literals.ts";

const root = mkdtempSync(join(tmpdir(), "limits-"));
const write = (path: string, text: string) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};
for (const pkg of ["spec", "worker", "ui"]) write(`${pkg}/tsconfig.json`, JSON.stringify({ compilerOptions: { noEmit: true, jsx: "preserve", lib: ["es5"], types: [] }, include: ["src"] }));
write("spec/src/limits.ts", `export const LONGEST = { title: ${String(LONGEST.title)} };`);
write("spec/src/a.ts", `export const tag = { maxLength: ${String(LONGEST.title)} };`);
write("worker/src/a.ts", `const LONGEST_BODY = ${String(LONGEST.body)};\nconst MOST_OF = { needs: ${String(MOST.needs)} } as const;\nexport const wait = ${String(LONGEST.title)};\nexport const MAX_TRIES = 3;\nexport const schema = { maxLength: ${String(MOST.needs)}, maxItems: ${String(MOST.needs)} };`);
write("ui/src/a.tsx", `export const a = <input maxLength={7} size={${String(LONGEST.title)}} />;`);

it("finds the numbers that say they are a limit, and are one of spec's or a page's own", () => {
  expect(writtenLimits(loadSources(root, ["spec", "worker", "ui"])).map((l) => `${l.file}:${String(l.line)} ${String(l.value)} ${String(l.is)}`)).toEqual([
    "worker/src/a.ts:1 20000 LONGEST.body or LONGEST.notes",
    "worker/src/a.ts:2 20 MOST.needs or MOST.choices or MOST.inputs or MOST.alerts_sent",
    "worker/src/a.ts:5 20 MOST.needs or MOST.choices or MOST.inputs or MOST.alerts_sent",
    "ui/src/a.tsx:1 7 null",
  ]);
});

it("passes an accepted coincidence, and fails one that is gone", () => {
  const found = [{ file: "a.ts", line: 2, value: 20, is: "MOST.needs" }];
  expect(compare(found, {})[0]).toMatch(/^a\.ts:2: 20 is a limit written as a number, as MOST\.needs is/);
  expect(compare(found, { "a.ts": { 20: "parts" } })).toEqual([]);
  expect(compare([], { "a.ts": { 20: "parts" } })).toEqual(["a.ts: 20 is no longer a limit written there: drop it from scripts/accepted.json"]);
});
