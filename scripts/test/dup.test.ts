import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { compare, repeats } from "../src/dup.ts";
import { loadSources, scanLiterals } from "../src/literals.ts";

const lit = (file: string, value: string, typed = false, kind: "string" | "regex" = "string") => ({ file, line: 1, kind, value, typed });

describe("repeats", () => {
  it("finds untyped values written in more than one file", () => {
    const found = repeats([lit("a.ts", "dry_run"), lit("b.ts", "dry_run"), lit("a.ts", "single"), lit("a.ts", "single")]);
    expect([...found.keys()]).toEqual(["string:dry_run"]);
    expect(found.get("string:dry_run")?.at).toEqual(["a.ts:1", "b.ts:1"]);
  });

  it("leaves out typed uses, error codes, type names and short words", () => {
    const found = repeats([
      ...["a.ts", "b.ts"].map((f) => lit(f, "ledger", true)),
      ...["a.ts", "b.ts"].map((f) => lit(f, "not_found")),
      ...["a.ts", "b.ts"].map((f) => lit(f, "object")),
      ...["a.ts", "b.ts"].map((f) => lit(f, "local")),
    ]);
    expect(found.size).toBe(0);
  });

  it("counts regexes of any length", () => {
    expect([...repeats([lit("a.ts", "/x/", false, "regex"), lit("b.ts", "/x/", false, "regex")]).keys()]).toEqual(["regex:/x/"]);
  });
});

describe("compare", () => {
  const found = repeats([lit("a.ts", "dry_run"), lit("b.ts", "dry_run")]);
  it("fails a repeat that is not accepted", () => {
    expect(compare(found, { strings: {}, regexes: {} })).toEqual([
      '"dry_run" is written in a.ts:1, b.ts:1: name it once and import it, or list it in scripts/accepted.json with the reason',
    ]);
  });
  it("passes an accepted repeat", () => {
    expect(compare(found, { strings: { dry_run: "why" }, regexes: {} })).toEqual([]);
  });
  it("fails an accepted repeat that is gone", () => {
    expect(compare(new Map(), { strings: {}, regexes: { "/x/": "why" } })).toEqual([
      "/x/ is no longer repeated: drop it from scripts/accepted.json",
    ]);
  });
});

describe("scanLiterals", () => {
  const root = mkdtempSync(join(tmpdir(), "literals-"));
  mkdirSync(join(root, "pkg/src"), { recursive: true });
  writeFileSync(join(root, "pkg/tsconfig.json"), JSON.stringify({ compilerOptions: { strict: true, noEmit: true, jsx: "preserve", lib: ["ES2022", "DOM"] }, include: ["src"] }));
  writeFileSync(
    join(root, "pkg/src/a.ts"),
    [
      'import { x } from "./b.ts";',
      'type Kind = "alpha1" | "beta22";',
      "const use = (k: Kind) => k;",
      'use("alpha1");',
      'const loose: string = "alpha1";',
      'const pick = <K extends Kind>(k?: K) => k; pick("beta22");',
      'export const same = (k: Kind) => k === "beta22";',
      'export const isText = (v: unknown) => typeof v === "string";',
      'export const byKind: Record<Kind, number> = { alpha1: 1, "beta22": 2 };',
      'export const headers: Record<string, string> = { "cache-control": "no-store" };',
      "export const re = /^a+$/;",
      "export { x, loose };",
    ].join("\n"),
  );
  writeFileSync(join(root, "pkg/src/b.ts"), 'export const x = "gamma333";\n');
  // Markup vocabulary (class, type, role, aria-*) and a table's column names are not values; other attributes are.
  writeFileSync(join(root, "pkg/src/c.tsx"), 'export const C = () => <input class="fields" type="number" role="status" aria-live="polite" placeholder="delta4444" />;\nconst Table = (_: { head: string[] }) => null;\nexport const D = () => <Table head={["epsilon5"]} />;\n');
  const found = scanLiterals(loadSources(root, ["pkg"])).map((l) => `${l.file}:${l.line} ${l.kind} ${l.value} ${l.typed ? "typed" : "untyped"}`).sort();

  it("tells typed uses from untyped copies", () => {
    expect(found).toEqual([
      "pkg/src/a.ts:10 string cache-control untyped",
      "pkg/src/a.ts:10 string no-store untyped",
      "pkg/src/a.ts:11 regex /^a+$/ untyped",
      "pkg/src/a.ts:4 string alpha1 typed",
      "pkg/src/a.ts:5 string alpha1 untyped",
      "pkg/src/a.ts:6 string beta22 typed",
      "pkg/src/a.ts:7 string beta22 typed",
      "pkg/src/a.ts:8 string string typed",
      "pkg/src/a.ts:9 string beta22 typed",
      "pkg/src/b.ts:1 string gamma333 untyped",
      "pkg/src/c.tsx:1 string delta4444 untyped",
    ]);
  });
});
