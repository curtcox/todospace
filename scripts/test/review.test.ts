import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BOUNDARY_FILES, jsonChanges, suppressionsAdded } from "../src/review.ts";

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
