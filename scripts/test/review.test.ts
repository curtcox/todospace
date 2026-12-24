import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BOUNDARY_FILES, jsonChanges, mostImported, often, suppressionsAdded, writerChanges, writers } from "../src/review.ts";

describe("release review", () => {
  it("lists entries added, changed and removed, nested keys flattened", () => {
    expect(jsonChanges({ a: 1, b: { c: "x", d: "y" } }, { a: 2, b: { c: "x", e: "z" } })).toEqual(["~ a: 1 → 2", '+ b.e: "z"', '- b.d: "y"']);
    expect(jsonChanges({}, {})).toEqual([]);
  });

  it("finds suppression comments a diff adds, with their file", () => {
    const diff = [
      "diff --git a/x.ts b/x.ts",
      "--- a/x.ts",
      "+++ b/x.ts",
      "@@ -1,0 +2 @@",
      "+  // eslint-disable-next-line some-rule -- because",
      "-  // eslint-disable-next-line gone -- removed lines are not added ones",
      "+  const ok = 1;",
      "+++ b/y.ts",
      "+// @ts-expect-error a reason",
    ].join("\n");
    expect(suppressionsAdded(diff)).toEqual(["x.ts: // eslint-disable-next-line some-rule -- because", "y.ts: // @ts-expect-error a reason"]);
  });

  it("reviews boundary files that exist", () => {
    for (const f of BOUNDARY_FILES) expect(existsSync(join(import.meta.dirname, "../..", f)), f).toBe(true);
  });
});

describe("inside modules", () => {
  it("says who writes each table, and who does now that did not", () => {
    const before = writers(new Map([["a.ts", 'run("UPDATE tasks SET x = 1"); run("INSERT INTO notes (id) VALUES (1)")'], ["b.ts", 'one("SELECT 1 FROM tasks")']]));
    const after = writers(new Map([["b.ts", "run(`DELETE FROM tasks`)"], ["a.ts", 'run("UPDATE tasks SET x = 1"); run("INSERT INTO notes (id) VALUES (1)"); run("INSERT OR REPLACE INTO counts (n) VALUES (1)")'], ["c.ts", 'run("UPDATE counts SET n = 2")']]));
    expect(writerChanges(before, after)).toEqual(["counts: a.ts, c.ts (a new table)", "tasks: a.ts, b.ts (+ b.ts)"]);
  });
  it("counts the modules that import each function of their folder, but not types or constants", () => {
    const uses = 'import { mark, type Row, LIMIT } from "./order.ts";\nimport { other } from "../x.ts";\n';
    expect([...mostImported(new Map([["a.ts", uses], ["b.ts", uses], ["c.ts", 'import { find } from "./order.ts";']]), 2)]).toEqual([["order.ts mark", 2]]);
  });
  it("counts the commits that changed each file, the most first", () => {
    expect(often("b.ts\n\na.ts\nb.ts\n", 2)).toEqual(["b.ts: 2 commits", "a.ts: 1 commit"]);
  });
});
