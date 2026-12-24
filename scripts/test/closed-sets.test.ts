import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { closedSets, compare, partialLists, untypedClosedSetLiterals } from "../src/closed-sets.ts";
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

describe("partialLists", () => {
  it("finds lists and records that leave out some of a set, but not whole ones, nor those named in sets.ts", () => {
    const dir = mkdtempSync(join(tmpdir(), "partial-lists-"));
    mkdirSync(join(dir, "spec/src"), { recursive: true });
    mkdirSync(join(dir, "worker/src/org"), { recursive: true });
    for (const pkg of ["spec", "worker"]) writeFileSync(join(dir, pkg, "tsconfig.json"), JSON.stringify({ compilerOptions: { strict: true, noEmit: true, module: "preserve", allowImportingTsExtensions: true, lib: ["es5"], types: [] }, include: ["src"] }));
    writeFileSync(join(dir, "spec/src/index.ts"), 'export type Color = "red" | "green" | "blue";');
    const color = 'import type { Color } from "../../../spec/src/index.ts";';
    writeFileSync(join(dir, "worker/src/org/sets.ts"), `${color}\nexport const WARM = ["red"] as const satisfies readonly Color[];`);
    writeFileSync(
      join(dir, "worker/src/org/a.ts"),
      [
        color,
        'const NAMED = ["red", "green"] as const satisfies readonly Color[];',
        'const SPREAD = [...NAMED, "blue"] as const satisfies readonly Color[];',
        'const TYPED: readonly (Color | null)[] = ["blue"];',
        'const BARE = ["red", "blue"] as const;',
        "const FEW: Partial<Record<Color, number>> = { red: 1 };",
        "const EACH: Record<Color, boolean> = { red: true, green: false, blue: false };",
        'const OTHER = ["title", "body"] as const;',
        "export function f() { const seen: Partial<Record<Color, number>> = {}; return seen; }",
      ].join("\n"),
    );
    const found = loadSources(dir, ["spec", "worker"]);
    expect(partialLists(found, closedSets(found)).map((p) => p.split(":").slice(1, 3).join(":").split(": make")[0])).toEqual([
      "2: NAMED names some of Color and says nothing of blue",
      "4: TYPED names some of Color and says nothing of red, green",
      "5: BARE names some of Color and says nothing of green",
      "6: FEW names some of Color and says nothing of green, blue",
    ]);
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
