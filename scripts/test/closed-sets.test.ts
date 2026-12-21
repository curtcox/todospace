import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { closedSets, compare, untypedClosedSetLiterals } from "../src/closed-sets.ts";
import { loadSources, scanLiterals } from "../src/literals.ts";

const root = mkdtempSync(join(tmpdir(), "closed-sets-"));
mkdirSync(join(root, "spec/src"), { recursive: true });
writeFileSync(join(root, "spec/tsconfig.json"), JSON.stringify({ compilerOptions: { strict: true, noEmit: true }, include: ["src"] }));
writeFileSync(
  join(root, "spec/src/index.ts"),
  [
    'export const COLORS = ["red", "green"] as const;',
    "export type Color = (typeof COLORS)[number];",
    'export type Size = "small" | "large";',
    'type Hidden = "secret" | "other";',
    'export type One = "alone";',
    'export const paint = (c: Color) => c; paint("red");',
    'export const plain = "green";',
    'export const label = (h: Hidden) => h === "secret" ? "small" : "medium";',
  ].join("\n"),
);
const sources = loadSources(root, ["spec"]);

describe("closedSets", () => {
  it("collects the string-literal unions spec exports as types", () => {
    expect(Object.fromEntries(closedSets(sources))).toEqual({ red: ["Color"], green: ["Color"], small: ["Size"], large: ["Size"] });
  });
});

describe("untypedClosedSetLiterals", () => {
  it("finds plain strings equal to a value, not the declaration or typed uses", () => {
    const found = untypedClosedSetLiterals(scanLiterals(sources), closedSets(sources)).map((l) => `${l.line} ${l.value} ${l.sets.join(",")}`);
    expect(found).toEqual(["7 green Color", "8 small Size"]);
  });
});

describe("compare", () => {
  const found = [{ file: "cli/src/a.ts", line: 3, value: "worker", sets: ["Role"] }];
  it("fails a plain value that is not accepted", () => {
    expect(compare(found, {})).toEqual([
      'cli/src/a.ts:3: "worker" is a Role value written as a plain string: type it (a typed constant, or satisfies), or list it in scripts/accepted.json if it means something else',
    ]);
  });
  it("passes an accepted coincidence, and fails one that is gone", () => {
    expect(compare(found, { "cli/src/a.ts": { worker: "the folder" } })).toEqual([]);
    expect(compare([], { "cli/src/a.ts": { worker: "the folder" } })).toEqual([
      'cli/src/a.ts: "worker" is no longer a plain closed-set value there: drop it from scripts/accepted.json',
    ]);
  });
});
